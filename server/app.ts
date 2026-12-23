import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { Server, type Socket } from 'socket.io';
import { z } from 'zod';
import type { Lang } from '../shared/i18n';
import {
  gameInputSchema,
  gameStartSchema,
  hostBackgroundSchema,
  hostCreateSchema,
  hostCustomSchema,
  hostLangSchema,
  hostResumeSchema,
  playerJoinSchema,
  playerResumeSchema,
  type Ack,
  type RoomClosed,
} from '../shared/protocol';
import { createAdminRouter, createMediaRouter } from './admin';
import { DbSessions, MemorySessions } from './adminSessions';
import { BackgroundStore } from './backgrounds';
import { ADMIN_PASSWORD_MIN, DEFAULT_DRAIN_MAX_MS } from './config';
import { contentSet } from './contentBackends';
import { ContentStore, ensureDataDir } from './contentStore';
import type { Db } from './db/db';
import { migrate } from './db/migrate';
import { HistoryRecorder, HistoryStore, type RecordsData } from './history';
import { DEFAULT_CHAIN_TIMING, type ChainOptions } from './games/chain';
import { DEFAULT_DRAW_TIMING, loadDrawWords, type DrawOptions, type DrawWord } from './games/draw';
import { DEFAULT_FUNNY_TIMING, loadPrompts, type FunnyOptions, type Prompt } from './games/funny';
import { DEFAULT_LIE_TIMING, loadLieItems, type LieItem, type LieOptions } from './games/lie';
import { DEFAULT_QUIZ_TIMING, loadQuestions, type Question, type QuizOptions } from './games/quiz';
import { DEFAULT_SPY_TIMING, loadSpyItems, type SpyItem, type SpyOptions } from './games/spy';
import { DEFAULT_TOP_TIMING, loadTopItems, type TopItem, type TopOptions } from './games/top';
import { DEFAULT_WHO_TIMING, type WhoOptions } from './games/who';
import type { Requester } from './room';
import { DEFAULT_ROOM_TIMING, type Room, type RoomTiming } from './room';
import { RoomManager } from './roomManager';
import { refuseWhileDraining } from './draining';
import { pickLanAddress } from './lan';
import { RateLimiter, clientIp, isOriginAllowed } from './security';
import type { GameOptions, Schedule } from './games/types';

export interface AppOptions {
  /** Overrides the address shown on the host screen (env PUBLIC_URL). */
  publicUrl?: string;
  /** Directory with the built client. Defaults to dist/client. */
  staticDir?: string;
  questions?: Question[];
  quiz?: Partial<Omit<QuizOptions, 'questions'>>;
  prompts?: Prompt[];
  funny?: Partial<Omit<FunnyOptions, 'prompts'>>;
  words?: DrawWord[];
  draw?: Partial<Omit<DrawOptions, 'words'>>;
  who?: Partial<Omit<WhoOptions, 'prompts'>>;
  lieItems?: LieItem[];
  lie?: Partial<Omit<LieOptions, 'items' | 'lang'>>;
  spyItems?: SpyItem[];
  spy?: Partial<Omit<SpyOptions, 'items'>>;
  chainPrompts?: Prompt[];
  chain?: Partial<Omit<ChainOptions, 'prompts'>>;
  topItems?: TopItem[];
  top?: Partial<Omit<TopOptions, 'items'>>;
  timing?: Partial<RoomTiming>;
  now?: () => number;
  random?: () => number;
  schedule?: Schedule;
  /** NODE_ENV=production: requires publicUrl and restricts socket origins to it. */
  production?: boolean;
  /** Number of trusted reverse-proxy hops (X-Forwarded-For); 0 = ignore the header. */
  trustProxy?: number;
  limits?: Partial<Limits>;
  /**
   * Directory for edited content and uploaded backgrounds (env DATA_DIR). Without it the content lives in
   * memory only: `questions`, `prompts` and `words` then seed a store that never touches disk.
   */
  dataDir?: string;
  /** Switches the admin page on (at least 12 characters); unset: `/api/admin/*` answers 404. */
  adminPassword?: string;
  /** Receives one line per admin change. Defaults to console.log. */
  adminLog?: (line: string) => void;
  /**
   * PostgreSQL (or PGlite in tests): content and game history live there. The caller owns the connection and
   * closes it after `close()`. Wait for `ready` before listening. Unset: file content store, no history.
   */
  db?: Db;
  /** Pauses before the history writer retries a failed write (tests shorten them). */
  historyBackoffMs?: number[];
  historyMaxQueue?: number;
  /** Receives startup and history warnings. Defaults to console.warn. */
  warn?: (message: string) => void;
  /** 0-5: new rooms get codes of this letter group only; unset: any letter. */
  instanceSlot?: number;
  /** While draining, rooms still open after this long are closed anyway. */
  drainMaxMs?: number;
  /** Called once after `drain()`, when the last room is gone and its goodbye messages had time to leave. */
  onDrained?: () => void;
  /** With a database: how often content edited by other processes is picked up. */
  contentPollMs?: number;
}

