import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type RunningApp } from '../server/app';
import { CUSTOM_MAX_LINES, combineContent, parseCustom } from '../server/customContent';
import { DEFAULT_ROOM_TIMING, Room } from '../server/room';
import type { Ack, DrawPlayerView, HostState, PlayerState, RoomState } from '../shared/protocol';
import { DRAW_OPTS, FUNNY_OPTS, FakeClock, QUIZ_OPTS, WHO_OPTS, fakePrompts, fakeQuestions, fakeWords, seeded, LIE_OPTS, SPY_OPTS, fakeLies, fakeCategories, CHAIN_OPTS, TOP_OPTS, fakeTop } from './helpers';

const quizLine = (i: number) => `Свой вопрос ${i}? | верно${i} | не${i}a | не${i}b | не${i}c`;
const quizText = (n: number) => Array.from({ length: n }, (_, i) => quizLine(i)).join('\n');
const wordsText = (n: number) => fakeWords(n).map((w) => w.word).join('\n');

describe('parseCustom', () => {
  it('parses quiz lines with the correct answer first, skipping blanks and comments', () => {
    const r = parseCustom('quiz', `# comment\n\n${quizLine(1)}\r\n  ${quizLine(2)}  \n`);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.items).toHaveLength(2);
    expect(r.items[0]).toMatchObject({ id: 'r-quiz-3', category: 'Своё', correctIndex: 0, options: ['верно1', 'не1a', 'не1b', 'не1c'] });
    expect(r.items[0]!.fact).toBeUndefined();
    expect(r.items[1]!.id).toBe('r-quiz-4');
  });

  it('reports bad quiz lines with 1-based line numbers and stores nothing', () => {
    const r = parseCustom('quiz', [quizLine(1), 'Только вопрос', 'В? | а | б | в', 'В? | а | А | в | г', quizLine(1), 'Пусто? | а | | в | г'].join('\n'));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.map((i) => i.line)).toEqual([2, 3, 4, 5, 6]);
    expect(r.issues[2]!.message).toMatch(/повторяться/);
    expect(r.issues[3]!.message).toMatch(/уже есть/);
  });

  it('parses who prompts like funny ones, with their own ids', () => {
    const ok = parseCustom('who', 'Кто первый?\nКто последний?');
    expect(ok.ok && ok.items.map((p) => p.id)).toEqual(['r-who-1', 'r-who-2']);
    expect(parseCustom('who', 'Одно\nодно').ok).toBe(false);
  });

  it('parses chain phrases of up to 60 characters', () => {
    const ok = parseCustom('chain', 'Кот спит\nПёс поёт');
    expect(ok.ok && ok.items.map((p) => p.id)).toEqual(['r-chain-1', 'r-chain-2']);
    const bad = parseCustom('chain', ['Кот спит', 'я'.repeat(61), 'кот спит'].join('\n'));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues.map((i) => i.line)).toEqual([2, 3]);
  });

  it('parses lies: one gap, the truth and three different lies', () => {
    const ok = parseCustom('lie', 'Кот ___. | мурлычет | лает | квакает | поёт');
    expect(ok.ok && ok.items[0]).toEqual({ id: 'r-lie-1', text: 'Кот ___.', answer: 'мурлычет', decoys: ['лает', 'квакает', 'поёт'] });
    const bad = parseCustom('lie', ['Без пропуска | а | б | в | г', 'Мало ___ | а | б', 'Повтор ___ | а | А. | в | г', `Длинно ___ | ${'я'.repeat(61)} | б | в | г`, 'Пусто ___ | ... | б | в | г'].join('\n'));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues.map((i) => i.line)).toEqual([1, 2, 3, 4, 5]);
  });

  it('parses questions with six answers, the most popular first', () => {
    const line = 'Что берут на пляж? | Полотенце | Крем | Воду | Очки | Мяч | Книгу';
    const ok = parseCustom('top', line);
    expect(ok.ok && ok.items[0]).toMatchObject({ id: 'r-top-1', question: 'Что берут на пляж?', answers: [{ text: 'Полотенце', points: 34 }, { points: 24 }, { points: 16 }, { points: 11 }, { points: 7 }, { text: 'Книгу', points: 4 }] });
    const bad = parseCustom('top', ['Мало? | а | б', `Длинный ответ? | ${'я'.repeat(31)} | б | в | г | д | е`, `${'я'.repeat(121)} | а | б | в | г | д | е`, 'Повтор? | а | А | в | г | д | е', 'Пусто? | а | | в | г | д | е', line, line].join('\n'));
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.issues.map((i) => i.line)).toEqual([1, 2, 3, 4, 5, 7]);
    const az = parseCustom('top', 'Sual? | a', 'az');
    expect(JSON.stringify(az)).toContain('Format belə olmalıdır');
  });

  it('parses spy categories: 6 to 16 different words', () => {
    const ok = parseCustom('spy', 'Кухня: чайник, тёрка, половник, скалка, сковорода, раковина');
    expect(ok.ok && ok.items[0]).toMatchObject({ id: 'r-spy-1', category: 'Кухня', words: expect.arrayContaining(['чайник', 'раковина']) });
    const six = 'а, б, в, г, д, е';
    const bad = parseCustom('spy', ['без двоеточия, а, б', 'Мало: а, б, в', 'Повтор: а, а, б, в, г, д', `Много: ${Array.from({ length: 17 }, (_, i) => `с${i}`)}`, `Два: ${six}`, `два: ${six}`].join('\n'));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues.map((i) => i.line)).toEqual([1, 2, 3, 4, 6]);
  });

  it('parses funny prompts and rejects duplicates', () => {
    const ok = parseCustom('funny', 'Первое задание\nВторое задание');
    expect(ok).toMatchObject({ ok: true });
    const bad = parseCustom('funny', 'Одно\nодно');
    expect(bad).toMatchObject({ ok: false, issues: [{ line: 2 }] });
  });

  it('parses draw words with synonyms and validates the characters', () => {
    const r = parseCustom('draw', 'кот, кошка, котик\nморская звезда\nкрасно-белый\nёж');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items[0]).toEqual({ id: 'r-draw-1', word: 'кот', aliases: ['кошка', 'котик'] });
    const bad = parseCustom('draw', ['слово1', 'ок', '-дефис', 'a'.repeat(31), 'кот, ', 'дом, дом2', 'Кот', 'кот'].join('\n'));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues.map((i) => i.line)).toEqual([1, 3, 4, 5, 6, 8]);
  });

  it('limits lines and line length', () => {
    const many = parseCustom('funny', Array.from({ length: CUSTOM_MAX_LINES + 1 }, (_, i) => `Задание ${i}`).join('\n'));
    expect(many).toMatchObject({ ok: false, issues: [{ line: CUSTOM_MAX_LINES + 1 }] });
    const long = parseCustom('funny', `${'я'.repeat(301)}\nнормальная строка`);
    expect(long).toMatchObject({ ok: false, issues: [{ line: 1 }] });
    expect(parseCustom('funny', `${'я'.repeat(300)}`).ok).toBe(true);
    expect(parseCustom('funny', 'плохой\u0007символ')).toMatchObject({ ok: false });
  });
});

