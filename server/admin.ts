import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { BACKGROUND_FILE_RE, MAX_BACKGROUND_BYTES, type BackgroundRecord, type BackgroundStore } from './backgrounds';
import { StorageError } from './contentBackends';
import { CONTENT_SETS, type ContentSet, type ContentStore } from './contentStore';
import type { HistoryStore } from './history';
import { RateLimiter, clientIp, isOriginAllowed } from './security';

export const ADMIN_COOKIE = 'veselukha_admin';
const SESSION_MS = 12 * 60 * 60_000;
const MAX_SESSIONS = 20;
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_FAILS = 5;
/** Failures from all addresses together: the client IP can be forged by anyone who reaches the origin directly. */
const LOGIN_MAX_FAILS_TOTAL = 30;
const MAX_ISSUES = 100;

export interface AdminOptions {
  /** Unset: every admin route answers 404 `admin_disabled`. */
  password?: string;
  production: boolean;
  publicUrl?: string;
  trustProxy: number;
  store: ContentStore;
  /** Null without a database: the history routes answer `enabled: false`. */
  history: HistoryStore | null;
  /** A game was deleted: cached public records are stale. */
  onHistoryChanged: () => void;
  /** Null when the server has no data directory: uploads are unavailable. */
  backgrounds: BackgroundStore | null;
  now: () => number;
  /** Called after an image is deleted, with its background id (`img:<id>`). */
  onBackgroundDeleted: (backgroundId: string) => void;
  /** Admin changes are logged through this; it never receives IPs, tokens or cookies. */
  log?: (line: string) => void;
}

const sha256 = (s: string): Buffer => crypto.createHash('sha256').update(s).digest();

/** Constant-time password comparison: both sides are hashed first so the lengths always match. */
export function passwordMatches(given: string, expected: string): boolean {
  return crypto.timingSafeEqual(sha256(given), sha256(expected));
}

/** In-memory sessions keyed by the SHA-256 of the token; the oldest one is evicted over the limit. */
class Sessions {
  private readonly map = new Map<string, number>();

  constructor(private readonly now: () => number) {}

  create(): string {
    const token = crypto.randomBytes(32).toString('hex');
    this.map.set(sha256(token).toString('hex'), this.now() + SESSION_MS);
    while (this.map.size > MAX_SESSIONS) this.map.delete(this.map.keys().next().value as string);
    return token;
  }

  valid(token: string | undefined): boolean {
    if (!token || !/^[0-9a-f]{64}$/.test(token)) return false;
    const key = sha256(token).toString('hex');
    const expires = this.map.get(key);
    if (expires === undefined) return false;
    if (expires <= this.now()) {
      this.map.delete(key);
      return false;
    }
    return true;
  }

  destroy(token: string | undefined): void {
    if (token) this.map.delete(sha256(token).toString('hex'));
  }
}

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

function backgroundDto(b: BackgroundRecord) {
  return { id: b.id, name: b.name, url: `/media/backgrounds/${b.file}`, createdAt: b.createdAt };
}