/** Lets the `closed` messages reach the clients before the process closes its connections. */
const DRAINED_DELAY_MS = 500;
const CONTENT_POLL_MS = 30_000;

const RECORDS_CACHE_MS = 30_000;

const contentFile = (name: string) => path.resolve(import.meta.dirname, `content/${name}.json`);

export interface Limits {
  failedAuthPerMin: number;
  createPerMin: number;
  maxRooms: number;
  maxPayloadBytes: number;
  recordsPerMin: number;
}

export const DEFAULT_LIMITS: Limits = {
  failedAuthPerMin: 20,
  createPerMin: 10,
  maxRooms: 200,
  // Room content text may be up to 60 000 characters (about 180 KB in UTF-8).
  maxPayloadBytes: 256 * 1024,
  recordsPerMin: 60,
};

export interface RunningApp {
  server: http.Server;
  io: Server;
  manager: RoomManager;
  /** Resolves when the database is migrated and content is loaded (already resolved without a database). Rejects when that fails. */
  ready: Promise<void>;
  /** Stops taking new traffic and lets running games finish (see docs/SPEC-scale.md). */
  drain(): void;
  close(): Promise<void>;
}

interface Binding {
  code: string;
  role: 'host' | 'player';
  playerId?: string;
}

const realSchedule: Schedule = (fn, ms) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

