import { describe, expect, it } from 'vitest';
import { createQuizGame } from '../server/games/quiz';
import type { Game } from '../server/games/types';
import type { QuizHostView, QuizPlayerView } from '../shared/protocol';
import { FakeClock, P, QUIZ_OPTS, fakeQuestions, makeCtx, rightIndex } from './helpers';

function setup(count = 3, players = [P('a'), P('b'), P('c')], poolSize = 12, memory: Record<string, unknown> = {}) {
  const clock = new FakeClock();
  const { ctx, changes } = makeCtx(clock, players, memory);
  const game = createQuizGame(ctx, QUIZ_OPTS(fakeQuestions(poolSize), count));
  game.start();
  return { clock, game, players, changes };
}

type QuizGame = Game<QuizHostView, QuizPlayerView>;
const host = (g: QuizGame) => g.hostView();
const view = (g: QuizGame, id: string) => g.playerView(id);
const right = (g: QuizGame) => rightIndex((host(g).question as { options: string[] }).options);
const wrong = (g: QuizGame) => (right(g) + 1) % 4;

describe('quiz scoring', () => {
  it('awards 500 + proportional bonus for correct answers, zero for wrong or missing', () => {
    const { clock, game } = setup();
    expect(game.handleInput('a', { answer: right(game) })).toEqual({ ok: true }); // full time left
    clock.advance(10_000);
    game.handleInput('b', { answer: right(game) }); // half the time left
    game.handleInput('c', { answer: wrong(game) });
    // everyone answered -> early end -> reveal
    const h = host(game);
    expect(h.phase).toBe('reveal');
    const score = (id: string) => h.standings.find((s) => s.id === id)!.score;
    expect(score('a')).toBe(1000);
    expect(score('b')).toBe(500 + 250);
    expect(score('c')).toBe(0);
    expect(h.reveal!.gains).toEqual({ a: 1000, b: 750, c: 0 });
  });

  it('gives nothing to a player who never answers', () => {
    const { clock, game } = setup();
    game.handleInput('a', { answer: right(game) });
    clock.advance(20_000);
    expect(host(game).phase).toBe('reveal');
    expect(host(game).standings.find((s) => s.id === 'b')!.score).toBe(0);
  });

  it('shares places on ties', () => {
    const { game } = setup();
    for (const id of ['a', 'b']) game.handleInput(id, { answer: right(game) });
    game.handleInput('c', { answer: wrong(game) });
    const places = Object.fromEntries(host(game).standings.map((s) => [s.id, s.place]));
    expect(places).toEqual({ a: 1, b: 1, c: 3 });
  });
});

describe('quiz answer rules', () => {
  it('ends the question early once every connected player answered, ignoring disconnected ones', () => {
    const { game, players } = setup();
    players[2] = P('c', false);
    game.onPlayerConnectionChange();
    game.handleInput('a', { answer: 0 });
    expect(host(game).phase).toBe('question');
    game.handleInput('b', { answer: 1 });
    expect(host(game).phase).toBe('reveal');
  });

  it('ends early when the last unanswered player disconnects', () => {
    const { game, players } = setup();
    game.handleInput('a', { answer: 0 });
    game.handleInput('b', { answer: 0 });
    expect(host(game).phase).toBe('question');
    players[2] = P('c', false);
    game.onPlayerConnectionChange();
    expect(host(game).phase).toBe('reveal');
  });

  it('rejects duplicate answers and keeps the first', () => {
    const { game } = setup();
    expect(game.handleInput('a', { answer: wrong(game) })).toEqual({ ok: true });
    expect(game.handleInput('a', { answer: right(game) })).toEqual({ ok: false, error: 'already_answered' });
    expect((view(game, 'a') as QuizPlayerView).myPick).toBe(wrong(game));
  });

  it('rejects late answers, invalid payloads and unknown players', () => {
    const { clock, game } = setup();
    expect(game.handleInput('a', { answer: 4 })).toEqual({ ok: false, error: 'bad_input' });
    expect(game.handleInput('a', { answer: 1.5 })).toEqual({ ok: false, error: 'bad_input' });
    expect(game.handleInput('a', 'x')).toEqual({ ok: false, error: 'bad_input' });
    expect(game.handleInput('a', null)).toEqual({ ok: false, error: 'bad_input' });
    expect(game.handleInput('zzz', { answer: 0 })).toEqual({ ok: false, error: 'not_allowed' });
    clock.advance(20_000); // reveal
    expect(game.handleInput('a', { answer: right(game) })).toEqual({ ok: false, error: 'wrong_phase' });
  });
});