export function createAdminRouter(opts: AdminOptions): express.Router {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  if (!opts.password) {
    router.use((_req, res) => {
      res.status(404).json({ error: 'admin_disabled' });
    });
    return router;
  }
  const password = opts.password;
  const log = opts.log ?? ((line: string) => console.log(line));
  const sessions = new Sessions(opts.now);
  const loginLimit = new RateLimiter(LOGIN_MAX_FAILS, LOGIN_WINDOW_MS, opts.now);
  const loginLimitTotal = new RateLimiter(LOGIN_MAX_FAILS_TOTAL, LOGIN_WINDOW_MS, opts.now);

  // In production a state-changing request must come from this site: a missing Origin is refused too.
  router.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || !opts.production) return next();
    if (opts.publicUrl && isOriginAllowed(req.headers.origin, opts.publicUrl) && req.headers.origin !== undefined) return next();
    res.status(403).json({ error: 'bad_origin' });
  });

  const jsonOnly = (limit: string) => [
    (req: Request, res: Response, next: NextFunction) => {
      if (!req.is('application/json')) return void res.status(415).json({ error: 'bad_content_type' });
      next();
    },
    express.json({ limit, strict: true }),
  ];

  router.post('/login', ...jsonOnly('4kb'), (req, res) => {
    loginLimit.prune();
    const ip = clientIp(req.headers, req.socket.remoteAddress, opts.trustProxy);
    if (loginLimit.isBlocked(ip) || loginLimitTotal.isBlocked('all')) return void res.status(429).json({ error: 'rate_limited' });
    const given = (req.body as { password?: unknown } | undefined)?.password;
    if (typeof given !== 'string' || given.length === 0 || given.length > 256) return void res.status(400).json({ error: 'bad_request' });
    if (!passwordMatches(given, password)) {
      loginLimit.record(ip);
      loginLimitTotal.record('all');
      return void res.status(401).json({ error: 'bad_password' });
    }
    const token = sessions.create();
    const secure = opts.production ? '; Secure' : '';
    res.setHeader('Set-Cookie', `${ADMIN_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=${SESSION_MS / 1000}${secure}`);
    log('admin: logged in');
    res.json({ ok: true });
  });

  router.use((req, res, next) => {
    if (sessions.valid(readCookie(req, ADMIN_COOKIE))) return next();
    res.status(401).json({ error: 'unauthorized' });
  });

  router.post('/logout', (req, res) => {
    sessions.destroy(readCookie(req, ADMIN_COOKIE));
    const secure = opts.production ? '; Secure' : '';
    res.setHeader('Set-Cookie', `${ADMIN_COOKIE}=; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=0${secure}`);
    res.json({ ok: true });
  });

  router.get('/session', (_req, res) => {
    res.json({ ok: true });
  });

  // ---- Content ----

  const storageFailed = (res: Response, err: unknown) => {
    console.error(`admin: storage failed: ${err instanceof StorageError ? err.message.slice(0, 160) : 'unexpected error'}`);
    res.status(503).json({ error: 'storage_failed' });
  };

  const setOf = (req: Request, res: Response): ContentSet | null => {
    const set = req.params.set as ContentSet;
    if (CONTENT_SETS.includes(set)) return set;
    res.status(404).json({ error: 'not_found' });
    return null;
  };

  router.get('/content/:set', (req, res) => {
    const set = setOf(req, res);
    if (!set) return;
    res.json({ items: opts.store.get(set), custom: opts.store.isCustom(set) });
  });

  router.put('/content/:set', ...jsonOnly('2mb'), async (req, res) => {
    const set = setOf(req, res);
    if (!set) return;
    try {
      const result = await opts.store.replace(set, (req.body as { items?: unknown } | undefined)?.items);
      if (!result.ok) return void res.status(400).json({ error: 'invalid', issues: result.issues.slice(0, MAX_ISSUES) });
      log(`admin: replaced ${set} (${result.count} items)`);
      res.json({ ok: true, count: result.count });
    } catch (err) {
      storageFailed(res, err);
    }
  });

  router.post('/content/:set/reset', async (req, res) => {
    const set = setOf(req, res);
    if (!set) return;
    try {
      await opts.store.reset(set);
      log(`admin: reset ${set} to the built-in list`);
      res.json({ ok: true });
    } catch (err) {
      storageFailed(res, err);
    }
  });

  // ---- Game history ----

  router.get('/history', async (req, res) => {
    if (!opts.history) return void res.json({ enabled: false, items: [], hasMore: false });
    const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit ?? '50'), 10) || 50));
    const beforeRaw = req.query.before;
    const before = beforeRaw === undefined ? undefined : Number(beforeRaw);
    if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) return void res.status(400).json({ error: 'bad_request' });
    try {
      res.json({ enabled: true, ...(await opts.history.list(limit, before)) });
    } catch {
      res.status(503).json({ error: 'storage_failed' });
    }
  });

  router.delete('/history/:id', async (req, res) => {
    if (!opts.history) return void res.status(404).json({ error: 'not_found' });
    const raw = String(req.params.id);
    if (!/^\d{1,15}$/.test(raw)) return void res.status(404).json({ error: 'not_found' });
    try {
      if (!(await opts.history.remove(Number(raw)))) return void res.status(404).json({ error: 'not_found' });
    } catch {
      return void res.status(503).json({ error: 'storage_failed' });
    }
    opts.onHistoryChanged();
    log(`admin: deleted game ${raw} from the history`);
    res.json({ ok: true });
  });

  // ---- Backgrounds ----

  const needStorage = (_req: Request, res: Response, next: NextFunction) => {
    if (opts.backgrounds) return next();
    res.status(503).json({ error: 'no_storage' });
  };

  router.get('/backgrounds', needStorage, (_req, res) => {
    res.json({ items: opts.backgrounds!.all().map(backgroundDto) });
  });

  router.post(
    '/backgrounds',
    needStorage,
    (req, res, next) => {
      const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      if (!IMAGE_TYPES.has(type)) return void res.status(415).json({ error: 'bad_content_type' });
      next();
    },
    express.raw({ type: () => true, limit: MAX_BACKGROUND_BYTES }),
    (req, res) => {
      const body: unknown = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) return void res.status(400).json({ error: 'bad_image' });
      const name = typeof req.query.name === 'string' ? req.query.name : '';
      const result = opts.backgrounds!.add(name, body);
      if (!result.ok) {
        const status = result.error === 'too_large' ? 413 : result.error === 'too_many' ? 409 : 400;
        return void res.status(status).json({ error: result.error });
      }
      log(`admin: added background ${result.record.id}`);
      res.json({ ok: true, item: backgroundDto(result.record) });
    },
  );

  router.delete('/backgrounds/:id', needStorage, (req, res) => {
    const id = String(req.params.id);
    if (!opts.backgrounds!.remove(id)) return void res.status(404).json({ error: 'not_found' });
    opts.onBackgroundDeleted(`img:${id}`);
    log(`admin: deleted background ${id}`);
    res.json({ ok: true });
  });

  // Body parser and size errors become short JSON answers; nothing from the request is logged.
  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const type = (err as { type?: string }).type;
    if (type === 'entity.too.large') return void res.status(413).json({ error: 'too_large' });
    if (type === 'entity.parse.failed' || type === 'encoding.unsupported' || type === 'request.aborted') {
      return void res.status(400).json({ error: 'bad_request' });
    }
    console.error('admin: request failed');
    res.status(500).json({ error: 'server_error' });
  });

  return router;
}

/** Public, read-only: serves an uploaded image only under its generated name (32 hex digits + extension). */
export function createMediaRouter(store: BackgroundStore | null): express.Router {
  const router = express.Router();
  router.get('/backgrounds/:file', (req, res) => {
    const file = String(req.params.file);
    if (!store || !BACKGROUND_FILE_RE.test(file) || !store.all().some((b) => b.file === file)) {
      return void res.status(404).type('text/plain').send('not found');
    }
    res.sendFile(file, { root: store.dir, dotfiles: 'deny', maxAge: '365d', immutable: true, acceptRanges: false }, (err) => {
      if (err && !res.headersSent) res.status(404).type('text/plain').send('not found');
    });
  });
  router.use((_req, res) => {
    res.status(404).type('text/plain').send('not found');
  });
  return router;
}