export function createApp(options: AppOptions = {}): RunningApp {
  if (options.production && !options.publicUrl) {
    throw new Error('PUBLIC_URL is required in production');
  }
  const limits: Limits = { ...DEFAULT_LIMITS, ...options.limits };
  const trustProxy = options.trustProxy ?? 0;
  const nowFn = options.now ?? Date.now;
  const failedAuth = new RateLimiter(limits.failedAuthPerMin, 60_000, nowFn);
  const createLimit = new RateLimiter(limits.createPerMin, 60_000, nowFn);
  const pruneTimer = setInterval(() => {
    failedAuth.prune();
    createLimit.prune();
  }, 60_000);
  pruneTimer.unref();
  if (options.adminPassword !== undefined && options.adminPassword.length < ADMIN_PASSWORD_MIN) {
    throw new Error(`ADMIN_PASSWORD must be at least ${ADMIN_PASSWORD_MIN} characters`);
  }
  if (options.dataDir) ensureDataDir(options.dataDir);
  const store = new ContentStore({
    builtin: {
      quiz: options.questions ?? loadQuestions(),
      funny: options.prompts ?? loadPrompts(),
      draw: options.words ?? loadDrawWords(),
      who: loadPrompts(contentFile('who.ru')),
      lie: options.lieItems ?? loadLieItems(contentFile('lie.ru')),
      spy: options.spyItems ?? loadSpyItems(contentFile('spy.ru')),
      chain: options.chainPrompts ?? loadPrompts(contentFile('chain.ru')),
      top: options.topItems ?? loadTopItems(contentFile('top.ru')),
      'quiz.az': loadQuestions(contentFile('quiz.az')),
      'funny.az': loadPrompts(contentFile('funny.az')),
      'draw.az': loadDrawWords(contentFile('draw.az')),
      'who.az': loadPrompts(contentFile('who.az')),
      'lie.az': loadLieItems(contentFile('lie.az')),
      'spy.az': loadSpyItems(contentFile('spy.az')),
      'chain.az': loadPrompts(contentFile('chain.az')),
      'top.az': loadTopItems(contentFile('top.az')),
    },
    dataDir: options.dataDir,
    db: options.db,
    warn: options.warn,
  });
  const history = options.db ? new HistoryStore(options.db) : null;
  const recorder = options.db
    ? new HistoryRecorder(options.db, { backoffMs: options.historyBackoffMs, maxQueue: options.historyMaxQueue, warn: options.warn })
    : null;
  let pollTimer: NodeJS.Timeout | null = null;
  let closed = false;
  const startContentPoll = () => {
    if (closed) return;
    let polling = false;
    pollTimer = setInterval(() => {
      if (polling) return;
      polling = true;
      store
        .poll()
        .catch((err) => (options.warn ?? console.warn)(`content: poll failed: ${(err as Error).message.slice(0, 160)}`))
        .finally(() => {
          polling = false;
        });
    }, options.contentPollMs ?? CONTENT_POLL_MS);
    pollTimer.unref();
  };
  const ready: Promise<void> = options.db
    ? migrate(options.db)
        .then(() => store.init())
        .then(startContentPoll)
    : Promise.resolve();
  ready.catch(() => {}); // the caller handles it; this only prevents an unhandled-rejection crash in tests that never await it
  let recordsCache: { at: number; data: RecordsData } | null = null;
  const recordsLimit = new RateLimiter(limits.recordsPerMin, 60_000, nowFn);
  const backgrounds = options.dataDir ? new BackgroundStore(options.dataDir) : null;
  // Read at the start of every game, so the admin page's edits apply to the next game without a restart.
  const gameOptions = (lang: Lang): GameOptions => ({
    quiz: { ...DEFAULT_QUIZ_TIMING, ...options.quiz, questions: store.get(contentSet('quiz', lang)) },
    funny: { ...DEFAULT_FUNNY_TIMING, ...options.funny, prompts: store.get(contentSet('funny', lang)) },
    draw: { ...DEFAULT_DRAW_TIMING, ...options.draw, words: store.get(contentSet('draw', lang)) },
    who: { ...DEFAULT_WHO_TIMING, ...options.who, prompts: store.get(contentSet('who', lang)) },
    lie: { ...DEFAULT_LIE_TIMING, ...options.lie, lang, items: store.get(contentSet('lie', lang)) },
    spy: { ...DEFAULT_SPY_TIMING, ...options.spy, items: store.get(contentSet('spy', lang)) },
    chain: { ...DEFAULT_CHAIN_TIMING, ...options.chain, prompts: store.get(contentSet('chain', lang)) },
    top: { ...DEFAULT_TOP_TIMING, ...options.top, items: store.get(contentSet('top', lang)) },
  });
  const timing: RoomTiming = { ...DEFAULT_ROOM_TIMING, ...options.timing };
  const staticDir = options.staticDir ?? path.resolve(import.meta.dirname, '../dist/client');
  const indexHtml = path.join(staticDir, 'index.html');

  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    if (options.production) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    next();
  });
  // While draining this is never reached: the server answers 503 before Express (see draining.ts).
  app.get('/healthz', (_req, res) => {
    res.type('text/plain').send('ok');
  });
  app.use(
    '/api/admin',
    createAdminRouter({
      password: options.adminPassword,
      production: !!options.production,
      publicUrl: options.publicUrl,
      trustProxy,
      store,
      history,
      onHistoryChanged: () => {
        recordsCache = null;
      },
      backgrounds,
      sessions: options.db ? new DbSessions(options.db, nowFn) : new MemorySessions(nowFn),
      now: nowFn,
      onBackgroundDeleted: (id) => manager.dropBackground(id),
      log: options.adminLog,
    }),
  );
  app.get('/api/records', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const ip = clientIp(req.headers, req.socket.remoteAddress, trustProxy);
    if (recordsLimit.isBlocked(ip)) return void res.status(429).json({ error: 'rate_limited' });
    recordsLimit.record(ip);
    if (!history) return void res.json({ enabled: false });
    if (recordsCache && nowFn() - recordsCache.at < RECORDS_CACHE_MS) return void res.json(recordsCache.data);
    history.records().then(
      (data) => {
        recordsCache = { at: nowFn(), data };
        res.json(data);
      },
      () => {
        // A sick database must not blank the screen: serve the last answer if there is one.
        if (recordsCache) res.json(recordsCache.data);
        else res.status(503).json({ error: 'unavailable' });
      },
    );
  });
  // Unknown API and media paths must never fall through to the single-page app below.
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });
  app.use('/media', createMediaRouter(backgrounds));
  if (fs.existsSync(indexHtml)) {
    app.use(
      express.static(staticDir, {
        setHeaders: (res, file) => {
          const hashed = file.split(path.sep).includes('assets');
          res.setHeader('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
        },
      }),
    );
    app.use((req, res, next) => {
      if (req.method !== 'GET') return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexHtml);
    });
  } else {
    app.get('/', (_req, res) => {
      res.status(404).type('text/plain; charset=utf-8').send('Клиент не собран. Выполните: npm run build');
    });
  }

  const server = http.createServer(app);
  const io = new Server(server, {
    maxHttpBufferSize: limits.maxPayloadBytes,
    serveClient: false,
    allowRequest: (req, cb) => {
      const restricted = options.production && options.publicUrl;
      cb(null, !restricted || isOriginAllowed(req.headers.origin, options.publicUrl!));
    },
  });
  if (options.instanceSlot !== undefined) {
    // The session id names the process, so the reverse proxy can send every long-polling request of a
    // connection to the process that holds it (deploy/nginx.conf.example routes on the `s<slot>-` prefix).
    const prefix = `s${options.instanceSlot}-`;
    io.engine.generateId = () => prefix + crypto.randomBytes(15).toString('base64url');
  }

  const baseUrl = (): string => {
    if (options.publicUrl) return options.publicUrl.replace(/\/+$/, '');
    const port = (server.address() as AddressInfo | null)?.port ?? 3000;
    return `http://${pickLanAddress() ?? 'localhost'}:${port}`;
  };

  const manager = new RoomManager((onExpire) => ({
    emit: (socketId, state) => {
      io.to(socketId).emit('state', state);
    },
    disconnectSocket: (socketId) => {
      io.sockets.sockets.get(socketId)?.disconnect(true);
    },
    now: nowFn,
    random: options.random ?? Math.random,
    schedule: options.schedule ?? realSchedule,
    timing,
    gameOptions,
    backgrounds: () =>
      (backgrounds?.all() ?? []).map((b) => ({ id: `img:${b.id}`, name: b.name, url: `/media/backgrounds/${b.file}` })),
    baseUrl,
    onGameFinished: (summary) => recorder?.record(summary),
    onExpire,
    notifyClosed: (socketId) => {
      io.to(socketId).emit('closed', { reason: 'server_updated' } satisfies RoomClosed);
    },
  }), options.instanceSlot);

  // After Socket.IO has attached: the wrapper must sit in front of its listeners too.
  refuseWhileDraining(
    server,
    ({ room, sid }) => {
      if (!manager.isDraining) return false;
      // An open long-polling session stays usable, so it can still receive `closed` after its room is gone.
      if (sid !== null && Object.hasOwn((io.engine as unknown as { clients: object }).clients, sid)) return false;
      return !(room !== null && manager.get(room));
    },
    () => manager.isDraining,
  );

  io.on('connection', (socket) => {
    const ip = clientIp(socket.handshake.headers, socket.handshake.address, trustProxy);
    /** Wraps join/resume handlers: blocks an IP with too many failures and counts new failures. */
    const guardAuth =
      <D, T extends object>(fn: (data: D) => Ack<T>) =>
      (data: D): Ack<T> => {
        if (failedAuth.isBlocked(ip)) return { ok: false, error: 'rate_limited' };
        const result = fn(data);
        if (!result.ok) failedAuth.record(ip);
        return result;
      };
    const binding = (): Binding | undefined => (socket.data as { binding?: Binding }).binding;
    const roomOf = (): Room | undefined => {
      const b = binding();
      return b ? manager.get(b.code) : undefined;
    };
    const leave = () => {
      roomOf()?.detachSocket(socket.id);
      delete (socket.data as { binding?: Binding }).binding;
    };
    const bind = (b: Binding) => {
      leave();
      (socket.data as { binding?: Binding }).binding = b;
    };
    const requester = (): Requester | null => {
      const b = binding();
      if (!b) return null;
      return b.role === 'host' ? { role: 'host' } : { role: 'player', playerId: b.playerId! };
    };

    on(socket, 'host:create', hostCreateSchema, (data): Ack<{ code: string; hostToken: string }> => {
      if (manager.isDraining) return { ok: false, error: 'server_busy' };
      if (createLimit.isBlocked(ip)) return { ok: false, error: 'rate_limited' };
      if (manager.size() >= limits.maxRooms) return { ok: false, error: 'server_busy' };
      createLimit.record(ip);
      const room = manager.create(data.lang);
      bind({ code: room.code, role: 'host' });
      room.attachHost(socket.id);
      return { ok: true, code: room.code, hostToken: room.hostToken };
    });

    on(socket, 'host:resume', hostResumeSchema, guardAuth((data: { code: string; hostToken: string }): Ack<{ code: string }> => {
      const room = manager.get(data.code);
      if (!room) return { ok: false, error: 'room_not_found' };
      if (room.hostToken !== data.hostToken) return { ok: false, error: 'bad_token' };
      bind({ code: room.code, role: 'host' });
      room.attachHost(socket.id);
      return { ok: true, code: room.code };
    }));

    on(socket, 'player:join', playerJoinSchema, guardAuth((data: { code: string; name: string }): Ack<{ code: string; playerId: string; playerToken: string }> => {
      const room = manager.get(data.code);
      if (!room) return { ok: false, error: 'room_not_found' };
      const joined = room.join(data.name);
      if (!joined.ok) return joined;
      bind({ code: room.code, role: 'player', playerId: joined.player.id });
      room.attachPlayer(joined.player, socket.id);
      return { ok: true, code: room.code, playerId: joined.player.id, playerToken: joined.player.token };
    }));

    on(socket, 'player:resume', playerResumeSchema, guardAuth((data: { code: string; playerToken: string }): Ack<{ code: string; playerId: string }> => {
      const room = manager.get(data.code);
      if (!room) return { ok: false, error: 'room_not_found' };
      const player = room.findByToken(data.playerToken);
      if (!player) return { ok: false, error: 'bad_token' };
      bind({ code: room.code, role: 'player', playerId: player.id });
      room.attachPlayer(player, socket.id);
      return { ok: true, code: room.code, playerId: player.id };
    }));

    on(socket, 'game:start', gameStartSchema, (data): Ack => {
      const room = roomOf();
      const by = requester();
      if (!room || !by) return { ok: false, error: 'not_in_room' };
      return room.startGame(by, data.gameId);
    });

    on(socket, 'host:setLang', hostLangSchema, (data): Ack => {
      const room = roomOf();
      const by = requester();
      if (!room || !by) return { ok: false, error: 'not_in_room' };
      return room.setLang(by, data.lang);
    });

    on(socket, 'host:setCustom', hostCustomSchema, (data): Ack<{ count: number }> => {
      const room = roomOf();
      const by = requester();
      if (!room || !by) return { ok: false, error: 'not_in_room' };
      return room.setCustom(by, data);
    });

    on(socket, 'host:setBackground', hostBackgroundSchema, (data): Ack => {
      const room = roomOf();
      const by = requester();
      if (!room || !by) return { ok: false, error: 'not_in_room' };
      return room.setBackground(by, data.id);
    });

    on(socket, 'game:toLobby', z.unknown(), (): Ack => {
      const room = roomOf();
      const by = requester();
      if (!room || !by) return { ok: false, error: 'not_in_room' };
      return room.toLobby(by);
    });

    on(socket, 'game:input', gameInputSchema, (data): Ack => {
      const room = roomOf();
      const b = binding();
      if (!room || !b) return { ok: false, error: 'not_in_room' };
      if (b.role !== 'player' || !b.playerId) return { ok: false, error: 'not_allowed' };
      return room.input(b.playerId, data.payload);
    });

    socket.on('disconnect', leave);
  });

  const schedule = options.schedule ?? realSchedule;
  let cancelDrainMax: (() => void) | null = null;
  let cancelDrained: (() => void) | null = null;
  const drain = () => {
    if (manager.isDraining || closed) return;
    cancelDrainMax = schedule(() => manager.closeAll(), options.drainMaxMs ?? DEFAULT_DRAIN_MAX_MS);
    manager.drain(() => {
      cancelDrainMax?.();
      cancelDrained = schedule(() => options.onDrained?.(), DRAINED_DELAY_MS);
    });
  };

  return {
    server,
    io,
    manager,
    ready,
    drain,
    close: async () => {
      closed = true;
      if (pollTimer) clearInterval(pollTimer);
      cancelDrainMax?.();
      cancelDrained?.();
      clearInterval(pruneTimer);
      manager.dispose();
      // Games that just finished may still be queued: give the writer a moment (never blocks for long).
      await recorder?.close(3_000);
      await new Promise<void>((resolve) => {
        io.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

/** Registers an event handler that validates input, always acks and never throws. */
function on<S extends z.ZodType>(socket: Socket, event: string, schema: S, handler: (data: z.output<S>) => Ack<object>): void {
  socket.on(event, (...args: unknown[]) => {
    const last = args[args.length - 1];
    const ack = typeof last === 'function' ? (last as (r: unknown) => void) : () => {};
    try {
      const raw = typeof args[0] === 'function' ? undefined : args[0];
      const parsed = schema.safeParse(raw ?? {});
      if (!parsed.success) return ack({ ok: false, error: 'bad_request' });
      ack(handler(parsed.data));
    } catch (err) {
      console.error(`handler ${event} failed:`, err);
      try {
        ack({ ok: false, error: 'server_error' });
      } catch {
        /* ack itself failed; nothing more to do */
      }
    }
  });
}
