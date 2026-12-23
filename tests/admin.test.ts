import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type AppOptions, type RunningApp } from '../server/app';
import { BackgroundStore, sniffImage } from '../server/backgrounds';
import { ContentStore, validateItems } from '../server/contentStore';
import { fakePrompts, fakeQuestions, fakeWords, fakeLies, fakeCategories, fakeTop } from './helpers';

const PASS = 'correct horse battery';
const PROD_URL = 'https://game.example.com';

let apps: RunningApp[] = [];
let dirs: string[] = [];

function tmpDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'veselukha-test-'));
  dirs.push(d);
  return d;
}

async function boot(extra: AppOptions = {}, dataDir = tmpDir()) {
  const app = createApp({
    questions: fakeQuestions(12),
    prompts: fakePrompts(12),
    words: fakeWords(22),
    staticDir: '/nonexistent',
    dataDir,
    adminPassword: PASS,
    adminLog: () => {},
    ...extra,
  });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  apps.push(app);
  return { app, dataDir, port: (app.server.address() as AddressInfo).port };
}

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  json: any;
  text: string;
}

/** Raw HTTP request (no URL normalisation, any header allowed). */
function call(port: number, method: string, urlPath: string, opts: { headers?: Record<string, string>; body?: Buffer | string | object } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const isObj = opts.body !== undefined && typeof opts.body === 'object' && !Buffer.isBuffer(opts.body);
    const payload = opts.body === undefined ? undefined : isObj ? Buffer.from(JSON.stringify(opts.body)) : Buffer.from(opts.body as Buffer | string);
    const headers: Record<string, string> = { ...(isObj ? { 'content-type': 'application/json' } : {}), ...opts.headers };
    if (payload) headers['content-length'] = String(payload.length);
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        const text = body.toString('utf8');
        let json: unknown = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* not JSON */
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body, json, text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function login(port: number, headers: Record<string, string> = {}): Promise<{ cookie: string; res: Res }> {
  const res = await call(port, 'POST', '/api/admin/login', { body: { password: PASS }, headers });
  const raw = res.headers['set-cookie']?.[0] ?? '';
  return { cookie: raw.split(';')[0]!, res };
}

const quizItems = (n: number, prefix = 'Q') =>
  Array.from({ length: n }, (_, i) => ({ question: `${prefix} ${i}?`, options: [`${prefix}${i}a`, `${prefix}${i}b`, `${prefix}${i}c`, `${prefix}${i}d`], correctIndex: i % 4, category: 'Тест' }));

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake png body')]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('fake jpeg body')]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBPVP8 fake')]);

