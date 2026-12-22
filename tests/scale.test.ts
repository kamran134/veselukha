import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { io, type ManagerOptions, type Socket, type SocketOptions } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type AppOptions, type RunningApp } from '../server/app';
import { BackgroundStore } from '../server/backgrounds';
import { loadConfig } from '../server/config';
import { PgliteDb } from '../server/db/pglite';
import { RoomManager } from '../server/roomManager';
import { CODE_ALPHABET, CODE_GROUPS, codeGroup, type Ack, type HostState, type RoomState } from '../shared/protocol';
import { fakePrompts, fakeQuestions, fakeWords, rightIndex } from './helpers';

const PASS = 'correct horse battery';

let apps: RunningApp[] = [];
let sockets: Socket[] = [];
let dirs: string[] = [];
let dbs: PgliteDb[] = [];

afterEach(async () => {
  for (const s of sockets) s.close();
  sockets = [];
  for (const a of apps) await a.close();
  apps = [];
  for (const db of dbs) await db.close();
  dbs = [];
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'veselukha-scale-test-'));
  dirs.push(d);
  return d;
};

async function start(options: AppOptions = {}) {
  const app = createApp({
    questions: fakeQuestions(12),
    prompts: fakePrompts(12),
    words: fakeWords(22),
    quiz: { questionsPerGame: 1, questionMs: 5000, revealMs: 50, scoreboardMs: 50 },
    staticDir: '/nonexistent',
    adminLog: () => {},
    ...options,
  });
  apps.push(app);
  await app.ready;
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const port = (app.server.address() as AddressInfo).port;
  return { app, port, url: `http://127.0.0.1:${port}` };
}

async function until(what: string, check: () => boolean | Promise<boolean>, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

interface Client {
  socket: Socket;
  last: () => RoomState | null;
  closed: () => string | null;
  req: <T extends object = object>(event: string, payload?: unknown) => Promise<Ack<T>>;
}

async function client(url: string, opts: Partial<ManagerOptions & SocketOptions> = {}): Promise<Client> {
  const socket = io(url, { transports: ['websocket'], forceNew: true, reconnection: false, ...opts });
  sockets.push(socket);
  let last: RoomState | null = null;
  let closed: string | null = null;
  socket.on('state', (s: RoomState) => (last = s));
  socket.on('closed', (n: { reason: string }) => (closed = n.reason));
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });
  return {
    socket,
    last: () => last,
    closed: () => closed,
    req: (event, payload) => socket.timeout(3000).emitWithAck(event, payload) as never,
  };
}

async function room(url: string, players = 0) {
  const host = await client(url);
  const r = await host.req<{ code: string; hostToken: string }>('host:create');
  if (!r.ok) throw new Error(r.error);
  const phones: Client[] = [];
  for (let i = 0; i < players; i++) {
    const p = await client(url);
    const joined = await p.req('player:join', { code: r.code, name: `P${i}` });
    if (!joined.ok) throw new Error(joined.error);
    phones.push(p);
  }
  return { host, phones, code: r.code, hostToken: r.hostToken };
}

function get(port: number, urlPath: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: urlPath, agent: false }, (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
      })
      .on('error', reject);
  });
}

const phase = (c: Client) => (c.last() as HostState | null)?.game?.phase;

/** Answers the only question correctly-or-not and waits for the final screen. */
async function playQuiz(host: Client, phones: Client[]) {
  for (const p of phones) {
    await until('question', () => phase(p) === 'question');
    const options = (p.last()!.game as { question: { options: string[] } }).question.options;
    await p.req('game:input', { payload: { answer: rightIndex(options) } });
  }
  await until('final', () => phase(host) === 'final');
}

describe('code groups', () => {
  it('cover the code alphabet exactly', () => {
    expect(CODE_GROUPS.join('')).toBe(CODE_ALPHABET);
    expect(codeGroup('abcd')).toBe(0);
    expect(codeGroup(' XAAA')).toBe(5);
    expect(codeGroup('IAAA')).toBeNull();
    expect(codeGroup('')).toBeNull();
  });

  const codes = (slot: number | undefined, n: number) => {
    const manager = new RoomManager(() => ({}) as never, slot);
    return Array.from({ length: n }, () => manager.create().code);
  };

  it('restrict new codes to the letter group of the slot', () => {
    CODE_GROUPS.forEach((group, slot) => {
      for (const code of codes(slot, 100)) {
        expect(group).toContain(code[0]);
        expect(codeGroup(code)).toBe(slot);
      }
    });
    expect(new Set(codes(undefined, 600).map((c) => codeGroup(c))).size).toBe(CODE_GROUPS.length);
  });

  it('are read from the environment', () => {
    expect(loadConfig({}).instanceSlot).toBeUndefined();
    expect(loadConfig({}).drainMaxMs).toBe(3 * 60 * 60_000);
    expect(loadConfig({ INSTANCE_SLOT: '5', DRAIN_MAX_MS: '1000' })).toMatchObject({ instanceSlot: 5, drainMaxMs: 1000 });
    for (const bad of ['6', '-1', 'a', '1.5']) expect(() => loadConfig({ INSTANCE_SLOT: bad })).toThrow(/INSTANCE_SLOT/);
    expect(() => loadConfig({ DRAIN_MAX_MS: '0' })).toThrow(/DRAIN_MAX_MS/);
  });
});