describe('combineContent', () => {
  it('only uses the room items; mix appends them, drops repeats and renames colliding ids', () => {
    const permanent = fakeQuestions(3);
    const own = [
      { ...permanent[0]!, id: 'r-quiz-1', question: 'Новый?' },
      { ...permanent[1]!, id: permanent[1]!.id, question: permanent[1]!.question.toUpperCase() },
      { ...permanent[2]!, id: 'r-quiz-3', question: 'Ещё новый?' },
    ];
    expect(combineContent('quiz', permanent, own, 'only')).toEqual(own);
    const mixed = combineContent('quiz', permanent, own, 'mix');
    expect(mixed).toHaveLength(5);
    expect(new Set(mixed.map((q) => q.id)).size).toBe(mixed.length);
    expect(mixed.map((q) => q.question)).toEqual([...permanent.map((q) => q.question), 'Новый?', 'Ещё новый?']);
  });
});

function setup(opts: { perGame?: number } = {}) {
  const clock = new FakeClock();
  const emitted = new Map<string, RoomState>();
  const perGame = opts.perGame ?? 3;
  const room = new Room('ABCD', 'host-token', {
    emit: (id, s) => emitted.set(id, s),
    disconnectSocket: () => {},
    now: clock.now,
    random: seeded(5),
    schedule: clock.schedule,
    timing: DEFAULT_ROOM_TIMING,
    gameOptions: () => ({ quiz: QUIZ_OPTS(fakeQuestions(12), perGame), funny: FUNNY_OPTS(fakePrompts(12), perGame), draw: DRAW_OPTS(fakeWords(22)), who: WHO_OPTS(fakePrompts(12)), lie: LIE_OPTS(fakeLies(12)), spy: SPY_OPTS(fakeCategories(12)), chain: CHAIN_OPTS(fakePrompts(40)), top: TOP_OPTS(fakeTop(12)) }),
    baseUrl: () => 'http://x',
    onExpire: () => {},
  });
  let n = 0;
  const addPlayer = (name: string) => {
    const r = room.join(name);
    if (!r.ok) throw new Error(r.error);
    room.attachPlayer(r.player, `s${++n}`);
    return r.player;
  };
  room.attachHost('h');
  return { room, clock, emitted, addPlayer, host: { role: 'host' } as const };
}

