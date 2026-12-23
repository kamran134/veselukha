import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type AppOptions, type RunningApp } from '../server/app';
import type { Ack, DrawPlayerView, HostState, LieHostView, PlayerState, QuizPlayerView, RoomState, SpyHostView, SpyPlayerView, TopHostView, TopPlayerView, WhoHostView } from '../shared/protocol';
import { fakeQuestions, fakeWords, rightIndex } from './helpers';

let apps: RunningApp[] = [];
let clients: Client[] = [];

async function start(options: AppOptions = {}) {
  const app = createApp({
    questions: fakeQuestions(12),
    quiz: { questionsPerGame: 3, questionMs: 2000, revealMs: 120, scoreboardMs: 80 },
    staticDir: '/nonexistent',
    ...options,
  });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  apps.push(app);
  return { app, url: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}` };
}

class Client {
  socket: Socket;
  last: RoomState | null = null;
  states: RoomState[] = [];
  constructor(url: string, extraHeaders: Record<string, string> = {}) {
    this.socket = io(url, { transports: ['websocket'], forceNew: true, reconnection: false, extraHeaders });
    this.socket.on('state', (s: RoomState) => {
      this.last = s;
      this.states.push(s);
    });
    clients.push(this);
  }
  connected() {
    return new Promise<void>((resolve, reject) => {
      this.socket.once('connect', () => resolve());
      this.socket.once('connect_error', (e) => reject(e));
    });
  }
  req<T extends object = object>(event: string, payload?: unknown): Promise<Ack<T>> {
    return new Promise((resolve) => this.socket.emit(event, payload, resolve));
  }
  async waitFor<S extends RoomState>(pred: (s: S) => boolean, ms = 5000): Promise<S> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (this.last && pred(this.last as S)) return this.last as S;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`timeout waiting for state; last=${JSON.stringify(this.last)?.slice(0, 300)}`);
  }
  close() {
    this.socket.close();
  }
}

async function client(url: string) {
  const c = new Client(url);
  await c.connected();
  return c;
}

async function newRoom(url: string) {
  const host = await client(url);
  const r = await host.req<{ code: string; hostToken: string }>('host:create');
  if (!r.ok) throw new Error(r.error);
  return { host, code: r.code, hostToken: r.hostToken };
}

async function joinPlayer(url: string, code: string, name: string) {
  const c = await client(url);
  const r = await c.req<{ playerToken: string; playerId: string }>('player:join', { code, name });
  return { c, r };
}

afterEach(async () => {
  for (const c of clients) c.close();
  clients = [];
  for (const a of apps) await a.close();
  apps = [];
});

describe('rooms over real sockets', () => {
  it('joins by code (case-insensitive) and sends different views to host and players', async () => {
    const { url } = await start();
    const { host, code } = await newRoom(url);
    expect(code).toMatch(/^[ABCDEFGHJKMNPRSTUVWXYZ]{4}$/);
    const { c, r } = await joinPlayer(url, code.toLowerCase(), '  Аня  ');
    expect(r.ok).toBe(true);
    const hs = await host.waitFor<HostState>((s) => s.players.length === 1);
    const ps = await c.waitFor<PlayerState>((s) => s.players.length === 1);
    expect(hs.role).toBe('host');
    expect(hs.joinUrl).toContain(`/?code=${code}`);
    expect(ps.role).toBe('player');
    expect(ps.you.name).toBe('Аня');
    expect(ps.you.vip).toBe(true);
    expect(JSON.stringify([hs, ps])).not.toMatch(/playerToken|hostToken/);
  });

  it('rejects an unknown room, a duplicate name and the 11th player', async () => {
    const { url } = await start();
    expect((await joinPlayer(url, 'ZZZZ', 'x')).r).toEqual({ ok: false, error: 'room_not_found' });
    const { code } = await newRoom(url);
    expect((await joinPlayer(url, code, 'Вася')).r.ok).toBe(true);
    expect((await joinPlayer(url, code, 'вася')).r).toEqual({ ok: false, error: 'name_taken' });
    for (let i = 1; i < 10; i++) expect((await joinPlayer(url, code, `P${i}`)).r.ok).toBe(true);
    expect((await joinPlayer(url, code, 'Лишний')).r).toEqual({ ok: false, error: 'room_full' });
  });

  it('keeps the score after a reconnect with the player token, mid-game', async () => {
    const { url } = await start({ quiz: { questionsPerGame: 3, questionMs: 2000, revealMs: 1500, scoreboardMs: 80 } });
    const { host, code } = await newRoom(url);
    const a = await joinPlayer(url, code, 'A');
    const b = await joinPlayer(url, code, 'B');
    expect(await host.req('game:start', { gameId: 'quiz' })).toEqual({ ok: true });
    for (const p of [a.c, b.c]) {
      const s = await p.waitFor<PlayerState>((x) => x.game?.phase === 'question');
      const right = rightIndex((s.game as QuizPlayerView).question!.options);
      expect(await p.req('game:input', { payload: { answer: right } })).toEqual({ ok: true });
    }
    const rev = await a.c.waitFor<PlayerState>((s) => s.game?.phase === 'reveal');
    const score = (rev.game as QuizPlayerView).me.score;
    expect(score).toBeGreaterThanOrEqual(500);
    if (!a.r.ok) throw new Error('join failed');
    a.c.close();
    const back = await client(url);
    expect(await back.req('player:resume', { code, playerToken: a.r.playerToken })).toMatchObject({ ok: true });
    const s = await back.waitFor<PlayerState>((x) => !!x.game);
    expect(s.you.name).toBe('A');
    expect((s.game as QuizPlayerView).me.score).toBe(score);
    expect(await back.req('player:resume', { code, playerToken: 'wrong' })).toEqual({ ok: false, error: 'bad_token' });
  });

  it('lets a host resume and replaces the old host socket', async () => {
    const { url } = await start();
    const { host, code, hostToken } = await newRoom(url);
    const second = await client(url);
    expect(await second.req('host:resume', { code, hostToken })).toMatchObject({ ok: true, code });
    await second.waitFor<HostState>((s) => s.role === 'host');
    await new Promise((r) => setTimeout(r, 100));
    expect(host.socket.connected).toBe(false);
  });

  it('plays a full game to the final and returns to the lobby', async () => {
    const { url } = await start();
    const { host, code } = await newRoom(url);
    const a = await joinPlayer(url, code, 'A');
    const b = await joinPlayer(url, code, 'B');
    await a.c.waitFor<PlayerState>((s) => s.games.find((g) => g.id === 'quiz')!.canStart); // the VIP may start
    expect(await b.c.req('game:start', { gameId: 'quiz' })).toEqual({ ok: false, error: 'not_allowed' });
    expect(await a.c.req('game:start', { gameId: 'quiz' })).toEqual({ ok: true });

    const answered = new Set<number>();
    const deadline = Date.now() + 15_000;
    while (!(host.last as HostState | null)?.game || (host.last as HostState).game!.phase !== 'final') {
      if (Date.now() > deadline) throw new Error('game did not finish');
      for (const p of [a, b]) {
        const s = p.c.last as PlayerState | null;
        const g = s?.game;
        if (g?.game === 'quiz' && g.phase === 'question' && !g.answered && g.question) {
          await p.c.req('game:input', { payload: { answer: rightIndex(g.question.options) } });
        }
      }
      answered.add((host.last as HostState | null)?.game?.index ?? 0);
      await new Promise((r) => setTimeout(r, 15));
    }
    const fin = host.last as HostState;
    expect(fin.game!.standings).toHaveLength(2);
    expect(fin.game!.standings[0]!.place).toBe(1);
    for (const row of fin.game!.standings) expect(row.score).toBeGreaterThanOrEqual(1500); // 3 correct answers, 500+ each
    expect(await host.req('game:toLobby')).toEqual({ ok: true });
    await a.c.waitFor<PlayerState>((s) => s.screen === 'lobby');
  });

  it('survives malformed payloads and keeps serving', async () => {
    const { url } = await start({ limits: { createPerMin: 100_000, failedAuthPerMin: 100_000 } });
    const c = await client(url);
    const garbage: unknown[] = [undefined, null, 0, 1.5, 'x', '', [], {}, { code: 5 }, { code: 'ABCD', name: {} }, { gameId: [] }, { payload: 1 }, 'x'.repeat(5000)];
    const events = ['host:create', 'host:resume', 'player:join', 'player:resume', 'game:start', 'game:toLobby', 'game:input', 'nope'];
    for (const ev of events) {
      for (const g of garbage) {
        c.socket.emit(ev, g); // no ack at all
        c.socket.emit(ev, g, 'not-a-function');
        if (ev === 'nope') continue; // unknown events are simply ignored and never acked
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 200);
          c.socket.emit(ev, g, () => {
            clearTimeout(t);
            resolve();
          });
        });
      }
    }
    c.socket.emit('player:join');
    // An oversized payload (> 256 KB) makes Socket.IO drop that connection, nothing else.
    const big = await client(url);
    big.socket.emit('player:join', { code: 'ABCD', name: 'a'.repeat(300_000) });
    await new Promise<void>((resolve) => big.socket.once('disconnect', () => resolve()));
    // the server is still healthy and a normal flow works
    const res = await fetch(`${url}/healthz`);
    expect(res.status).toBe(200);
    const { code } = await newRoom(url);
    expect((await joinPlayer(url, code, 'Ok')).r.ok).toBe(true);
  });

  it('rejects malformed input with proper error codes', async () => {
    const { url } = await start();
    const c = await client(url);
    expect(await c.req('player:join', { code: 'ABCD', name: '' })).toEqual({ ok: false, error: 'bad_request' });
    expect(await c.req('player:join', 'x')).toEqual({ ok: false, error: 'bad_request' });
    expect(await c.req('game:start', { gameId: 'quiz' })).toEqual({ ok: false, error: 'not_in_room' });
    expect(await c.req('game:input', { payload: { answer: 0 } })).toEqual({ ok: false, error: 'not_in_room' });
  });
});

describe('production behaviour', () => {
  it('serves /healthz without details and sets security headers', async () => {
    const { url } = await start({ production: true, publicUrl: 'https://example.com' });
    const res = await fetch(`${url}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('strict-transport-security')).toContain('max-age');
    expect(res.headers.get('x-powered-by')).toBeNull();
  });

  it('only accepts sockets from the PUBLIC_URL origin in production, anything locally', async () => {
    const prod = await start({ production: true, publicUrl: 'https://example.com' });
    const bad = new Client(prod.url, { Origin: 'https://evil.example' });
    await expect(bad.connected()).rejects.toBeTruthy();
    // A page's first polling request is a same-origin GET, which browsers send without Origin.
    const polling = await fetch(`${prod.url}/socket.io/?EIO=4&transport=polling`);
    expect(polling.status).toBe(200);
    const good = new Client(prod.url, { Origin: 'https://example.com' });
    await good.connected();
    expect(await good.req('host:create')).toMatchObject({ ok: true });

    const local = await start();
    const any = new Client(local.url, { Origin: 'https://whatever.example' });
    await any.connected();
  });

  it('rate-limits failed joins per IP but lets ten players behind one NAT join', async () => {
    const { url } = await start();
    const { code } = await newRoom(url);
    // 10 successful joins from the same IP never count against the limit
    for (let i = 0; i < 10; i++) expect((await joinPlayer(url, code, `N${i}`)).r.ok).toBe(true);
    // failures: 20 allowed, then blocked
    const c = await client(url);
    for (let i = 0; i < 20; i++) expect(await c.req('player:join', { code: 'ZZZZ', name: 'x' })).toEqual({ ok: false, error: 'room_not_found' });
    expect(await c.req('player:join', { code: 'ZZZZ', name: 'x' })).toEqual({ ok: false, error: 'rate_limited' });
    expect(await c.req('player:resume', { code, playerToken: 'x' })).toEqual({ ok: false, error: 'rate_limited' });
  });

  it('limits room creation per IP and the number of live rooms', async () => {
    const { url } = await start({ limits: { createPerMin: 2 } });
    const c = await client(url);
    expect((await c.req('host:create')).ok).toBe(true);
    expect((await c.req('host:create')).ok).toBe(true);
    expect(await c.req('host:create')).toEqual({ ok: false, error: 'rate_limited' });

    const s = await start({ limits: { maxRooms: 1 } });
    const d = await client(s.url);
    expect((await d.req('host:create')).ok).toBe(true);
    expect(await d.req('host:create')).toEqual({ ok: false, error: 'server_busy' });
  });

  it('uses X-Forwarded-For for limiting only when TRUST_PROXY is set', async () => {
    const trusted = await start({ trustProxy: 1, limits: { failedAuthPerMin: 1 } });
    const mk = async (ip: string, url: string) => {
      const c = new Client(url, { 'X-Forwarded-For': ip });
      await c.connected();
      return c;
    };
    const a = await mk('1.1.1.1', trusted.url);
    const b = await mk('2.2.2.2', trusted.url);
    await a.req('player:join', { code: 'ZZZZ', name: 'x' });
    expect(await a.req('player:join', { code: 'ZZZZ', name: 'x' })).toEqual({ ok: false, error: 'rate_limited' });
    expect(await b.req('player:join', { code: 'ZZZZ', name: 'x' })).toEqual({ ok: false, error: 'room_not_found' });

    const plain = await start({ limits: { failedAuthPerMin: 1 } });
    const c = await mk('1.1.1.1', plain.url);
    const d = await mk('2.2.2.2', plain.url);
    await c.req('player:join', { code: 'ZZZZ', name: 'x' });
    expect(await d.req('player:join', { code: 'ZZZZ', name: 'x' })).toEqual({ ok: false, error: 'rate_limited' });
  });
});