afterEach(async () => {
  for (const a of apps) await a.close();
  apps = [];
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe('admin switch and login', () => {
  it('is disabled without a password', async () => {
    const { port } = await boot({ adminPassword: undefined });
    for (const [m, p] of [['GET', '/api/admin/session'], ['POST', '/api/admin/login'], ['GET', '/api/admin/content/quiz']] as const) {
      const r = await call(port, m, p);
      expect(r.status).toBe(404);
      expect(r.json).toEqual({ error: 'admin_disabled' });
    }
  });

  it('refuses to start with a short password', () => {
    expect(() => createApp({ staticDir: '/nonexistent', adminPassword: 'short', questions: fakeQuestions(12), prompts: fakePrompts(12), words: fakeWords(22) })).toThrow(/at least 12/);
  });

  it('rejects a wrong password and accepts the right one', async () => {
    const { port } = await boot();
    expect((await call(port, 'POST', '/api/admin/login', { body: { password: 'wrong wrong wrong' } })).status).toBe(401);
    expect((await call(port, 'POST', '/api/admin/login', { body: { password: '' } })).status).toBe(400);
    expect((await call(port, 'POST', '/api/admin/login', { body: 'password=x', headers: { 'content-type': 'text/plain' } })).status).toBe(415);
    const { cookie, res } = await login(port);
    expect(res.status).toBe(200);
    expect(cookie).toMatch(/^veselukha_admin=[0-9a-f]{64}$/);
    expect((await call(port, 'GET', '/api/admin/session', { headers: { cookie } })).status).toBe(200);
  });

  it('sets HttpOnly, SameSite=Strict and a scoped path; Secure only in production', async () => {
    const dev = await boot();
    const devCookie = (await login(dev.port)).res.headers['set-cookie']![0]!;
    expect(devCookie).toContain('HttpOnly');
    expect(devCookie).toContain('SameSite=Strict');
    expect(devCookie).toContain('Path=/api/admin');
    expect(devCookie).toContain('Max-Age=43200');
    expect(devCookie).not.toContain('Secure');

    const prod = await boot({ production: true, publicUrl: PROD_URL });
    const prodCookie = (await login(prod.port, { origin: PROD_URL })).res.headers['set-cookie']![0]!;
    expect(prodCookie).toContain('; Secure');
    expect(prodCookie).toContain('HttpOnly');
  });

  it('blocks after 5 failed attempts per IP, even for the right password', async () => {
    const { port } = await boot();
    for (let i = 0; i < 5; i++) expect((await call(port, 'POST', '/api/admin/login', { body: { password: `wrong password ${i}` } })).status).toBe(401);
    expect((await call(port, 'POST', '/api/admin/login', { body: { password: 'wrong again 12345' } })).status).toBe(429);
    expect((await login(port)).res.status).toBe(429);
  });

  it('logout ends the session', async () => {
    const { port } = await boot();
    const { cookie } = await login(port);
    expect((await call(port, 'POST', '/api/admin/logout', { headers: { cookie } })).status).toBe(200);
    expect((await call(port, 'GET', '/api/admin/session', { headers: { cookie } })).status).toBe(401);
  });

  it('keeps at most 20 sessions and drops the oldest', async () => {
    const { port } = await boot();
    const first = (await login(port)).cookie;
    for (let i = 0; i < 20; i++) await login(port);
    expect((await call(port, 'GET', '/api/admin/session', { headers: { cookie: first } })).status).toBe(401);
  });

  it('answers 401 without a valid session and never serves the SPA for unknown API paths', async () => {
    const { port } = await boot();
    for (const [m, p] of [['GET', '/api/admin/session'], ['GET', '/api/admin/content/quiz'], ['PUT', '/api/admin/content/quiz'], ['GET', '/api/admin/backgrounds'], ['POST', '/api/admin/logout']] as const) {
      expect((await call(port, m, p)).status).toBe(401);
    }
    expect((await call(port, 'GET', '/api/admin/session', { headers: { cookie: 'veselukha_admin=' + 'a'.repeat(64) } })).status).toBe(401);
    expect((await call(port, 'GET', '/api/nothing')).status).toBe(404);
  });

  it('requires the site Origin on non-GET admin routes in production', async () => {
    const { port } = await boot({ production: true, publicUrl: PROD_URL });
    expect((await call(port, 'POST', '/api/admin/login', { body: { password: PASS } })).status).toBe(403);
    expect((await call(port, 'POST', '/api/admin/login', { body: { password: PASS }, headers: { origin: 'https://evil.example' } })).status).toBe(403);
    const { cookie, res } = await login(port, { origin: PROD_URL });
    expect(res.status).toBe(200);
    const body = { items: quizItems(10) };
    expect((await call(port, 'PUT', '/api/admin/content/quiz', { body, headers: { cookie } })).status).toBe(403);
    expect((await call(port, 'PUT', '/api/admin/content/quiz', { body, headers: { cookie, origin: 'https://evil.example' } })).status).toBe(403);
    expect((await call(port, 'PUT', '/api/admin/content/quiz', { body, headers: { cookie, origin: PROD_URL } })).status).toBe(200);
    // Reads need no Origin.
    expect((await call(port, 'GET', '/api/admin/content/quiz', { headers: { cookie } })).status).toBe(200);
  });
});

describe('admin content', () => {
  it('reads, replaces, persists across a restart and resets', async () => {
    const dir = tmpDir();
    const { port, app } = await boot({}, dir);
    const { cookie } = await login(port);
    const h = { cookie };

    const before = await call(port, 'GET', '/api/admin/content/quiz', { headers: h });
    expect(before.json.custom).toBe(false);
    expect(before.json.items).toHaveLength(12);

    const put = await call(port, 'PUT', '/api/admin/content/quiz', { headers: h, body: { items: quizItems(11, 'Свой') } });
    expect(put.json).toEqual({ ok: true, count: 11 });
    const after = await call(port, 'GET', '/api/admin/content/quiz', { headers: h });
    expect(after.json.custom).toBe(true);
    expect(after.json.items[0].id).toMatch(/^a-quiz-[0-9a-f]{8}$/);
    await app.close();
    apps = [];

    // A new process over the same directory sees the edit.
    const again = await boot({}, dir);
    const c2 = (await login(again.port)).cookie;
    const reloaded = await call(again.port, 'GET', '/api/admin/content/quiz', { headers: { cookie: c2 } });
    expect(reloaded.json.custom).toBe(true);
    expect(reloaded.json.items).toHaveLength(11);
    expect(reloaded.json.items[0].question).toBe('Свой 0?');

    const reset = await call(again.port, 'POST', '/api/admin/content/quiz/reset', { headers: { cookie: c2 } });
    expect(reset.status).toBe(200);
    const back = await call(again.port, 'GET', '/api/admin/content/quiz', { headers: { cookie: c2 } });
    expect(back.json.custom).toBe(false);
    expect(back.json.items).toHaveLength(12);
  });

  it('keeps existing ids and generates missing ones for funny and draw sets', async () => {
    const { port } = await boot();
    const h = { cookie: (await login(port)).cookie };
    const funny = Array.from({ length: 6 }, (_, i) => ({ ...(i === 0 ? { id: 'keep-me' } : {}), text: `Задание номер ${i}` }));
    expect((await call(port, 'PUT', '/api/admin/content/funny', { headers: h, body: { items: funny } })).status).toBe(200);
    const got = (await call(port, 'GET', '/api/admin/content/funny', { headers: h })).json.items;
    expect(got[0].id).toBe('keep-me');
    expect(got[1].id).toMatch(/^a-funny-/);
    const draw = fakeWords(22).map((w, i) => ({ word: w.word, ...(i === 0 ? { aliases: ['кошка'] } : {}) }));
    expect((await call(port, 'PUT', '/api/admin/content/draw', { headers: h, body: { items: draw } })).status).toBe(200);
    const who = Array.from({ length: 10 }, (_, i) => ({ text: `Кто номер ${i}?` }));
    expect((await call(port, 'PUT', '/api/admin/content/who', { headers: h, body: { items: who.slice(1) } })).status).toBe(400);
    expect((await call(port, 'PUT', '/api/admin/content/who', { headers: h, body: { items: who } })).status).toBe(200);
    expect((await call(port, 'GET', '/api/admin/content/who', { headers: h })).json.items[0].id).toMatch(/^a-who-/);
    expect((await call(port, 'GET', '/api/admin/content/who.az', { headers: h })).json.custom).toBe(false);
    const lies = Array.from({ length: 5 }, (_, i) => ({ text: `Факт ${i}: ___`, answer: `да${i}`, decoys: ['а', 'б', 'в'] }));
    expect((await call(port, 'PUT', '/api/admin/content/lie', { headers: h, body: { items: [{ ...lies[0], text: 'без пропуска' }, ...lies.slice(1)] } })).status).toBe(400);
    expect((await call(port, 'PUT', '/api/admin/content/lie', { headers: h, body: { items: [{ ...lies[0], decoys: ['а', 'а', 'в'] }, ...lies.slice(1)] } })).status).toBe(400);
    expect((await call(port, 'PUT', '/api/admin/content/lie', { headers: h, body: { items: lies } })).status).toBe(200);
    expect((await call(port, 'GET', '/api/admin/content/lie', { headers: h })).json.items[0]).toMatchObject({ ...lies[0], id: expect.stringMatching(/^a-lie-/) });
    const spies = Array.from({ length: 5 }, (_, i) => ({ category: `Тема ${i}`, words: ['а', 'б', 'в', 'г', 'д', 'е'] }));
    expect((await call(port, 'PUT', '/api/admin/content/spy', { headers: h, body: { items: [{ ...spies[0], words: ['а'] }, ...spies.slice(1)] } })).status).toBe(400);
    expect((await call(port, 'PUT', '/api/admin/content/spy.az', { headers: h, body: { items: spies } })).status).toBe(200);
    expect((await call(port, 'GET', '/api/admin/content/spy', { headers: h })).json.custom).toBe(false);
    const phrases = Array.from({ length: 30 }, (_, i) => ({ text: `Фраза номер ${i}` }));
    const putChain = (items: object[]) => call(port, 'PUT', '/api/admin/content/chain', { headers: h, body: { items } });
    expect((await putChain(phrases.slice(1))).status).toBe(400);
    expect((await putChain([{ text: 'я'.repeat(61) }, ...phrases.slice(1)])).status).toBe(400);
    expect((await putChain(phrases)).status).toBe(200);
    expect((await call(port, 'GET', '/api/admin/content/nonsense', { headers: h })).status).toBe(404);
  });

  it('answers invalid content with the index and a Russian message of each bad item', async () => {
    const { port } = await boot();
    const h = { cookie: (await login(port)).cookie };
    const items = quizItems(12);
    (items[3] as any).options = ['a', 'A', 'b', 'c'];
    (items[7] as any).question = '   ';
    (items[9] as any).correctIndex = 5;
    const r = await call(port, 'PUT', '/api/admin/content/quiz', { headers: h, body: { items } });
    expect(r.status).toBe(400);
    expect(r.json.error).toBe('invalid');
    const byIndex = new Map<number, { field: string; message: string }>(r.json.issues.map((i: any) => [i.index, i]));
    expect(byIndex.get(3)?.field).toBe('options');
    expect(byIndex.get(7)?.field).toBe('question');
    expect(byIndex.get(9)?.field).toBe('correctIndex');
    expect(byIndex.get(3)!.message).toMatch(/[а-я]/i);
    // Nothing was stored.
    expect((await call(port, 'GET', '/api/admin/content/quiz', { headers: h })).json.custom).toBe(false);
  });

  it('enforces minimums, duplicates, the 2000 limit and the body size', async () => {
    const { port } = await boot();
    const h = { cookie: (await login(port)).cookie };
    const few = await call(port, 'PUT', '/api/admin/content/quiz', { headers: h, body: { items: quizItems(9) } });
    expect(few.status).toBe(400);
    expect(few.json.issues[0].index).toBe(-1);
    expect((await call(port, 'PUT', '/api/admin/content/funny', { headers: h, body: { items: fakePrompts(4) } })).status).toBe(400);
    expect((await call(port, 'PUT', '/api/admin/content/draw', { headers: h, body: { items: fakeWords(19).map((w) => ({ word: w.word })) } })).status).toBe(400);
    const dup = Array.from({ length: 6 }, (_, i) => ({ text: i === 4 ? 'Одно и то же' : i === 5 ? ' одно и то же ' : `Уникальное ${i}` }));
    const d = await call(port, 'PUT', '/api/admin/content/funny', { headers: h, body: { items: dup } });
    expect(d.json.issues.map((i: any) => i.index)).toContain(5);
    const many = Array.from({ length: 2001 }, (_, i) => ({ text: `Задание ${i}` }));
    expect((await call(port, 'PUT', '/api/admin/content/funny', { headers: h, body: { items: many } })).status).toBe(400);
    const huge = await call(port, 'PUT', '/api/admin/content/funny', { headers: h, body: { items: [{ text: 'x'.repeat(3 * 1024 * 1024) }] } });
    expect(huge.status).toBe(413);
    expect((await call(port, 'PUT', '/api/admin/content/funny', { headers: { ...h, 'content-type': 'text/plain' }, body: '{}' })).status).toBe(415);
    expect((await call(port, 'PUT', '/api/admin/content/funny', { headers: { ...h, 'content-type': 'application/json' }, body: '{not json' })).status).toBe(400);
  });

  it('a started game uses the edited set', async () => {
    const { port, app } = await boot({ quiz: { questionsPerGame: 3 } });
    const h = { cookie: (await login(port)).cookie };
    expect((await call(port, 'PUT', '/api/admin/content/quiz', { headers: h, body: { items: quizItems(10, 'Админский') } })).status).toBe(200);
    const room = app.manager.create();
    room.attachHost('h');
    for (const [i, n] of ['A', 'B'].entries()) {
      const j = room.join(n);
      if (j.ok) room.attachPlayer(j.player, `p${i}`);
    }
    expect(room.startGame({ role: 'host' }, 'quiz')).toEqual({ ok: true });
    const g = room.hostState().game;
    expect(g?.game === 'quiz' && g.question?.text).toMatch(/^Админский \d+\?$/);
  });

  it('checks the questions of the popular answers, field by field', () => {
    const items = fakeTop(9).map(({ question, answers }) => ({ question, answers }));
    expect(validateItems('top', items)).toMatchObject({ ok: true });
    const wrong = (patch: object) => {
      const r = validateItems('top', [{ ...items[0]!, ...patch }, ...items.slice(1)]);
      return r.ok ? [] : r.issues.map((i) => `${i.index}:${i.field}:${i.message}`);
    };
    const answers = (patch: (a: { text: string; points: unknown }[]) => unknown) => wrong({ answers: patch(structuredClone(items[0]!.answers)) });
    expect(wrong({ question: '' })).toEqual(['0:question:Вопрос: заполните поле.']);
    expect(wrong({ question: items[1]!.question })).toEqual(['1:question:Такой вопрос уже есть в списке.']);
    expect(answers((a) => a.slice(1))).toEqual(['0:answers:Нужно ровно 6 ответов.']);
    expect(answers((a) => ((a[1]!.text = ''), a))).toEqual(['0:answers:Ответ 2: заполните поле.']);
    expect(answers((a) => ((a[1]!.text = a[0]!.text), a))[0]).toMatch(/повторяется/);
    expect(answers((a) => ((a[2]!.points = null), a))).toEqual(['0:answers:Очки ответа 3: нужно целое число от 1 до 99.']);
    expect(answers((a) => ((a[1]!.points = 34), a))[0]).toMatch(/должны убывать/);
    expect(answers((a) => ((a[0]!.points = 90), a))[0]).toMatch(/Сумма очков/);
    expect(validateItems('top', items.slice(1))).toMatchObject({ ok: false, issues: [{ index: -1 }] });
  });

  it('ContentStore falls back to the built-in list when the override is invalid', () => {
    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, 'content'));
    fs.writeFileSync(path.join(dir, 'content', 'quiz.json'), '[{"id":"x"}]');
    const warnings: string[] = [];
    const store = new ContentStore({ builtin: { quiz: fakeQuestions(12), funny: fakePrompts(12), draw: fakeWords(22), who: fakePrompts(12), lie: fakeLies(12), spy: fakeCategories(12), chain: fakePrompts(40), top: fakeTop(12) }, dataDir: dir, warn: (m) => warnings.push(m) });
    expect(store.isCustom('quiz')).toBe(false);
    expect(store.get('quiz')).toHaveLength(12);
    expect(warnings).toHaveLength(1);
  });

  it('ContentStore loads a valid override, writes atomically and keeps the previous file', async () => {
    const dir = tmpDir();
    const builtin = { quiz: fakeQuestions(12), funny: fakePrompts(12), draw: fakeWords(22), who: fakePrompts(12), lie: fakeLies(12), spy: fakeCategories(12), chain: fakePrompts(40), top: fakeTop(12) };
    const first = new ContentStore({ builtin, dataDir: dir });
    expect(await first.replace('funny', fakePrompts(5).map((p, i) => ({ ...p, id: `n${i}`, text: `Новое ${i}` })))).toEqual({ ok: true, count: 5 });
    expect((await first.replace('funny', fakePrompts(6).map((p, i) => ({ ...p, id: `m${i}`, text: `Другое ${i}` })))).ok).toBe(true);
    const files = fs.readdirSync(path.join(dir, 'content'));
    expect(files.sort()).toEqual(['funny.json', 'funny.prev.json']);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'content', 'funny.prev.json'), 'utf8'))).toHaveLength(5);
    const second = new ContentStore({ builtin, dataDir: dir });
    expect(second.isCustom('funny')).toBe(true);
    expect(second.get('funny')).toHaveLength(6);
    await second.reset('funny');
    expect(fs.existsSync(path.join(dir, 'content', 'funny.json'))).toBe(false);
    expect(second.get('funny')).toHaveLength(12);
  });

  it('a store without a data directory never touches the disk', async () => {
    const store = new ContentStore({ builtin: { quiz: fakeQuestions(12), funny: fakePrompts(12), draw: fakeWords(22), who: fakePrompts(12), lie: fakeLies(12), spy: fakeCategories(12), chain: fakePrompts(40), top: fakeTop(12) } });
    expect((await store.replace('funny', fakePrompts(5))).ok).toBe(true);
    expect(store.get('funny')).toHaveLength(5);
  });
});

