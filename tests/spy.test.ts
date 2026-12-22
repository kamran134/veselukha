import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSpyGame, loadSpyItems, spyItemsSchema, type SpyItem } from '../server/games/spy';
import type { Game } from '../server/games/types';
import type { SpyHostView, SpyPlayerView } from '../shared/protocol';
import { FakeClock, P, SPY_OPTS, fakeCategories, makeCtx } from './helpers';

type SpyGame = Game<SpyHostView, SpyPlayerView>;

const IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];

function setup(n = 4, { items = fakeCategories(12), seed = 1, rounds = 5 }: { items?: SpyItem[]; seed?: number; rounds?: number } = {}) {
  const clock = new FakeClock();
  const list = IDS.slice(0, n).map((id) => P(id));
  const { ctx } = makeCtx(clock, list, {}, seed);
  const game = createSpyGame(ctx, SPY_OPTS(items, rounds));
  game.start();
  const ids = list.map((p) => p.id);
  return { clock, game, list, ids };
}

const host = (g: SpyGame) => g.hostView();
const view = (g: SpyGame, id: string) => g.playerView(id);
const hint = (g: SpyGame, id: string, text: string) => g.handleInput(id, { type: 'hint', text });
const vote = (g: SpyGame, voter: string, target: string) => g.handleInput(voter, { type: 'vote', playerId: target });
const guess = (g: SpyGame, id: string, index: number) => g.handleInput(id, { type: 'guess', index });
const impostor = (g: SpyGame, ids: string[]) => ids.find((id) => view(g, id).impostor)!;
const theWord = (g: SpyGame, ids: string[]) => view(g, ids.find((id) => !view(g, id).impostor)!).word!;
/** Skips both clue phases. */
const toVote = (clock: FakeClock) => clock.advance(90_000);
/** Everyone votes for the impostor, the impostor for someone else. */
const catchImpostor = (g: SpyGame, ids: string[]) => {
  const spy = impostor(g, ids);
  for (const id of ids) expect(vote(g, id, id === spy ? ids.find((x) => x !== spy)! : spy)).toEqual({ ok: true });
  return spy;
};

describe('spy rounds', () => {
  it('plays min(5, players) rounds with distinct categories and goes to final from the last reveal', () => {
    for (const [players, total] of [
      [3, 3],
      [8, 5],
    ] as const) {
      const { clock, game } = setup(players);
      const categories = new Set<string>();
      for (let i = 1; i <= total; i++) {
        expect(host(game)).toMatchObject({ phase: 'clue1', index: i, total, durationMs: 45_000 });
        categories.add(host(game).category!);
        clock.advance(45_000);
        expect(host(game)).toMatchObject({ phase: 'clue2', durationMs: 45_000 });
        clock.advance(45_000);
        expect(host(game)).toMatchObject({ phase: 'vote', durationMs: 60_000 });
        clock.advance(60_000);
        expect(host(game)).toMatchObject({ phase: 'reveal', durationMs: 10_000 });
        expect(host(game).reveal!.outcome).toBe('escaped');
        clock.advance(10_000);
        if (i < total) {
          expect(host(game)).toMatchObject({ phase: 'scoreboard', category: null, hints: [] });
          clock.advance(5_000);
        }
      }
      expect(categories.size).toBe(total);
      expect(host(game).phase).toBe('final');
      expect(game.isFinished()).toBe(true);
      expect(clock.pending()).toBe(0);
    }
  });

  it('picks only connected impostors and can pick the same one again', () => {
    const picks: string[] = [];
    for (let seed = 1; seed <= 60; seed++) {
      const { clock, game, ids, list } = setup(3, { seed });
      list[2] = P('c', false);
      const first = impostor(game, ids);
      for (let round = 1; round < 3; round++) {
        clock.advance(90_000 + 60_000 + 10_000 + 5_000);
        picks.push(impostor(game, ids));
      }
      expect(['a', 'b', 'c']).toContain(first);
    }
    expect(picks).not.toContain('c');
    expect(new Set(picks)).toEqual(new Set(['a', 'b']));
  });

  it('refuses the word in a hint only from those who know it', () => {
    const items = [{ id: 'k', category: 'Кухня', words: ['чайник', 'чайник', 'чайник', 'чайник', 'чайник', 'чайник'] }];
    const { game, ids } = setup(3, { items });
    const spy = impostor(game, ids);
    const [a, b] = ids.filter((id) => id !== spy) as [string, string];
    expect(hint(game, a, 'Мой ЧАЙНИК!')).toEqual({ ok: false, error: 'clue_is_word' });
    expect(hint(game, a, 'чай-ник')).toEqual({ ok: false, error: 'clue_is_word' });
    expect(hint(game, a, 'кипяток')).toEqual({ ok: true });
    expect(hint(game, spy, 'чайник')).toEqual({ ok: true });
    expect(hint(game, b, 'x'.repeat(31))).toEqual({ ok: false, error: 'bad_input' });
  });

  it('shows the hints of a circle only when it is over, with a gap for the silent', () => {
    const { clock, game, ids } = setup();
    expect(hint(game, 'a', 'первая а')).toEqual({ ok: true });
    expect(hint(game, 'a', 'ещё')).toEqual({ ok: false, error: 'already_answered' });
    expect(host(game)).toMatchObject({ submitted: ['a'], hints: [] });
    expect(view(game, 'a').myHint).toBe('первая а');
    for (const id of ids.slice(1)) expect(JSON.stringify([host(game), view(game, id)])).not.toContain('первая а');
    clock.advance(45_000);
    expect(host(game).hints).toEqual([
      { playerId: 'a', texts: ['первая а'] },
      { playerId: 'b', texts: [null] },
      { playerId: 'c', texts: [null] },
      { playerId: 'd', texts: [null] },
    ]);
    expect(view(game, 'a').myHint).toBeNull();
    expect(hint(game, 'b', 'вторая б')).toEqual({ ok: true });
    for (const id of ['a', 'c']) expect(JSON.stringify([host(game), view(game, id)])).not.toContain('вторая б');
    clock.advance(45_000);
    expect(view(game, 'c').hints[1]).toEqual({ playerId: 'b', texts: [null, 'вторая б'] });
  });

  it('ends clue and vote phases early for the connected players', () => {
    const { game, list, ids } = setup();
    for (const id of ids.slice(0, 3)) hint(game, id, 'раз');
    expect(host(game).phase).toBe('clue1');
    list[3] = P('d', false);
    game.onPlayerConnectionChange();
    expect(host(game).phase).toBe('clue2');
    for (const id of ids.slice(0, 3)) hint(game, id, 'два');
    expect(host(game).phase).toBe('vote');
    vote(game, 'a', 'd');
    vote(game, 'b', 'a');
    vote(game, 'c', 'a');
    expect(host(game).phase).not.toBe('vote');
  });

  it('pauses and resumes', () => {
    const { clock, game } = setup();
    clock.advance(5_000);
    game.pause();
    expect(hint(game, 'a', 'да')).toEqual({ ok: false, error: 'paused' });
    clock.advance(100_000);
    expect(host(game)).toMatchObject({ phase: 'clue1', remainingMs: 40_000 });
    game.resume();
    clock.advance(40_000);
    expect(host(game).phase).toBe('clue2');
  });
});