describe('draining', () => {
  it('closes lobby rooms at once, tells every client and reports when nothing is left', async () => {
    let drained = 0;
    const { app, url } = await start({ onDrained: () => drained++ });
    const { host, phones } = await room(url, 2);
    app.drain();
    await until('closed', () => host.closed() !== null && phones[0]!.closed() !== null);
    expect(host.closed()).toBe('server_updated');
    await until('disconnected', () => host.socket.disconnected && phones[0]!.socket.disconnected);
    expect(app.manager.size()).toBe(0);
    await until('drained', () => drained === 1);
  });

  it('keeps a running game, refuses other traffic and closes the room on toLobby', async () => {
    let drained = 0;
    const { app, url, port } = await start({ onDrained: () => drained++ });
    const { host, phones, code, hostToken } = await room(url, 2);
    // Connected without a room before the drain, over both transports.
    const idle = await client(url);
    expect((await host.req('game:start', { gameId: 'quiz' })).ok).toBe(true);
    app.drain();

    for (const urlPath of ['/', '/host', '/healthz', '/api/records', '/socket.io/?EIO=4&transport=polling', '/socket.io/?EIO=4&transport=polling&room=ZZZZZ']) {
      const res = await get(port, urlPath);
      expect(res.status, urlPath).toBe(503);
      expect(res.headers['retry-after']).toBe('1');
    }
    expect(JSON.parse((await get(port, '/healthz')).text)).toEqual({ draining: true });
    await expect(client(url)).rejects.toThrow();
    await expect(client(url, { query: { room: 'ZZZZZ' } })).rejects.toThrow();

    // Sockets for the existing room still connect, by polling (with upgrade) and by WebSocket.
    const polling = await client(url, { query: { room: code }, transports: ['polling'] });
    expect((await polling.req('host:resume', { code, hostToken: 'wrong' })).ok).toBe(false);
    const upgraded = await client(url, { query: { room: code }, transports: ['polling', 'websocket'] });
    await until('upgrade', () => upgraded.socket.io.engine.transport.name === 'websocket');
    const resumed = await client(url, { query: { room: code.toLowerCase() } });
    expect((await resumed.req('host:resume', { code, hostToken })).ok).toBe(true);

    // Established sockets keep working, but nothing new is created here.
    expect(await idle.req('host:create')).toEqual({ ok: false, error: 'server_busy' });
    expect(await resumed.req('game:start', { gameId: 'quiz' })).toEqual({ ok: false, error: 'game_started' });

    await playQuiz(resumed, phones);
    expect(app.manager.size()).toBe(1);
    expect(drained).toBe(0);
    expect((await resumed.req('game:toLobby')).ok).toBe(true);
    await until('closed', () => resumed.closed() === 'server_updated' && phones.every((p) => p.closed() === 'server_updated'));
    await until('drained', () => drained === 1);
  });

  it('delivers the goodbye to a long-polling client', async () => {
    const { app, url } = await start();
    const host = await client(url, { transports: ['polling'] });
    expect((await host.req('host:create')).ok).toBe(true);
    app.drain();
    await until('closed', () => host.closed() === 'server_updated');
  });

  it('closes a finished room after a while, and on a new game request', async () => {
    const { app, url } = await start({ timing: { drainFinishedMs: 200 } });
    const a = await room(url, 2);
    const b = await room(url, 2);
    await a.host.req('game:start', { gameId: 'quiz' });
    await b.host.req('game:start', { gameId: 'quiz' });
    app.drain();
    await playQuiz(a.host, a.phones);
    await until('closed by timer', () => a.host.closed() === 'server_updated');
    expect(app.manager.get(b.code)).toBeDefined();
    await playQuiz(b.host, b.phones);
    expect(await b.host.req('game:start', { gameId: 'quiz' })).toEqual({ ok: false, error: 'server_busy' });
    await until('closed by request', () => b.host.closed() === 'server_updated');
  });

  it('closes a room whose game had already finished', async () => {
    const { app, url } = await start();
    const { host, phones } = await room(url, 2);
    await host.req('game:start', { gameId: 'quiz' });
    await playQuiz(host, phones);
    app.drain();
    await until('closed', () => host.closed() === 'server_updated');
  });

  it('closes everything after DRAIN_MAX_MS', async () => {
    let drained = 0;
    const { app, url } = await start({ drainMaxMs: 150, onDrained: () => drained++ });
    const { host, phones } = await room(url, 2);
    await host.req('game:start', { gameId: 'quiz' });
    app.drain();
    expect(app.manager.size()).toBe(1);
    await until('closed', () => host.closed() === 'server_updated' && phones.every((p) => p.closed() === 'server_updated'));
    await until('drained', () => drained === 1);
  });
});

