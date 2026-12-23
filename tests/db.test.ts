import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type RunningApp } from '../server/app';
import { StorageError } from '../server/contentBackends';
import { ContentStore } from '../server/contentStore';
import { PgliteDb } from '../server/db/pglite';
import { migrate } from '../server/db/migrate';
import { HistoryRecorder, type GameSummary } from '../server/history';
import { fakePrompts, fakeQuestions, fakeWords, fakeLies, fakeCategories, fakeTop } from './helpers';

const PASS = 'correct horse battery';
const builtin = () => ({ quiz: fakeQuestions(12), funny: fakePrompts(12), draw: fakeWords(22), who: fakePrompts(12), lie: fakeLies(12), spy: fakeCategories(12), chain: fakePrompts(40), top: fakeTop(12) });

let dirs: string[] = [];
let apps: RunningApp[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'veselukha-db-test-'));
  dirs.push(d);
  return d;
};
afterEach(async () => {
  for (const a of apps) await a.close();
  apps = [];
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const promptItems = (n: number, prefix: string) => fakePrompts(n).map((p, i) => ({ id: `${prefix}${i}`, text: `${prefix} задание ${i}` }));

async function freshDb() {
  const db = new PgliteDb();
  await migrate(db);
  return db;
}

describe('PgContentBackend through ContentStore', () => {
  it('round-trips replace / get / reset and survives a restart', async () => {
    const db = await freshDb();
    const store = new ContentStore({ builtin: builtin(), db });
    await store.init();
    expect(store.isCustom('funny')).toBe(false);
    expect(await store.replace('funny', promptItems(6, 'n'))).toEqual({ ok: true, count: 6 });
    expect(store.get('funny').map((p) => p.id)).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', 'n5']);
    // Another process sees the same list, in the same order.
    const second = new ContentStore({ builtin: builtin(), db });
    await second.init();
    expect(second.isCustom('funny')).toBe(true);
    expect(second.get('funny')).toEqual(store.get('funny'));
    // Replacing again drops the old rows.
    await store.replace('funny', promptItems(5, 'm'));
    const third = new ContentStore({ builtin: builtin(), db });
    await third.init();
    expect(third.get('funny').map((p) => p.id)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
    await store.reset('funny');
    expect(store.isCustom('funny')).toBe(false);
    expect(store.get('funny')).toEqual(builtin().funny);
    expect((await db.query('select 1 from content_items')).rows).toHaveLength(0);
    await db.close();
  });

  it('keeps the cache when the write fails', async () => {
    const db = await freshDb();
    const store = new ContentStore({ builtin: builtin(), db });
    await store.init();
    await store.replace('funny', promptItems(5, 'a'));
    await db.close();
    await expect(store.replace('funny', promptItems(6, 'b'))).rejects.toBeInstanceOf(StorageError);
    expect(store.get('funny').map((p) => p.id)).toEqual(['a0', 'a1', 'a2', 'a3', 'a4']);
    await expect(store.reset('funny')).rejects.toBeInstanceOf(StorageError);
    expect(store.isCustom('funny')).toBe(true);
  });

  it('uses the built-in list when a stored set is invalid', async () => {
    const db = await freshDb();
    await db.query("insert into content_sets (set_name) values ('quiz')");
    await db.query("insert into content_items (set_name, position, item_id, data) values ('quiz', 0, 'x', '{\"id\":\"x\"}')");
    const warnings: string[] = [];
    const store = new ContentStore({ builtin: builtin(), db, warn: (m) => warnings.push(m) });
    await store.init();
    expect(store.isCustom('quiz')).toBe(false);
    expect(store.get('quiz')).toEqual(builtin().quiz);
    expect(warnings[0]).toMatch(/invalid/);
    await db.close();
  });

  it('imports a valid file once, renames it, and never repeats', async () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'content'));
    fs.writeFileSync(path.join(dir, 'content', 'funny.json'), JSON.stringify(promptItems(6, 'f')));
    fs.writeFileSync(path.join(dir, 'content', 'draw.json'), '{ not json');
    const db = await freshDb();
    const logs: string[] = [];
    const warnings: string[] = [];
    const store = new ContentStore({ builtin: builtin(), db, dataDir: dir, warn: (m) => warnings.push(m) });
    await store.init((l) => logs.push(l));
    expect(logs).toEqual(['content: imported funny (6 items)']);
    expect(store.get('funny').map((p) => p.id)).toEqual(['f0', 'f1', 'f2', 'f3', 'f4', 'f5']);
    expect(fs.existsSync(path.join(dir, 'content', 'funny.json'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'content', 'funny.imported.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'content', 'draw.json'))).toBe(true); // the broken file stays for a human
    expect(warnings.some((w) => w.includes('draw.json'))).toBe(true);
    // A leftover file does not overwrite what the admin edited in the database since.
    await store.replace('funny', promptItems(5, 'e'));
    fs.writeFileSync(path.join(dir, 'content', 'funny.json'), JSON.stringify(promptItems(7, 'z')));
    const again = new ContentStore({ builtin: builtin(), db, dataDir: dir });
    const logs2: string[] = [];
    await again.init((l) => logs2.push(l));
    expect(logs2).toEqual([]);
    expect(again.get('funny').map((p) => p.id)).toEqual(['e0', 'e1', 'e2', 'e3', 'e4']);
    await db.close();
  });
});

describe('records API and admin history', () => {
  async function boot(extra: Partial<Parameters<typeof createApp>[0]> = {}) {
    const db = await freshDb();
    let t = 1_000_000;
    const app = createApp({
      ...builtin2(),
      staticDir: '/nonexistent',
      adminPassword: PASS,
      adminLog: () => {},
      db,
      now: () => t,
      historyBackoffMs: [0],
      warn: () => {},
      ...extra,
    });
    await app.ready;
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
    apps.push(app);
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    return { app, db, base, tick: (ms: number) => (t += ms) };
  }
  const builtin2 = () => ({ questions: fakeQuestions(12), prompts: fakePrompts(12), words: fakeWords(22) });

  const g = (name: string, score: number): GameSummary => ({
    game: 'quiz',
    roomCode: 'ROOM',
    startedAt: Date.now() - 1000,
    finishedAt: Date.now(),
    own: false,
    results: [{ id: '1', name, color: '#123456', connected: true, score, place: 1 }],
  });

  it('answers enabled:false without a database', async () => {
    const app = createApp({ ...builtin2(), staticDir: '/nonexistent' });
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
    apps.push(app);
    const res = await fetch(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/records`);
    expect(await res.json()).toEqual({ enabled: false });
  });

  it('serves the top list, caches it for 30 s and rebuilds afterwards', async () => {
    const { db, base, tick } = await boot();
    const rec = new HistoryRecorder(db, { backoffMs: [0], warn: () => {} });
    rec.record(g('Аня', 700));
    await rec.drain(2000);
    const first = await (await fetch(`${base}/api/records`)).json();
    expect(first).toMatchObject({ enabled: true, totalGames: 1 });
    expect(first.games.quiz.top).toHaveLength(1);
    expect(first.games.quiz.top[0]).toMatchObject({ name: 'Аня', color: '#123456', score: 700 });
    expect(Object.keys(first.games.quiz.top[0]).sort()).toEqual(['color', 'date', 'name', 'score']);
    rec.record(g('Боря', 900));
    await rec.drain(2000);
    tick(29_000);
    expect((await (await fetch(`${base}/api/records`)).json()).totalGames).toBe(1); // cached
    tick(2_000);
    const later = await (await fetch(`${base}/api/records`)).json();
    expect(later.totalGames).toBe(2);
    expect(later.games.quiz.top.map((t: { name: string }) => t.name)).toEqual(['Боря', 'Аня']);
  });

  it('serves the stale answer, or 503 when there is none, while the database is down', async () => {
    const { db, base, tick } = await boot();
    await db.close();
    expect((await fetch(`${base}/api/records`)).status).toBe(503);
    const { db: db2, base: base2, tick: tick2 } = await boot();
    expect((await fetch(`${base2}/api/records`)).status).toBe(200);
    await db2.close();
    tick2(60_000);
    expect((await (await fetch(`${base2}/api/records`)).json()).enabled).toBe(true);
    void tick;
  });

  it('rate-limits the records route', async () => {
    const { base } = await boot({ limits: { recordsPerMin: 3 } });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await fetch(`${base}/api/records`)).status);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
  });

  it('admin history needs a session, lists with pagination and deletes', async () => {
    const { db, base } = await boot();
    for (const [m, p] of [['GET', '/api/admin/history'], ['DELETE', '/api/admin/history/1']] as const) {
      expect((await fetch(base + p, { method: m })).status).toBe(401);
    }
    const rec = new HistoryRecorder(db, { backoffMs: [0], warn: () => {} });
    for (let i = 0; i < 3; i++) rec.record(g(`P${i}`, 100 * (i + 1)));
    await rec.drain(2000);
    const login = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASS }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const get = async (q: string) => (await fetch(`${base}/api/admin/history${q}`, { headers: { cookie } })).json();
    const page1 = await get('?limit=2');
    expect(page1.enabled).toBe(true);
    expect(page1.items.map((i: { results: { name: string }[] }) => i.results[0]!.name)).toEqual(['P2', 'P1']);
    expect(page1.hasMore).toBe(true);
    const page2 = await get(`?limit=2&before=${page1.items[1].id}`);
    expect(page2.items).toHaveLength(1);
    expect(page2.hasMore).toBe(false);
    expect((await fetch(`${base}/api/admin/history?before=abc`, { headers: { cookie } })).status).toBe(400);
    // Deleting a game clears the cached records.
    await fetch(`${base}/api/records`);
    const del = await fetch(`${base}/api/admin/history/${page1.items[0].id}`, { method: 'DELETE', headers: { cookie } });
    expect(del.status).toBe(200);
    expect((await fetch(`${base}/api/admin/history/${page1.items[0].id}`, { method: 'DELETE', headers: { cookie } })).status).toBe(404);
    expect((await (await fetch(`${base}/api/records`)).json()).totalGames).toBe(2);
  });

  it('answers storage_failed when saving content fails', async () => {
    const { db, base } = await boot();
    const login = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASS }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    await db.close();
    const res = await fetch(`${base}/api/admin/content/funny`, {
      method: 'PUT',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ items: promptItems(6, 'x') }),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'storage_failed' });
  });

  it('without a database the admin history is switched off', async () => {
    const app = createApp({ ...builtin2(), staticDir: '/nonexistent', adminPassword: PASS, adminLog: () => {} });
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
    apps.push(app);
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const login = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASS }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    expect(await (await fetch(`${base}/api/admin/history`, { headers: { cookie } })).json()).toEqual({ enabled: false, items: [], hasMore: false });
  });
});
