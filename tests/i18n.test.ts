import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectLang } from '../client/src/i18n';
import { az } from '../client/src/i18n/az';
import { ru } from '../client/src/i18n/ru';
import type { RoomState } from '../shared/protocol';
import { GAME_TEXT, foldName, type Lang } from '../shared/i18n';
import { CONTENT_SETS, ContentStore } from '../server/contentStore';
import { PgliteDb } from '../server/db/pglite';
import { migrate } from '../server/db/migrate';
import { buildBankIndex, classifyGuess, loadDrawWords, normalizeGuess } from '../server/games/draw';
import { loadPrompts } from '../server/games/funny';
import { loadQuestions } from '../server/games/quiz';
import { DEFAULT_ROOM_TIMING, Room } from '../server/room';
import { DRAW_OPTS, FUNNY_OPTS, FakeClock, QUIZ_OPTS, WHO_OPTS, fakePrompts, fakeQuestions, fakeWords, seeded, LIE_OPTS, SPY_OPTS, fakeLies, fakeCategories, CHAIN_OPTS, TOP_OPTS, fakeTop } from './helpers';

const CYRILLIC = /[А-Яа-яЁё]/;
const content = (name: string) => path.resolve(import.meta.dirname, `../server/content/${name}.json`);

function leaves(v: unknown, at = ''): [string, unknown][] {
  if (typeof v !== 'object' || v === null) return [[at, v]];
  return Object.entries(v).flatMap(([k, x]) => leaves(x, `${at}.${k}`));
}

describe('dictionaries', () => {
  it('have the same keys, and no Cyrillic in the Azerbaijani one', () => {
    expect(leaves(az).map(([k]) => k).sort()).toEqual(leaves(ru).map(([k]) => k).sort());
    for (const [key, v] of leaves(az)) {
      const texts = typeof v === 'function' ? [(v as (...a: unknown[]) => string)(key.endsWith('winners') ? ['A', 'B'] : 2, 3)] : [String(v)];
      for (const s of texts) {
        expect(s.trim(), key).not.toBe('');
        expect(s, key).not.toMatch(CYRILLIC);
      }
    }
  });

  it('detects the language: link, stored choice, browser, Russian', () => {
    expect(detectLang('?code=ABCD&lang=az', 'ru', ['ru'])).toBe('az');
    expect(detectLang('?lang=xx', 'az', ['ru'])).toBe('az');
    expect(detectLang('', null, ['en-US', 'az-Latn-AZ', 'ru'])).toBe('az');
    expect(detectLang('', 'junk', ['en-US'])).toBe('ru');
  });
});

describe('Azerbaijani content', () => {
  const quiz = loadQuestions(content('quiz.az'));
  const funny = loadPrompts(content('funny.az'));
  const draw = loadDrawWords(content('draw.az'));
  const who = loadPrompts(content('who.az'));

  it('is large enough, unique and has no Cyrillic', () => {
    expect(quiz.length).toBeGreaterThanOrEqual(60);
    expect(funny.length).toBeGreaterThanOrEqual(50);
    expect(draw.length).toBeGreaterThanOrEqual(100);
    expect(new Set(quiz.map((q) => q.question)).size).toBe(quiz.length);
    expect(JSON.stringify([quiz, funny, draw, who])).not.toMatch(CYRILLIC);
  });

  it('never accepts the name of one word for another', () => {
    const index = buildBankIndex(draw);
    for (const [key, owners] of index) expect(owners.size, key).toBe(1);
    for (const target of draw) {
      for (const other of draw) {
        if (other.id !== target.id) expect(classifyGuess(normalizeGuess(other.word), target, index), `${other.word} for ${target.word}`).not.toBe('right');
      }
    }
  });

  it('accepts words typed without Azerbaijani letters and in any case', () => {
    const index = buildBankIndex(draw);
    const kind = (guess: string, word: string) => classifyGuess(normalizeGuess(guess), draw.find((w) => w.word === word)!, index);
    for (const g of ['pişik', 'PİŞİK', 'PISIK', 'pisik', 'piwik']) expect(kind(g, 'pişik'), g).toBe('right');
    for (const g of ['Işıqfor', 'isiqfor', 'IŞIQFOR']) expect(kind(g, 'svetofor'), g).toBe('right');
    for (const g of ['deve', 'DƏVƏ']) expect(kind(g, 'dəvə'), g).toBe('right');
    expect(kind('goy qursagi', 'göy qurşağı')).toBe('right');
    expect(normalizeGuess('ç'.normalize('NFD'))).toBe('c');
    expect(normalizeGuess('й'.normalize('NFD'))).toBe('й');
  });
});

it('folds names with İ, I, ı and i', () => {
  expect(new Set(['İlqar', 'Ilqar', 'ılqar', 'ilqar'].map(foldName)).size).toBe(1);
  expect(foldName('Саша')).toBe('саша');
});