describe('room content', () => {
  it('"only" mode: the game uses only the room questions', () => {
    const { room, addPlayer, host } = setup({ perGame: 20 });
    addPlayer('A');
    addPlayer('B');
    expect(room.setCustom(host, { game: 'quiz', mode: 'only', text: quizText(4) })).toEqual({ ok: true, count: 4 });
    expect(room.startGame(host, 'quiz')).toEqual({ ok: true });
    const g = room.hostState().game;
    expect(g?.game === 'quiz' && g.total).toBe(4);
    expect(g?.game === 'quiz' && g.question?.category).toBe('Своё');
  });

  it('"mix" mode: the game draws from permanent and room questions', () => {
    const { room, addPlayer, host } = setup({ perGame: 50 });
    addPlayer('A');
    addPlayer('B');
    expect(room.setCustom(host, { game: 'quiz', mode: 'mix', text: quizText(2) })).toEqual({ ok: true, count: 2 });
    room.startGame(host, 'quiz');
    const g = room.hostState().game;
    expect(g?.game === 'quiz' && g.total).toBe(12 + 2);
  });

  it('who prompts follow the same modes, with a minimum of 5', () => {
    const { room, host, addPlayer } = setup();
    for (const n of ['A', 'B', 'C']) addPlayer(n);
    const text = [1, 2, 3, 4, 5].map((n) => `Кто свой ${n}?`).join('\n');
    expect(room.setCustom(host, { game: 'who', mode: 'only', text: 'Кто один?' })).toMatchObject({ ok: false, error: 'custom_too_few' });
    expect(room.setCustom(host, { game: 'who', mode: 'only', text })).toEqual({ ok: true, count: 5 });
    expect(room.hostState().custom.who?.count).toBe(5);
    expect(room.startGame(host, 'who')).toEqual({ ok: true });
    const g = room.hostState().game;
    expect(g?.game === 'who' && g.total).toBe(5);
    expect(g?.game === 'who' && g.prompt).toMatch(/^Кто свой/);
  });

  it('lie and spy need 3 own items to play alone, and work without synonyms', () => {
    const { room, host, addPlayer, clock } = setup();
    for (const n of ['A', 'B', 'C', 'D']) addPlayer(n);
    const lies = [1, 2, 3].map((n) => `Свой ${n} ___ | да${n} | нет | может | вряд ли`).join('\n');
    const spies = [1, 2, 3].map((n) => `Своё ${n}: а${n}, б, в, г, д, е`).join('\n');
    expect(room.setCustom(host, { game: 'lie', mode: 'only', text: 'Один ___ | а | б | в | г' })).toMatchObject({ error: 'custom_too_few' });
    expect(room.setCustom(host, { game: 'lie', mode: 'only', text: lies })).toEqual({ ok: true, count: 3 });
    expect(room.setCustom(host, { game: 'spy', mode: 'only', text: spies })).toEqual({ ok: true, count: 3 });

    expect(room.startGame(host, 'lie')).toEqual({ ok: true });
    let g = room.hostState().game;
    expect(g?.game === 'lie' && [g.total, g.prompt?.startsWith('Свой')]).toEqual([3, true]);
    clock.advance(60_000);
    g = room.hostState().game;
    expect(g?.game === 'lie' && g.options).toHaveLength(4);
    clock.advance(10 * 60_000);
    for (let i = 0; i < 20; i++) clock.advance(60_000);
    expect(room.toLobby(host)).toEqual({ ok: true });

    expect(room.startGame(host, 'spy')).toEqual({ ok: true });
    g = room.hostState().game;
    expect(g?.game === 'spy' && [g.total, g.category?.startsWith('Своё')]).toEqual([3, true]);
  });

  it('funny prompts and draw words follow the same modes', () => {
    const a = setup({ perGame: 50 });
    for (const n of ['A', 'B', 'C']) a.addPlayer(n);
    expect(a.room.setCustom(a.host, { game: 'funny', mode: 'only', text: 'Своё одно\nСвоё два\nСвоё три' }).ok).toBe(true);
    a.room.startGame(a.host, 'funny');
    const f = a.room.hostState().game;
    expect(f?.game === 'funny' && f.total).toBe(3);
    expect(f?.game === 'funny' && f.prompt).toMatch(/^Своё /);

    const b = setup();
    const players = ['A', 'B', 'C'].map((n) => b.addPlayer(n));
    const words = Array.from({ length: 20 }, (_, i) => `слово${'абвгдежзиклмнопрстуф'[i]}`);
    expect(b.room.setCustom(b.host, { game: 'draw', mode: 'only', text: words.join('\n') })).toEqual({ ok: true, count: 20 });
    b.room.startGame(b.host, 'draw');
    for (const p of players) {
      const view = b.room.playerState(p).game as DrawPlayerView;
      expect(words).toContain(view.myWord);
    }
  });

  it('enforces the minimum for "only" mode but not for "mix"', () => {
    const { room, host } = setup();
    const few = room.setCustom(host, { game: 'quiz', mode: 'only', text: quizText(2) });
    expect(few).toMatchObject({ ok: false, error: 'custom_too_few' });
    expect(room.setCustom(host, { game: 'funny', mode: 'only', text: 'a\nb' })).toMatchObject({ ok: false, error: 'custom_too_few' });
    expect(room.setCustom(host, { game: 'draw', mode: 'only', text: wordsText(19) })).toMatchObject({ ok: false, error: 'custom_too_few' });
    expect(room.setCustom(host, { game: 'draw', mode: 'mix', text: 'дракон' })).toEqual({ ok: true, count: 1 });
    expect(room.hostState().custom.quiz).toBeNull();
  });

  it('invalid text stores nothing and keeps the previous content', () => {
    const { room, host } = setup();
    room.setCustom(host, { game: 'quiz', mode: 'mix', text: quizText(1) });
    const bad = room.setCustom(host, { game: 'quiz', mode: 'mix', text: `${quizLine(1)}\nплохая строка` });
    expect(bad).toMatchObject({ ok: false, error: 'invalid_custom', issues: [{ line: 2 }] });
    expect(room.hostState().custom.quiz).toMatchObject({ mode: 'mix', count: 1 });
  });

  it('empty text clears the content; the host view shows the text back', () => {
    const { room, host } = setup();
    const text = quizText(2);
    room.setCustom(host, { game: 'quiz', mode: 'mix', text });
    expect(room.hostState().custom.quiz).toEqual({ mode: 'mix', count: 2, text });
    expect(room.setCustom(host, { game: 'quiz', mode: 'mix', text: '  \n ' })).toEqual({ ok: true, count: 0 });
    expect(room.hostState().custom.quiz).toBeNull();
  });

  it('only the host may set it, and not while a game is running', () => {
    const { room, addPlayer, host } = setup();
    const a = addPlayer('A');
    addPlayer('B');
    expect(room.setCustom({ role: 'player', playerId: a.id }, { game: 'quiz', mode: 'mix', text: quizText(1) })).toEqual({ ok: false, error: 'not_allowed' });
    room.startGame(host, 'quiz');
    expect(room.setCustom(host, { game: 'quiz', mode: 'mix', text: quizText(1) })).toEqual({ ok: false, error: 'game_started' });
  });

  it('the text never reaches player views', () => {
    const { room, addPlayer, host, emitted } = setup();
    const a = addPlayer('A');
    addPlayer('B');
    const secret = 'СекретнаяМетка';
    room.setCustom(host, { game: 'funny', mode: 'mix', text: `${secret} задание` });
    room.broadcast();
    expect(JSON.stringify(emitted.get('h'))).toContain(secret);
    for (const [id, state] of emitted) if (id !== 'h') expect(JSON.stringify(state)).not.toContain(secret);
    expect(JSON.stringify(room.playerState(a))).not.toContain(secret);
    expect(JSON.stringify(room.playerState(a))).not.toContain('"custom"');
  });
});

