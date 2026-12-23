import type { GameContext, GamePlayer } from '../server/games/types';
import type { ChainOptions } from '../server/games/chain';
import type { DrawOptions, DrawWord } from '../server/games/draw';
import type { FunnyOptions, Prompt } from '../server/games/funny';
import type { LieItem, LieOptions } from '../server/games/lie';
import type { SpyItem, SpyOptions } from '../server/games/spy';
import type { Question, QuizOptions } from '../server/games/quiz';
import type { TopItem, TopOptions } from '../server/games/top';
import type { WhoOptions } from '../server/games/who';

export class FakeClock {
  t = 1_000_000;
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private seq = 0;
  now = () => this.t;
  schedule = (fn: () => void, ms: number) => {
    const id = this.seq++;
    this.timers.push({ at: this.t + ms, fn, id });
    return () => {
      this.timers = this.timers.filter((x) => x.id !== id);
    };
  };
  pending = () => this.timers.length;
  advance(ms: number) {
    const target = this.t + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const next = this.timers[0];
      if (!next || next.at > target) break;
      this.timers.shift();
      this.t = Math.max(this.t, next.at);
      next.fn();
    }
    this.t = target;
  }
}

/** Deterministic PRNG (mulberry32). */
export function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Questions whose correct option text always ends with "-right". */
export function fakeQuestions(n: number): Question[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `t${i}`,
    category: 'Тест',
    question: `Вопрос ${i}?`,
    options: [`t${i}-x`, `t${i}-y`, `t${i}-right`, `t${i}-z`] as [string, string, string, string],
    correctIndex: 2,
    fact: `Факт ${i}`,
  }));
}

export const QUIZ_OPTS = (questions: Question[], count = 3): QuizOptions => ({
  questions,
  questionsPerGame: count,
  questionMs: 20_000,
  revealMs: 6_000,
  scoreboardMs: 5_000,
});

export function fakePrompts(n: number): Prompt[] {
  return Array.from({ length: n }, (_, i) => ({ id: `p${i}`, text: `Задание ${i}` }));
}

export const FUNNY_OPTS = (prompts: Prompt[], rounds = 3): FunnyOptions => ({
  prompts,
  rounds,
  writeMs: 60_000,
  voteMs: 30_000,
  revealMs: 10_000,
  scoreboardMs: 5_000,
});

export const WHO_OPTS = (prompts: Prompt[], rounds = 10): WhoOptions => ({
  prompts,
  rounds,
  scoreboardAfter: 5,
  voteMs: 20_000,
  revealMs: 7_000,
  scoreboardMs: 5_000,
});

/** The truth of statement i is "правдивый<i>"; decoys are "выдумка<i>a|b|c". */
export function fakeLies(n: number): LieItem[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `l${i}`,
    text: `Утверждение ${i}: ___.`,
    answer: `правдивый${i}`,
    decoys: [`выдумка${i}a`, `выдумка${i}b`, `выдумка${i}c`],
  }));
}

export const LIE_OPTS = (items: LieItem[], rounds = 3): LieOptions => ({
  items,
  lang: 'ru',
  rounds,
  writeMs: 60_000,
  voteMs: 30_000,
  revealMs: 14_000,
  scoreboardMs: 5_000,
});

/** Category i has eight words "слово<i>x0".."слово<i>x7". */
export function fakeCategories(n: number): SpyItem[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `s${i}`,
    category: `Тема ${i}`,
    words: Array.from({ length: 8 }, (_, k) => `слово${i}x${k}`),
  }));
}

export const SPY_OPTS = (items: SpyItem[], rounds = 5): SpyOptions => ({
  items,
  rounds,
  clueMs: 45_000,
  voteMs: 60_000,
  guessMs: 25_000,
  revealMs: 10_000,
  scoreboardMs: 5_000,
});

/** Question i is "вопрос<i>?", its answers are "ответ<i>-0".."ответ<i>-5" with points 34, 24, 16, 11, 7, 4. */
export function fakeTop(n: number): TopItem[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `top${i}`,
    question: `вопрос${i}?`,
    answers: [34, 24, 16, 11, 7, 4].map((points, k) => ({ text: `ответ${i}-${k}`, points })),
  }));
}

export const TOP_OPTS = (items: TopItem[]): TopOptions => ({ items, conferMs: 20_000, run1Ms: 30_000, run2Ms: 40_000 });

export const CHAIN_OPTS = (prompts: Prompt[]): ChainOptions => ({
  prompts,
  textMs: 45_000,
  drawMs: 75_000,
  showTextMs: 4_000,
  showDrawingMs: 6_000,
  showMissedMs: 1_500,
  showLastMs: 9_000,
  showMinMs: 3_000,
});

export function fakeWords(n: number): DrawWord[] {
  const names = ['кот', 'зонтик', 'пингвин', 'ракета', 'чайник', 'борода', 'динозавр', 'мороженое', 'вертолёт', 'самолёт', 'облако', 'гитара', 'карандаш', 'лягушка', 'бабочка', 'часы', 'ёжик', 'велосипед', 'замок', 'робот', 'корабль', 'яблоко'];
  return Array.from({ length: n }, (_, i) => ({ id: `w${i}`, word: names[i] ?? `слово${i}` }));
}

export const DRAW_OPTS = (words: DrawWord[]): DrawOptions => ({ words, drawMs: 75_000, guessMs: 30_000, revealMs: 6_000 });

export function rightIndex(options: string[]): number {
  return options.findIndex((o) => o.endsWith('-right'));
}

export function makeCtx(clock: FakeClock, players: GamePlayer[], memory: Record<string, unknown> = {}, seed = 1) {
  const changes = { n: 0 };
  const ctx: GameContext = {
    players: () => players,
    now: clock.now,
    random: seeded(seed),
    schedule: clock.schedule,
    onChange: () => {
      changes.n++;
    },
    memory,
  };
  return { ctx, changes };
}

export const P = (id: string, connected = true): GamePlayer => ({ id, name: id.toUpperCase(), color: '#000', connected });