describe('admin backgrounds', () => {
  const upload = (port: number, cookie: string, data: Buffer, type = 'image/png', name = 'Закат') =>
    call(port, 'POST', `/api/admin/backgrounds?name=${encodeURIComponent(name)}`, { headers: { cookie, 'content-type': type }, body: data });

  it('sniffs types by magic bytes', () => {
    expect(sniffImage(PNG)).toBe('png');
    expect(sniffImage(JPG)).toBe('jpg');
    expect(sniffImage(WEBP)).toBe('webp');
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(sniffImage(Buffer.from('RIFF....WAVEfmt '))).toBeNull();
  });

  it('accepts png, jpeg and webp, serves them under the generated name and deletes them', async () => {
    const { port, dataDir } = await boot();
    const { cookie } = await login(port);
    const names: string[] = [];
    for (const [data, type, ext] of [[PNG, 'image/png', 'png'], [JPG, 'image/jpeg', 'jpg'], [WEBP, 'image/webp', 'webp']] as const) {
      const r = await upload(port, cookie, data, type);
      expect(r.status).toBe(200);
      expect(r.json.item.url).toMatch(new RegExp(`^/media/backgrounds/[0-9a-f]{32}\\.${ext}$`));
      names.push(r.json.item.url);
    }
    const list = await call(port, 'GET', '/api/admin/backgrounds', { headers: { cookie } });
    expect(list.json.items).toHaveLength(3);
    expect(list.json.items[0].name).toBe('Закат');
    expect(fs.existsSync(path.join(dataDir, 'backgrounds', 'index.json'))).toBe(true);

    const img = await call(port, 'GET', names[0]!);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['x-content-type-options']).toBe('nosniff');
    expect(img.headers['cache-control']).toMatch(/immutable/);
    expect(img.body.equals(PNG)).toBe(true);
    // Public: no session needed for the image itself.

    const id = list.json.items[0].id;
    expect((await call(port, 'DELETE', `/api/admin/backgrounds/${id}`, { headers: { cookie } })).status).toBe(200);
    expect((await call(port, 'GET', names[0]!)).status).toBe(404);
    expect((await call(port, 'DELETE', `/api/admin/backgrounds/${id}`, { headers: { cookie } })).status).toBe(404);
    expect(fs.readdirSync(path.join(dataDir, 'backgrounds')).filter((f) => f.endsWith('.png'))).toHaveLength(0);
  });

  it('rejects a renamed text file, a wrong header and an oversized upload', async () => {
    const { port } = await boot();
    const { cookie } = await login(port);
    const fake = await upload(port, cookie, Buffer.from('<script>alert(1)</script>'), 'image/png');
    expect(fake.status).toBe(400);
    expect(fake.json.error).toBe('bad_image');
    expect((await upload(port, cookie, Buffer.from('<svg></svg>'), 'image/svg+xml')).status).toBe(415);
    expect((await upload(port, cookie, PNG, 'text/html')).status).toBe(415);
    const big = Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)]);
    expect((await upload(port, cookie, big)).status).toBe(413);
    expect((await upload(port, cookie, Buffer.alloc(0))).status).toBe(400);
    expect((await call(port, 'GET', '/api/admin/backgrounds', { headers: { cookie } })).json.items).toHaveLength(0);
  });

  it('allows at most 30 images', async () => {
    const { port } = await boot();
    const { cookie } = await login(port);
    for (let i = 0; i < 30; i++) expect((await upload(port, cookie, PNG)).status).toBe(200);
    expect((await upload(port, cookie, PNG)).status).toBe(409);
  });

  it('requires a session to upload and delete', async () => {
    const { port } = await boot();
    expect((await call(port, 'POST', '/api/admin/backgrounds', { headers: { 'content-type': 'image/png' }, body: PNG })).status).toBe(401);
    expect((await call(port, 'DELETE', '/api/admin/backgrounds/abcdef012345')).status).toBe(401);
  });

  it('/media only serves generated names: traversal attempts get 404', async () => {
    const { port, dataDir } = await boot();
    const { cookie } = await login(port);
    const url = (await upload(port, cookie, PNG)).json.item.url as string;
    const name = url.split('/').pop()!;
    fs.writeFileSync(path.join(dataDir, 'secret.txt'), 'top secret');
    const attempts = [
      '/media/backgrounds/../secret.txt',
      '/media/backgrounds/..%2fsecret.txt',
      '/media/backgrounds/%2e%2e%2fsecret.txt',
      '/media/backgrounds/..%5csecret.txt',
      '/media/backgrounds/index.json',
      '/media/backgrounds/' + name.toUpperCase(),
      '/media/backgrounds/' + name.replace('.png', '.svg'),
      '/media/backgrounds/' + 'a'.repeat(32) + '.png',
      '/media/backgrounds/' + name + '%00.png',
      '/media/../package.json',
      '/media/backgrounds',
      '/media/',
    ];
    for (const p of attempts) {
      const r = await call(port, 'GET', p);
      expect(r.status, p).toBe(404);
      expect(r.text, p).not.toContain('top secret');
      expect(r.text, p).not.toContain('<html');
    }
    expect((await call(port, 'GET', url)).status).toBe(200);
  });

  it('BackgroundStore drops entries whose file is gone and ignores names that are not generated ones', () => {
    const dir = tmpDir();
    const store = new BackgroundStore(dir);
    const added = store.add('Тест', PNG);
    expect(added.ok).toBe(true);
    fs.rmSync(path.join(dir, 'backgrounds', added.ok ? added.record.file : ''));
    fs.writeFileSync(
      path.join(dir, 'backgrounds', 'index.json'),
      JSON.stringify([...store.all(), { id: 'abcdef012345', name: 'x', file: '../../etc/passwd', createdAt: 1 }]),
    );
    expect(new BackgroundStore(dir).all()).toHaveLength(0);
  });

  it('a room that shows a deleted image goes back to the default theme', async () => {
    const { port, app } = await boot();
    const { cookie } = await login(port);
    const item = (await upload(port, cookie, PNG)).json.item;
    const room = app.manager.create();
    room.attachHost('h');
    expect(room.setBackground({ role: 'host' }, `img:${item.id}`)).toEqual({ ok: true });
    expect(room.hostState().background).toBe(`img:${item.id}`);
    expect(room.hostState().backgrounds.find((b) => b.id === `img:${item.id}`)?.url).toBe(item.url);
    await call(port, 'DELETE', `/api/admin/backgrounds/${item.id}`, { headers: { cookie } });
    expect(room.hostState().background).toBe('theme:default');
    expect(room.setBackground({ role: 'host' }, `img:${item.id}`)).toEqual({ ok: false, error: 'unknown_background' });
  });

  it('answers 503 for uploads when there is no data directory', async () => {
    const { port } = await boot({ dataDir: undefined });
    const { cookie } = await login(port);
    expect((await call(port, 'GET', '/api/admin/backgrounds', { headers: { cookie } })).status).toBe(503);
    expect((await call(port, 'GET', '/media/backgrounds/' + 'a'.repeat(32) + '.png')).status).toBe(404);
  });
});