describe('spy vote, guess and points', () => {
  it('validates votes', () => {
    const { clock, game } = setup();
    expect(vote(game, 'a', 'b')).toEqual({ ok: false, error: 'wrong_phase' });
    toVote(clock);
    expect(vote(game, 'a', 'a')).toEqual({ ok: false, error: 'not_yourself' });
    expect(vote(game, 'a', 'zzz')).toEqual({ ok: false, error: 'bad_input' });
    expect(vote(game, 'zzz', 'a')).toEqual({ ok: false, error: 'not_allowed' });
    expect(vote(game, 'a', 'b')).toEqual({ ok: true });
    expect(vote(game, 'a', 'c')).toEqual({ ok: false, error: 'already_answered' });
  });

  it('lets the impostor escape on a tie, with +100 for those who suspected them', () => {
    const { clock, game, ids } = setup();
    toVote(clock);
    const spy = impostor(game, ids);
    const [a, b, c] = ids.filter((id) => id !== spy) as [string, string, string];
    vote(game, a, spy);
    vote(game, b, spy);
    vote(game, c, a);
    vote(game, spy, a);
    expect(host(game)).toMatchObject({ phase: 'reveal', guess: null });
    expect(host(game).reveal).toMatchObject({ outcome: 'escaped', impostorId: spy, gains: { [spy]: 300, [a]: 100, [b]: 100 } });
    expect(view(game, c).reveal!.gained).toBe(0);
    expect(game.scores()).toEqual({ [spy]: 300, [a]: 100, [b]: 100, [c]: 0 });
  });

  it('gives a caught impostor who guesses right 200', () => {
    const { clock, game, ids } = setup();
    toVote(clock);
    const word = theWord(game, ids);
    const spy = catchImpostor(game, ids);
    expect(host(game)).toMatchObject({ phase: 'guess', durationMs: 25_000, reveal: null, guess: { impostorId: spy } });
    const offered = host(game).guess!.options;
    expect(offered).toHaveLength(8);
    expect(offered).toContain(word);
    expect(view(game, spy).guess!.options).toEqual(offered);
    const other = ids.find((id) => id !== spy)!;
    expect(view(game, other).guess).toEqual({ impostorId: spy, options: null });
    expect(guess(game, other, 0)).toEqual({ ok: false, error: 'not_allowed' });
    expect(guess(game, spy, 8)).toEqual({ ok: false, error: 'bad_input' });
    expect(guess(game, spy, offered.indexOf(word))).toEqual({ ok: true });
    expect(host(game).reveal).toMatchObject({ outcome: 'guessed', picked: word });
    expect(host(game).reveal!.gains).toEqual(Object.fromEntries(ids.map((id) => [id, id === spy ? 200 : 100])));
  });

  it('gives everyone else +100 more when the guess is wrong or late', () => {
    for (const late of [false, true]) {
      const { clock, game, ids } = setup();
      toVote(clock);
      const word = theWord(game, ids);
      const spy = catchImpostor(game, ids);
      if (late) clock.advance(25_000);
      else guess(game, spy, host(game).guess!.options.findIndex((w) => w !== word));
      expect(host(game).reveal).toMatchObject({ outcome: 'caught', word });
      expect(host(game).reveal!.gains).toEqual(Object.fromEntries(ids.filter((id) => id !== spy).map((id) => [id, 200])));
      expect(game.scores()[spy]).toBe(0);
    }
  });

  it('keeps the timer running for a disconnected caught impostor', () => {
    const { clock, game, ids, list } = setup();
    toVote(clock);
    const spy = catchImpostor(game, ids);
    list[ids.indexOf(spy)] = P(spy, false);
    game.onPlayerConnectionChange();
    expect(host(game).phase).toBe('guess');
    clock.advance(25_000);
    expect(host(game).phase).toBe('reveal');
  });
});