describe('state shared between processes', () => {
  const db = () => {
    const d = new PgliteDb();
    dbs.push(d);
    return d;
  };
  const admin = (url: string, method: string, urlPath: string, cookie = '', body?: unknown) =>
    fetch(`${url}/api/admin${urlPath}`, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  const login = async (url: string) => (await admin(url, 'POST', '/login', '', { password: PASS })).headers.get('set-cookie')!.split(';')[0]!;

  it('accepts on one process an admin session made on another', async () => {
    const shared = db();
    const one = await start({ db: shared, adminPassword: PASS });
    const two = await start({ db: shared, adminPassword: PASS });
    const cookie = await login(one.url);
    expect((await admin(two.url, 'GET', '/session', cookie)).status).toBe(200);
    expect((await admin(two.url, 'POST', '/logout', cookie)).status).toBe(200);
    expect((await admin(one.url, 'GET', '/session', cookie)).status).toBe(401);
  });

  it('expires database sessions and keeps at most 20', async () => {
    const shared = db();
    let now = 1_000_000;
    const { url } = await start({ db: shared, adminPassword: PASS, now: () => now++ });
    const first = await login(url);
    for (let i = 0; i < 20; i++) await login(url);
    expect((await shared.query('select 1 from admin_sessions')).rows).toHaveLength(20);
    expect((await admin(url, 'GET', '/session', first)).status).toBe(401);
    const last = await login(url);
    now += 13 * 60 * 60_000;
    expect((await admin(url, 'GET', '/session', last)).status).toBe(401);
    expect((await shared.query('select 1 from admin_sessions')).rows).toHaveLength(0);
  });

  it('picks up content edited through another process', async () => {
    const shared = db();
    const one = await start({ db: shared, adminPassword: PASS, contentPollMs: 30 });
    const two = await start({ db: shared, adminPassword: PASS, contentPollMs: 30 });
    const cookie = await login(one.url);
    const read = async () =>
      (await (await admin(two.url, 'GET', '/content/funny', cookie)).json()) as { custom: boolean; items: { text: string }[] };
    const items = (prefix: string) => Array.from({ length: 6 }, (_, i) => ({ text: `${prefix} ${i}` }));

    expect((await admin(one.url, 'PUT', '/content/funny', cookie, { items: items('first') })).status).toBe(200);
    await until('appeared', async () => (await read()).items[0]!.text === 'first 0');
    expect((await admin(one.url, 'PUT', '/content/funny', cookie, { items: items('second') })).status).toBe(200);
    await until('changed', async () => (await read()).items[0]!.text === 'second 0');
    expect((await admin(one.url, 'POST', '/content/funny/reset', cookie)).status).toBe(200);
    await until('reset', async () => !(await read()).custom);
    expect((await read()).items[0]!.text).toBe('Задание 0');
  });

  it('sees a reset made elsewhere of a set this process wrote itself', async () => {
    const shared = db();
    const one = await start({ db: shared, adminPassword: PASS, contentPollMs: 60_000 });
    const two = await start({ db: shared, adminPassword: PASS, contentPollMs: 30 });
    const cookie = await login(one.url);
    const items = Array.from({ length: 6 }, (_, i) => ({ text: `mine ${i}` }));
    await admin(two.url, 'PUT', '/content/funny', cookie, { items });
    await admin(one.url, 'POST', '/content/funny/reset', cookie);
    await until('reset', async () => !((await (await admin(two.url, 'GET', '/content/funny', cookie)).json()) as { custom: boolean }).custom);
  });

  it('reloads the background index written by another store', () => {
    const dir = tmp();
    const one = new BackgroundStore(dir);
    const two = new BackgroundStore(dir);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('x')]);
    const a = one.add('first', png);
    expect(two.all().map((b) => b.name)).toEqual(['first']);
    two.add('second', png);
    expect(one.all().map((b) => b.name)).toEqual(['first', 'second']);
    expect(a.ok && two.remove(a.record.id)).toBe(true);
    expect(one.all().map((b) => b.name)).toEqual(['second']);
  });
});