describe('funny answers over real sockets', () => {
  const funny = { rounds: 2, writeMs: 3000, voteMs: 3000, revealMs: 120, scoreboardMs: 80 };

  async function room(url: string, names: string[]) {
    const { host, code } = await newRoom(url);
    const players = [];
    for (const n of names) players.push(await joinPlayer(url, code, n));
    return { host, code, players };
  }

  it('needs 3 players, plays a full game to the final and then starts a quiz in the same room', async () => {
    const { url } = await start({ funny });
    const { host, players } = await room(url, ['A', 'B']);
    const [a, b] = players as [(typeof players)[0], (typeof players)[0]];
    expect(await host.req('game:start', { gameId: 'funny' })).toEqual({ ok: false, error: 'not_enough_players' });
    const c = await joinPlayer(url, (host.last as HostState).code, 'C');
    const all = [a, b, c];
    const listing = await a.c.waitFor<PlayerState>((s) => s.games.find((g) => g.id === 'funny')?.canStart === true);
    expect(listing.games.find((g) => g.id === 'funny')).toMatchObject({ minPlayers: 3, enabled: true });
    expect(await b.c.req('game:start', { gameId: 'funny' })).toEqual({ ok: false, error: 'not_allowed' });
    expect(await a.c.req('game:start', { gameId: 'funny' })).toEqual({ ok: true });

    const deadline = Date.now() + 15_000;
    while ((host.last as HostState).game?.phase !== 'final') {
      if (Date.now() > deadline) throw new Error('game did not finish');
      for (const p of all) {
        const g = (p.c.last as PlayerState | null)?.game;
        if (g?.game !== 'funny') continue;
        if (g.phase === 'write' && g.myAnswer === null) {
          await p.c.req('game:input', { payload: { type: 'answer', text: `ответ ${p.c.last && (p.c.last as PlayerState).you.name} 😂` } });
        } else if (g.phase === 'vote' && g.myVotes === null) {
          const pick = g.answers.find((x) => !x.mine)!;
          const own = g.answers.find((x) => x.mine);
          if (own) expect(await p.c.req('game:input', { payload: { type: 'vote', ids: [own.id] } })).toEqual({ ok: false, error: 'own_answer' });
          await p.c.req('game:input', { payload: { type: 'vote', ids: [pick.id] } });
        }
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    const fin = host.last as HostState;
    expect(fin.game!.standings).toHaveLength(3);
    expect(fin.game!.standings.reduce((sum, r) => sum + r.score, 0)).toBeGreaterThan(0);
    expect(await host.req('game:toLobby')).toEqual({ ok: true });
    await a.c.waitFor<PlayerState>((s) => s.screen === 'lobby');
    expect(await a.c.req('game:start', { gameId: 'quiz' })).toEqual({ ok: true });
    await host.waitFor<HostState>((s) => s.game?.game === 'quiz' && s.game.phase === 'question');
  });

  it('restores the player\'s own state after a reconnect during write and during vote', async () => {
    const { url } = await start({ funny: { ...funny, writeMs: 4000, voteMs: 4000 } });
    const { host, code, players } = await room(url, ['A', 'B', 'C']);
    const [a, b, c] = players as [(typeof players)[0], (typeof players)[0], (typeof players)[0]];
    expect(await host.req('game:start', { gameId: 'funny' })).toEqual({ ok: true });
    await a.c.waitFor<PlayerState>((s) => s.game?.phase === 'write');
    expect(await a.c.req('game:input', { payload: { type: 'answer', text: '  мой   ответ ' } })).toEqual({ ok: true });
    if (!a.r.ok) throw new Error('join failed');

    a.c.close();
    const a2 = await client(url);
    expect(await a2.req('player:resume', { code, playerToken: a.r.playerToken })).toMatchObject({ ok: true });
    const w = await a2.waitFor<PlayerState>((s) => s.game?.phase === 'write');
    expect((w.game as { myAnswer: string | null }).myAnswer).toBe('мой ответ');

    expect(await b.c.req('game:input', { payload: { type: 'answer', text: 'второй' } })).toEqual({ ok: true });
    expect(await c.c.req('game:input', { payload: { type: 'answer', text: 'третий' } })).toEqual({ ok: true });
    const v = await a2.waitFor<PlayerState>((s) => s.game?.phase === 'vote');
    const g = v.game as Extract<NonNullable<PlayerState['game']>, { game: 'funny' }>;
    expect(g.answers.filter((x) => x.mine).map((x) => x.text)).toEqual(['мой ответ']);
    const pick = g.answers.find((x) => !x.mine)!;
    expect(await a2.req('game:input', { payload: { type: 'vote', ids: [pick.id] } })).toEqual({ ok: true });

    a2.close();
    const a3 = await client(url);
    expect(await a3.req('player:resume', { code, playerToken: a.r.playerToken })).toMatchObject({ ok: true });
    const v2 = await a3.waitFor<PlayerState>((s) => s.game?.phase === 'vote');
    const g2 = v2.game as typeof g;
    expect(g2.myVotes).toEqual([pick.id]);
    expect(g2.answers.find((x) => x.mine)!.text).toBe('мой ответ');
  });

  it('survives malformed funny payloads', async () => {
    const { url } = await start({ funny });
    const { host, players } = await room(url, ['A', 'B', 'C']);
    expect(await host.req('game:start', { gameId: 'funny' })).toEqual({ ok: true });
    const a = players[0]!;
    for (const payload of [null, 1, 'x', {}, { type: 'vote' }, { type: 'vote', ids: null }, { type: 'answer', text: { a: 1 } }, { type: 'answer', text: 'x'.repeat(10_000) }]) {
      expect(await a.c.req('game:input', { payload })).toEqual({ ok: false, error: 'bad_input' });
    }
    expect(await a.c.req('game:input', { payload: { type: 'answer', text: 'ok' } })).toEqual({ ok: true });
  });
});

describe('who game over real sockets', () => {
  it('plays a full game to the final', async () => {
    const { url } = await start({ who: { voteMs: 3000, revealMs: 60, scoreboardMs: 60 } });
    const { host, code } = await newRoom(url);
    const players = [];
    for (const n of ['A', 'B', 'C']) players.push(await joinPlayer(url, code, n));
    expect(await host.req('game:start', { gameId: 'who' })).toEqual({ ok: true });
    const first = players[0]!.r;
    if (!first.ok) throw new Error(first.error);

    for (let round = 1; round <= 10; round++) {
      for (const p of players) {
        await p.c.waitFor<PlayerState>((s) => s.game?.game === 'who' && s.game.phase === 'vote' && s.game.index === round);
        expect(await p.c.req('game:input', { payload: { type: 'vote', playerId: first.playerId } })).toEqual({ ok: true });
      }
    }
    const fin = await host.waitFor<HostState>((s) => s.game?.phase === 'final');
    const game = fin.game as WhoHostView;
    expect(game.standings.map((s) => s.score)).toEqual([2000, 2000, 2000]);
    expect(game.titles).toEqual([expect.objectContaining({ playerId: first.playerId, votes: 3 })]);
    expect(await host.req('game:toLobby')).toEqual({ ok: true });
  });
});

describe('lie and spy over real sockets', () => {
  async function table(options: AppOptions, gameId: string) {
    const { url } = await start(options);
    const { host, code } = await newRoom(url);
    const players = [];
    for (const n of ['A', 'B', 'C']) players.push(await joinPlayer(url, code, n));
    expect(await host.req('game:start', { gameId })).toEqual({ ok: true });
    return { host, players };
  }

  it('plays a full game of lies to the final', async () => {
    const { host, players } = await table({ lie: { rounds: 2, writeMs: 3000, voteMs: 3000, revealMs: 60, scoreboardMs: 60 } }, 'lie');
    for (let round = 1; round <= 2; round++) {
      for (const [i, p] of players.entries()) {
        await p.c.waitFor<PlayerState>((s) => s.game?.game === 'lie' && s.game.phase === 'write' && s.game.index === round);
        expect(await p.c.req('game:input', { payload: { type: 'lie', text: `выдумка номер ${i}` } })).toEqual({ ok: true });
      }
      for (const [i, p] of players.entries()) {
        const s = await p.c.waitFor<PlayerState>((st) => st.game?.game === 'lie' && st.game.phase === 'vote' && st.game.index === round);
        const options = s.game?.game === 'lie' ? s.game.options : [];
        const other = options.find((o) => o.text === `Выдумка номер ${(i + 1) % 3}`)!;
        expect(await p.c.req('game:input', { payload: { type: 'vote', id: other.id } })).toEqual({ ok: true });
      }
    }
    const fin = await host.waitFor<HostState>((s) => s.game?.phase === 'final');
    expect((fin.game as LieHostView).standings.map((s) => s.score)).toEqual([300, 300, 300]);
    expect(await host.req('game:toLobby')).toEqual({ ok: true });
  });

  it('plays a full broken telephone to the final', async () => {
    const chain = { textMs: 3000, drawMs: 3000, showTextMs: 60, showDrawingMs: 60, showMissedMs: 60, showLastMs: 60, showMinMs: 0 };
    const { host, players } = await table({ chain }, 'chain');
    for (let step = 1; step <= 3; step++) {
      for (const [i, p] of players.entries()) {
        const phase = step === 2 ? 'draw' : 'write';
        await p.c.waitFor<PlayerState>((s) => s.game?.game === 'chain' && s.game.phase === phase && s.game.index === step);
        if (phase === 'write') {
          expect(await p.c.req('game:input', { payload: { type: 'text', step, text: `фраза ${i}` } })).toEqual({ ok: true });
        } else {
          const stroke = { c: 0, w: 1, p: [1, 2, 3, 4] };
          expect(await p.c.req('game:input', { payload: { type: 'op', step, seq: 1, op: { kind: 'stroke', stroke } } })).toEqual({ ok: true });
          expect(await p.c.req('game:input', { payload: { type: 'done', step, done: true } })).toEqual({ ok: true });
        }
      }
    }
    const fin = await host.waitFor<HostState>((s) => s.game?.phase === 'final');
    expect(fin.game!.standings).toHaveLength(3);
    expect(await host.req('game:toLobby')).toEqual({ ok: true });
  });

  it('plays a full impostor game to the final', async () => {
    const { host, players } = await table({ spy: { clueMs: 3000, voteMs: 3000, guessMs: 3000, revealMs: 60, scoreboardMs: 60 } }, 'spy');
    const ids = players.map((p) => (p.r.ok ? p.r.playerId : ''));
    const inPhase = async (i: number, phase: string, round: number) => {
      const s = await players[i]!.c.waitFor<PlayerState>((st) => st.game?.game === 'spy' && st.game.phase === phase && st.game.index === round);
      return s.game as SpyPlayerView;
    };
    for (let round = 1; round <= 3; round++) {
      for (const phase of ['clue1', 'clue2']) {
        for (const i of [0, 1, 2]) {
          await inPhase(i, phase, round);
          expect(await players[i]!.c.req('game:input', { payload: { type: 'hint', text: `намёк ${i}` } })).toEqual({ ok: true });
        }
      }
      let spy = -1;
      for (const i of [0, 1, 2]) if ((await inPhase(i, 'vote', round)).impostor) spy = i;
      for (const i of [0, 1, 2]) {
        const target = i === spy ? ids[(i + 1) % 3]! : ids[spy]!;
        expect(await players[i]!.c.req('game:input', { payload: { type: 'vote', playerId: target } })).toEqual({ ok: true });
      }
      expect((await inPhase(spy, 'guess', round)).guess!.options!.length).toBeGreaterThanOrEqual(6);
      expect(await players[spy]!.c.req('game:input', { payload: { type: 'guess', index: 0 } })).toEqual({ ok: true });
    }
    const fin = await host.waitFor<HostState>((s) => s.game?.phase === 'final');
    expect((fin.game as SpyHostView).standings).toHaveLength(3);
    expect(await host.req('game:toLobby')).toEqual({ ok: true });
  });
});

describe('popular answers over real sockets', () => {
  it('plays a full game with a live MC to the final', async () => {
    const { url } = await start({ top: { conferMs: 3000, run1Ms: 3000, run2Ms: 3000 } });
    const { host, code } = await newRoom(url);
    const players = [];
    for (const n of ['A', 'B', 'C', 'D', 'E']) players.push(await joinPlayer(url, code, n));
    expect(await host.req('game:start', { gameId: 'top' })).toEqual({ ok: true });
    const mc = players[0]!.c;
    const view = async (phase: string) => (await mc.waitFor<PlayerState>((s) => s.game?.game === 'top' && s.game.phase === phase)).game as TopPlayerView;
    /** Sends one MC action and waits for the state that follows it. */
    const act = async (input: Record<string, unknown>) => {
      const rev = () => (mc.last as PlayerState & { game: TopPlayerView }).game.mc!.rev;
      const before = rev();
      expect(await mc.req('game:input', { payload: input.type === 'pick' ? input : { ...input, rev: before } })).toEqual({ ok: true });
      await mc.waitFor<PlayerState>(() => rev() > before);
    };
    await view('setup');
    await act({ type: 'next' });
    for (let round = 0; round < 3; round++) {
      await act({ type: 'next' });
      const pair = (await view('faceoff')).pair!;
      const ids = players.map((p) => (p.r.ok ? p.r.playerId : ''));
      expect(await players[ids.indexOf(pair[0])]!.c.req('game:input', { payload: { type: 'buzz' } })).toEqual({ ok: true });
      await mc.waitFor<PlayerState>((s) => s.game?.game === 'top' && s.game.active === 0);
      for (let line = 0; line < 6; line++) await act({ type: 'open', line });
      await view('roundEnd');
      await act({ type: 'next' });
    }
    await act({ type: 'next' }); // confer
    await act({ type: 'next' }); // reverse
    await act({ type: 'miss' });
    await act({ type: 'miss' });
    await act({ type: 'next' }); // bigPick
    await act({ type: 'next' }); // run1
    for (let question = 0; question < 5; question++) await act({ type: 'pick', question, line: 0 });
    await act({ type: 'next' }); // show1
    await act({ type: 'next' }); // run2
    for (let question = 0; question < 5; question++) await act({ type: 'pick', question, line: 1 });
    await act({ type: 'next' }); // show2
    await act({ type: 'next' }); // final
    const fin = await host.waitFor<HostState>((s) => s.game?.phase === 'final');
    expect((fin.game as TopHostView).standings).toHaveLength(4);
    expect((fin.game as TopHostView).winner).toBe(0);
    expect(await host.req('game:toLobby')).toEqual({ ok: true });
  });
});

describe('drawing game over real sockets', () => {
  const draw = { drawMs: 4000, guessMs: 3000, revealMs: 100 };
  type DrawPlayerState = PlayerState & { game: DrawPlayerView };

  async function room(url: string, names: string[]) {
    const { host, code } = await newRoom(url);
    const players = [];
    for (const n of names) players.push(await joinPlayer(url, code, n));
    return { host, code, players };
  }

  const stroke = { c: 1, w: 1, p: [10, 10, 500, 500, 990, 990] };

  it('needs 3 players and plays a full game to the final', async () => {
    const { url } = await start({ words: fakeWords(22), draw });
    const { host, players } = await room(url, ['A', 'B']);
    expect(await host.req('game:start', { gameId: 'draw' })).toEqual({ ok: false, error: 'not_enough_players' });
    const c = await joinPlayer(url, (host.last as HostState).code, 'C');
    const all = [...players, c];
    expect(await host.req('game:start', { gameId: 'draw' })).toEqual({ ok: true });

    // Each player draws and finishes; the word is only in their own view.
    for (const p of all) {
      const s = await p.c.waitFor<DrawPlayerState>((x) => x.game?.game === 'draw' && x.game.phase === 'draw');
      expect(s.game.myWord).toBeTruthy();
      expect(await p.c.req('game:input', { payload: { type: 'op', seq: 1, op: { kind: 'stroke', stroke } } })).toEqual({ ok: true });
      expect(await p.c.req('game:input', { payload: { type: 'done', done: true } })).toEqual({ ok: true });
    }

    const deadline = Date.now() + 15_000;
    const wordsByPlayer = new Map<string, string>();
    for (const p of all) wordsByPlayer.set((p.c.last as PlayerState).you.id, (p.c.states.find((s) => (s as PlayerState).game?.game === 'draw' && (s as DrawPlayerState).game.myWord) as DrawPlayerState).game.myWord as string);
    while ((host.last as HostState).game?.phase !== 'final') {
      if (Date.now() > deadline) throw new Error('game did not finish');
      const h = (host.last as HostState).game;
      if (h?.game === 'draw' && h.phase === 'guess' && h.artistId) {
        expect(h.strokes).toHaveLength(1);
        for (const p of all) {
          const me = (p.c.last as PlayerState).you.id;
          if (me === h.artistId) continue;
          await p.c.req('game:input', { payload: { type: 'guess', text: wordsByPlayer.get(h.artistId)!.toUpperCase() } });
        }
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    const fin = host.last as HostState;
    expect(fin.game!.standings).toHaveLength(3);
    expect(fin.game!.standings.reduce((sum, r) => sum + r.score, 0)).toBeGreaterThan(0);
    expect(await host.req('game:toLobby')).toEqual({ ok: true });
  });

  it('restores strokes and lastSeq after a reconnect during the draw phase', async () => {
    const { url } = await start({ words: fakeWords(22), draw: { ...draw, drawMs: 6000 } });
    const { host, code, players } = await room(url, ['A', 'B', 'C']);
    const a = players[0]!;
    if (!a.r.ok) throw new Error('join failed');
    expect(await host.req('game:start', { gameId: 'draw' })).toEqual({ ok: true });
    await a.c.waitFor<PlayerState>((s) => s.game?.phase === 'draw');
    expect(await a.c.req('game:input', { payload: { type: 'op', seq: 1, op: { kind: 'stroke', stroke } } })).toEqual({ ok: true });
    expect(await a.c.req('game:input', { payload: { type: 'op', seq: 2, op: { kind: 'stroke', stroke: { ...stroke, c: 3 } } } })).toEqual({ ok: true });
    a.c.close();
    const a2 = await client(url);
    expect(await a2.req('player:resume', { code, playerToken: a.r.playerToken })).toMatchObject({ ok: true });
    const s = await a2.waitFor<DrawPlayerState>((x) => x.game?.phase === 'draw');
    expect(s.game.lastSeq).toBe(2);
    expect(s.game.strokes).toEqual([stroke, { ...stroke, c: 3 }]);
    // A retried op after the reconnect is acknowledged and not applied twice.
    expect(await a2.req('game:input', { payload: { type: 'op', seq: 2, op: { kind: 'stroke', stroke: { ...stroke, c: 3 } } } })).toEqual({ ok: true });
    expect(await a2.req('game:input', { payload: { type: 'op', seq: 3, op: { kind: 'undo' } } })).toEqual({ ok: true });
    expect(await a2.req('game:input', { payload: { type: 'op', seq: 5, op: { kind: 'clear' } } })).toEqual({ ok: false, error: 'bad_input' });
  });

  it('survives malformed draw payloads and accepts a maximum-size stroke within the socket limit', async () => {
    const { url } = await start({ words: fakeWords(22), draw });
    const { host, players } = await room(url, ['A', 'B', 'C']);
    expect(await host.req('game:start', { gameId: 'draw' })).toEqual({ ok: true });
    const a = players[0]!;
    for (const payload of [null, 1, 'x', {}, { type: 'op' }, { type: 'op', seq: 1, op: { kind: 'stroke', stroke: { c: 0, w: 0, p: 'nope' } } }, { type: 'guess', text: 'x'.repeat(5000) }, { type: 'done' }]) {
      expect(await a.c.req('game:input', { payload })).toEqual({ ok: false, error: 'bad_input' });
    }
    const max = { c: 6, w: 2, p: Array.from({ length: 400 }, () => 999) };
    const payload = { type: 'op', seq: 1, op: { kind: 'stroke', stroke: max } };
    expect(JSON.stringify({ payload }).length).toBeLessThan(16 * 1024);
    expect(await a.c.req('game:input', { payload })).toEqual({ ok: true });
    expect(await a.c.req('game:input', { payload: { type: 'swap' } })).toEqual({ ok: false, error: 'not_allowed' });
  });
});