describe('spy secrecy', () => {
  const keys = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? x : typeof x));

  it('tells nobody who the impostor is before the guess, and never shows the word to the impostor or the host', () => {
    for (let seed = 1; seed <= 8; seed++) {
      const { clock, game, ids } = setup(5, { seed });
      const spy = impostor(game, ids);
      const word = theWord(game, ids);
      const others = ids.filter((id) => id !== spy);
      const check = () => {
        expect(JSON.stringify(host(game))).not.toContain(word);
        expect(JSON.stringify(view(game, spy))).not.toContain(word);
        expect(JSON.stringify(host(game))).not.toMatch(/impostor/i);
        const hostJson = JSON.stringify(host(game));
        expect(hostJson).not.toContain('"word"');
        // All who know the word get views of one shape, the same as the impostor's apart from the word itself.
        for (const id of others) {
          const v = view(game, id);
          expect(v.impostor).toBe(false);
          expect(v.word).toBe(word);
          expect(v.guess).toBeNull();
          expect(Object.keys(v)).toEqual(Object.keys(view(game, spy)));
        }
      };
      check();
      for (const id of ids) hint(game, id, `намёк-${id}`);
      check();
      for (const id of ids) hint(game, id, `ещё-${id}`);
      expect(host(game).phase).toBe('vote');
      check();
      // The hint rows of the impostor look like everyone's.
      expect(new Set(host(game).hints.map(keys)).size).toBe(1);
      expect(vote(game, spy, spy)).toEqual({ ok: false, error: 'not_yourself' });
      expect(vote(game, others[0]!, others[0]!)).toEqual({ ok: false, error: 'not_yourself' });
      expect(guess(game, spy, 0)).toEqual({ ok: false, error: 'wrong_phase' });
      expect(guess(game, others[0]!, 0)).toEqual({ ok: false, error: 'wrong_phase' });

      catchImpostor(game, ids);
      expect(host(game).phase).toBe('guess');
      // The word appears only as one of the unmarked options.
      const without = (v: SpyHostView | SpyPlayerView) => JSON.stringify({ ...v, guess: null });
      expect(without(host(game))).not.toContain(word);
      expect(without(view(game, spy))).not.toContain(word);
      expect(Object.keys(host(game).guess!)).toEqual(['impostorId', 'options']);
      expect(host(game).reveal).toBeNull();
      clock.advance(25_000);
      expect(view(game, spy).reveal!.word).toBe(word);
    }
  });
});

describe('spy content', () => {
  it.each(['ru', 'az'])('has a valid %s list', (lang) => {
    const list = loadSpyItems(path.resolve(import.meta.dirname, `../server/content/spy.${lang}.json`));
    expect(list.length).toBeGreaterThanOrEqual(5);
    for (const i of list) {
      expect(i.words.length).toBeLessThanOrEqual(16);
      for (const w of i.words) expect(Array.from(w).length).toBeLessThanOrEqual(30);
    }
    expect(spyItemsSchema.safeParse([...list, list[0]]).success).toBe(false);
    if (lang === 'az') expect(JSON.stringify(list)).not.toMatch(/[А-Яа-яЁё]/);
  });

  it('needs six different words', () => {
    const base = fakeCategories(1)[0]!;
    expect(spyItemsSchema.safeParse([base]).success).toBe(true);
    expect(spyItemsSchema.safeParse([{ ...base, words: base.words.slice(0, 5) }]).success).toBe(false);
    expect(spyItemsSchema.safeParse([{ ...base, words: [...base.words, base.words[0]!.toUpperCase()] }]).success).toBe(false);
  });
});