describe('room language', () => {
  const setup = (lang?: Lang) => {
    const clock = new FakeClock();
    const asked: Lang[] = [];
    const states: RoomState[] = [];
    const room = new Room(
      'ABCD',
      't',
      {
        emit: (_id, s) => states.push(s),
        disconnectSocket: () => {},
        now: clock.now,
        random: seeded(1),
        schedule: clock.schedule,
        timing: DEFAULT_ROOM_TIMING,
        gameOptions: (l) => {
          asked.push(l);
          return { quiz: QUIZ_OPTS(fakeQuestions(12)), funny: FUNNY_OPTS(fakePrompts(12)), draw: DRAW_OPTS(fakeWords(22)), who: WHO_OPTS(fakePrompts(12)), lie: LIE_OPTS(fakeLies(12)), spy: SPY_OPTS(fakeCategories(12)), chain: CHAIN_OPTS(fakePrompts(40)), top: TOP_OPTS(fakeTop(12)) };
        },
        baseUrl: () => 'http://x',
        onExpire: () => {},
      },
      lang,
    );
    room.attachHost('h');
    const players = ['İlqar', 'Aysel'].map((n, i) => {
      const r = room.join(n);
      if (!r.ok) throw new Error(r.error);
      room.attachPlayer(r.player, `s${i}`);
      return r.player;
    });
    return { room, asked, players };
  };

  it('is Russian by default and leaves the join link as it was', () => {
    const s = setup().room.hostState();
    expect(s.lang).toBe('ru');
    expect(s.joinUrl).toBe('http://x/?code=ABCD');
    expect(s.games[0]!.title).toBe(GAME_TEXT.ru.quiz.title);
  });

  it('switches titles, themes, link and content, for the phones too', () => {
    const { room, asked, players } = setup();
    expect(room.setLang({ role: 'host' }, 'az')).toEqual({ ok: true });
    const s = room.hostState();
    expect(s.joinUrl).toBe('http://x/?code=ABCD&lang=az');
    expect(JSON.stringify([s.games, s.backgrounds])).not.toMatch(CYRILLIC);
    expect(room.playerState(players[0]!).lang).toBe('az');
    expect(room.startGame({ role: 'host' }, 'quiz')).toEqual({ ok: true });
    expect(asked).toEqual(['az']);
    expect(room.setLang({ role: 'host' }, 'ru')).toEqual({ ok: false, error: 'game_started' });
  });

  it('is changed by the host only', () => {
    const { room, players } = setup('az');
    expect(room.hostState().lang).toBe('az');
    expect(room.setLang({ role: 'player', playerId: players[0]!.id }, 'ru')).toEqual({ ok: false, error: 'not_allowed' });
  });

  it('answers about the own content in the room language and keeps it on a switch', () => {
    const { room } = setup('az');
    const bad = room.setCustom({ role: 'host' }, { game: 'quiz', mode: 'mix', text: 'x' });
    expect(JSON.stringify(bad)).toContain('Format belə olmalıdır');
    const few = room.setCustom({ role: 'host' }, { game: 'quiz', mode: 'only', text: 'Sual? | a | b | c | d' });
    expect(JSON.stringify(few)).not.toMatch(CYRILLIC);
    const text = [1, 2, 3].map((n) => `Sual ${n}? | a | b | c | d`).join('\n');
    expect(room.setCustom({ role: 'host' }, { game: 'quiz', mode: 'only', text })).toMatchObject({ ok: true, count: 3 });
    room.setLang({ role: 'host' }, 'ru');
    expect(room.hostState().custom.quiz?.count).toBe(3);
    room.startGame({ role: 'host' }, 'quiz');
    expect((room.hostState().game as { question: { category: string } }).question.category).toBe('Своё');
  });

  it('rejects a name that differs only in the case of İ', () => {
    expect(setup().room.join('ilqar')).toEqual({ ok: false, error: 'name_taken' });
  });
});

describe('content per language', () => {
  const builtin = () => ({
    quiz: fakeQuestions(12),
    funny: fakePrompts(12),
    draw: fakeWords(22),
    who: fakePrompts(12),
    lie: fakeLies(12),
    spy: fakeCategories(12),
    chain: fakePrompts(40),
    top: fakeTop(12),
    'funny.az': fakePrompts(7),
  });
  const items = Array.from({ length: 6 }, (_, i) => ({ text: `Tapşırıq ${i}` }));

  const check = async (open: () => Promise<ContentStore>) => {
    const store = await open();
    expect(store.get('funny.az')).toHaveLength(7);
    expect(store.get('quiz.az')).toHaveLength(12); // no list of its own
    expect(await store.replace('funny.az', items)).toEqual({ ok: true, count: 6 });
    const again = await open();
    expect(CONTENT_SETS.filter((s) => again.isCustom(s))).toEqual(['funny.az']);
    expect(again.get('funny.az')).toHaveLength(6);
    expect(again.get('funny')).toHaveLength(12);
    await again.reset('funny.az');
    expect((await open()).get('funny.az')).toHaveLength(7);
  };

  it('is kept apart in files', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veselukha-i18n-'));
    try {
      await check(async () => new ContentStore({ builtin: builtin(), dataDir: dir }));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is kept apart in the database', async () => {
    const db = new PgliteDb();
    try {
      await migrate(db);
      await check(async () => {
        const store = new ContentStore({ builtin: builtin(), db });
        await store.init();
        return store;
      });
    } finally {
      await db.close();
    }
  });
});