describe('quiz pause and resume', () => {
  it('freezes the timer while paused and continues with the remaining time', () => {
    const { clock, game } = setup();
    clock.advance(5_000);
    game.pause();
    expect(host(game).remainingMs).toBe(15_000);
    clock.advance(120_000);
    expect(host(game).phase).toBe('question');
    expect(host(game).remainingMs).toBe(15_000);
    game.resume();
    clock.advance(14_999);
    expect(host(game).phase).toBe('question');
    clock.advance(1);
    expect(host(game).phase).toBe('reveal');
  });

  it('does not end the question early while paused', () => {
    const { game } = setup(3, [P('a'), P('b')]);
    game.pause();
    expect(game.handleInput('a', { answer: 0 })).toEqual({ ok: false, error: 'paused' });
  });
});

describe('quiz flow', () => {
  it('goes question -> reveal -> scoreboard -> ... -> final and then reports finished', () => {
    const { clock, game } = setup(3);
    const seen: string[] = [];
    for (let guard = 0; guard < 30 && !game.isFinished(); guard++) {
      const h = host(game);
      seen.push(`${h.index}:${h.phase}`);
      clock.advance(h.remainingMs);
    }
    expect(seen).toEqual(['1:question', '1:reveal', '1:scoreboard', '2:question', '2:reveal', '2:scoreboard', '3:question', '3:reveal']);
    expect(host(game).phase).toBe('final');
    expect(clock.pending()).toBe(0);
  });

  it('does not repeat questions within a room until the pool is exhausted', () => {
    const memory: Record<string, unknown> = {};
    const texts: string[][] = [];
    for (let g = 0; g < 3; g++) {
      const { clock, game } = setup(5, [P('a'), P('b')], 12, memory);
      const t: string[] = [];
      while (!game.isFinished()) {
        const h = host(game);
        if (h.phase === 'question') t.push(h.question!.text);
        clock.advance(h.remainingMs);
      }
      texts.push(t);
    }
    expect(new Set([...texts[0]!, ...texts[1]!]).size).toBe(10);
    // third game: the 2 questions left over must come first-class, the other 3 start a new cycle
    const leftovers = Array.from({ length: 12 }, (_, i) => `Вопрос ${i}?`).filter((q) => ![...texts[0]!, ...texts[1]!].includes(q));
    expect(leftovers).toHaveLength(2);
    for (const q of leftovers) expect(texts[2]).toContain(q);
    expect(new Set(texts[2]).size).toBe(5);
  });

  it('shuffles options per question but keeps exactly one correct option', () => {
    const { game } = setup(1);
    const opts = host(game).question!.options;
    expect(opts.filter((o) => o.endsWith('-right'))).toHaveLength(1);
    expect(new Set(opts).size).toBe(4);
  });
});

describe('quiz information leakage during `question`', () => {
  it('hides the correct answer, picks and gains from both views, and does not move scores', () => {
    const { game } = setup();
    const before = JSON.stringify(host(game).standings);
    game.handleInput('a', { answer: right(game) });
    const h = host(game) as QuizHostView;
    const pa = view(game, 'a') as QuizPlayerView;
    const pb = view(game, 'b') as QuizPlayerView;
    expect(h.phase).toBe('question');
    expect(h.reveal).toBeNull();
    expect(pa.reveal).toBeNull();
    expect(pb.reveal).toBeNull();
    expect(h.answered).toEqual(['a']);
    expect(JSON.stringify(h.standings)).toBe(before);
    expect(pa.myPick).toBe(right(game));
    expect(pb.myPick).toBeNull();
    expect(pb.answered).toBe(false);
    for (const v of [h, pa, pb]) {
      const json = JSON.stringify(v);
      for (const key of ['correctIndex', 'picks', 'gains', 'fact']) expect(json).not.toContain(`"${key}"`);
      expect(json).not.toContain('Факт');
    }
    expect(pb.standings).toEqual([]);
  });

  it('reveals correctness, picks and facts only in the reveal phase', () => {
    const { game } = setup(3, [P('a'), P('b')]);
    game.handleInput('a', { answer: right(game) });
    game.handleInput('b', { answer: wrong(game) });
    const h = host(game);
    expect(h.phase).toBe('reveal');
    expect(h.reveal!.correctIndex).toBe(rightIndex(h.question!.options));
    expect(h.reveal!.picks[h.reveal!.correctIndex]).toEqual(['a']);
    expect(h.reveal!.fact).toMatch(/Факт/);
    const pb = view(game, 'b') as QuizPlayerView;
    expect(pb.reveal!.gained).toBe(0);
  });
});