describe('room background', () => {
  it('accepts built-in themes, rejects unknown ids, lets the VIP but not other players change it', () => {
    const { room, addPlayer, host } = setup();
    const vip = addPlayer('A');
    const other = addPlayer('B');
    expect(room.hostState().background).toBe('theme:default');
    expect(room.hostState().backgrounds.map((b) => b.id)).toEqual(['theme:default', 'theme:night', 'theme:mint', 'theme:sunset']);
    expect(room.hostState().backgrounds.every((b) => b.url === null)).toBe(true);
    expect(room.setBackground(host, 'theme:night')).toEqual({ ok: true });
    expect(room.hostState().background).toBe('theme:night');
    expect(room.setBackground(host, 'theme:nope')).toEqual({ ok: false, error: 'unknown_background' });
    expect(room.setBackground(host, 'img:abcdef012345')).toEqual({ ok: false, error: 'unknown_background' });
    expect(room.setBackground({ role: 'player', playerId: vip.id }, 'theme:mint')).toEqual({ ok: true });
    expect(room.setBackground({ role: 'player', playerId: other.id }, 'theme:sunset')).toEqual({ ok: false, error: 'not_allowed' });
    // Changeable during a game too.
    room.startGame(host, 'quiz');
    expect(room.setBackground(host, 'theme:night')).toEqual({ ok: true });
  });
});

// ---- Over real sockets ----

let apps: RunningApp[] = [];
let sockets: Socket[] = [];

afterEach(async () => {
  for (const s of sockets) s.close();
  sockets = [];
  for (const a of apps) await a.close();
  apps = [];
});

async function connect(url: string): Promise<Socket & { last?: RoomState }> {
  const s: Socket & { last?: RoomState } = io(url, { transports: ['websocket'], forceNew: true, reconnection: false });
  s.on('state', (st: RoomState) => {
    s.last = st;
  });
  sockets.push(s);
  await new Promise<void>((resolve, reject) => {
    s.once('connect', () => resolve());
    s.once('connect_error', reject);
  });
  return s;
}

const req = <T extends object = object>(s: Socket, event: string, payload?: unknown): Promise<Ack<T>> => new Promise((resolve) => s.emit(event, payload, resolve));

describe('room content over sockets', () => {
  async function boot() {
    const app = createApp({ questions: fakeQuestions(12), prompts: fakePrompts(12), words: fakeWords(22), staticDir: '/nonexistent' });
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
    apps.push(app);
    return `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  }

  it('only the host socket may set content or background; players get not_allowed', async () => {
    const url = await boot();
    const host = await connect(url);
    const created = await req<{ code: string }>(host, 'host:create');
    if (!created.ok) throw new Error('no room');
    const p = await connect(url);
    expect((await req(p, 'player:join', { code: created.code, name: 'Аня' })).ok).toBe(true);
    const payload = { game: 'funny', mode: 'mix', text: 'Моё задание' };
    expect(await req(p, 'host:setCustom', payload)).toEqual({ ok: false, error: 'not_allowed' });
    expect(await req(host, 'host:setCustom', payload)).toEqual({ ok: true, count: 1 });
    expect(await req(host, 'host:setBackground', { id: 'theme:night' })).toEqual({ ok: true });
    expect(await req(host, 'host:setBackground', { id: 'nonsense' })).toEqual({ ok: false, error: 'unknown_background' });
    expect(await req(host, 'host:setCustom', { game: 'nope', mode: 'mix', text: '' })).toEqual({ ok: false, error: 'bad_request' });
    const bad = await req(host, 'host:setCustom', { game: 'quiz', mode: 'mix', text: 'плохо' });
    expect(bad).toMatchObject({ ok: false, error: 'invalid_custom', issues: [{ line: 1 }] });
    await new Promise((r) => setTimeout(r, 50));
    expect((host.last as HostState).background).toBe('theme:night');
    expect((host.last as HostState).custom.funny?.text).toBe('Моё задание');
    expect(JSON.stringify(p.last as PlayerState)).not.toContain('Моё задание');
  });

  it('accepts the largest allowed text (200 lines, just under 60 000 characters)', async () => {
    const url = await boot();
    const host = await connect(url);
    await req(host, 'host:create');
    const text = Array.from({ length: 200 }, (_, i) => `${String(i).padStart(3, '0')} ${'я'.repeat(295)}`).join('\n');
    expect(text.length).toBeGreaterThan(59_000); expect(text.length).toBeLessThanOrEqual(60_000);
    expect(await req(host, 'host:setCustom', { game: 'funny', mode: 'mix', text })).toEqual({ ok: true, count: 200 });
    const tooBig = 'я'.repeat(60_001);
    expect(await req(host, 'host:setCustom', { game: 'funny', mode: 'mix', text: tooBig })).toEqual({ ok: false, error: 'bad_request' });
  });
});
