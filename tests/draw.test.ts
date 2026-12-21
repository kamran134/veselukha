import { describe, expect, it } from 'vitest';
import {
  buildBankIndex,
  classifyGuess,
  createDrawGame,
  drawWordSchema,
  drawWordsSchema,
  levenshtein,
  loadDrawWords,
  normalizeGuess,
  wordPattern,
  type DrawWord,
} from '../server/games/draw';
import type { Game } from '../server/games/types';
import type { DrawHostView, DrawPlayerView, DrawStroke } from '../shared/protocol';
import { DRAW_OPTS, FakeClock, P, fakeWords, makeCtx } from './helpers';

type DrawGame = Game<DrawHostView, DrawPlayerView>;

const IDS = ['a', 'b', 'c', 'd', 'e', 'f'];
const players = (n: number) => IDS.slice(0, n).map((id) => P(id));

function setup(n = 3, memory: Record<string, unknown> = {}, words: DrawWord[] = fakeWords(22), seed = 1) {
  const clock = new FakeClock();
  const list = players(n);
  const { ctx, changes } = makeCtx(clock, list, memory, seed);
  const game = createDrawGame(ctx, DRAW_OPTS(words));
  game.start();
  return { clock, game, list, changes };
}

const host = (g: DrawGame) => g.hostView();
const view = (g: DrawGame, id: string) => g.playerView(id);
const stroke = (x = 100): DrawStroke => ({ c: 0, w: 1, p: [x, 100, x + 50, 150] });
const seqs = new WeakMap<object, Map<string, number>>();
/** Sends a drawing op with the next sequence number for this player. */
function op(g: DrawGame, id: string, o: object) {
  const m = seqs.get(g) ?? new Map<string, number>();
  seqs.set(g, m);
  const seq = (m.get(id) ?? 0) + 1;
  m.set(id, seq);
  return g.handleInput(id, { type: 'op', seq, op: o });
}
const draw = (g: DrawGame, id: string, x = 100) => op(g, id, { kind: 'stroke', stroke: stroke(x) });
const done = (g: DrawGame, id: string, value = true) => g.handleInput(id, { type: 'done', done: value });
const guess = (g: DrawGame, id: string, text: string) => g.handleInput(id, { type: 'guess', text });

/** Everybody draws one stroke and presses done: the game moves to the first guess phase. */
function allDraw(g: DrawGame, ids: string[]) {
  for (const id of ids) draw(g, id);
  for (const id of ids) done(g, id);
}
const artist = (g: DrawGame) => host(g).artistId as string;
const wordOf = (g: DrawGame) => view(g, artist(g)).myWord as string;
const guessers = (g: DrawGame, ids: string[]) => ids.filter((id) => id !== artist(g));
const score = (g: DrawGame, id: string) => host(g).standings.find((s) => s.id === id)!.score;

describe('guess matching', () => {
  const bank: DrawWord[] = [
    { id: '1', word: 'кот', aliases: ['кошка', 'котик'] },
    { id: '2', word: 'ёжик' },
    { id: '3', word: 'рыба-меч' },
    { id: '4', word: 'чайник' },
    { id: '5', word: 'дымка' },
    { id: '6', word: 'дымок' },
    { id: '7', word: 'велосипед' },
    { id: '8', word: 'мороженое' },
  ];
  const index = buildBankIndex(bank);
  const kind = (text: string, id: string) => classifyGuess(normalizeGuess(text), bank.find((w) => w.id === id)!, index);

  it('normalises case, ё and punctuation', () => {
    expect(normalizeGuess('  Ёжик!! ')).toBe('ежик');
    expect(normalizeGuess('Рыба - Меч')).toBe('рыбамеч');
    expect(normalizeGuess('?!…')).toBe('');
    expect(wordPattern('рыба-меч')).toBe('____-___');
    expect(wordPattern('ледяной замок')).toBe('_______ _____');
  });

  it('accepts the word, aliases, ё/е, case and hyphens', () => {
    expect(kind('КОТ', '1')).toBe('right');
    expect(kind('Кошка', '1')).toBe('right');
    expect(kind('ежик', '2')).toBe('right');
    expect(kind('рыба меч', '3')).toBe('right');
    expect(kind('Рыба-меч', '3')).toBe('right');
  });

  it('allows one typo only for words of 5+ letters', () => {
    expect(kind('чайнек', '4')).toBe('right');
    expect(kind('чайик', '4')).toBe('right');
    expect(kind('кит', '1')).toBe('wrong');
    expect(kind('ком', '1')).toBe('wrong');
    expect(kind('ёжек', '2')).toBe('wrong'); // 4 letters: no typo tolerance
  });

  it('does not take another word of the bank as a typo', () => {
    expect(kind('дымок', '5')).not.toBe('right');
    expect(kind('дымка', '6')).not.toBe('right');
    expect(kind('дымка', '5')).toBe('right');
    expect(kind('кошка', '5')).toBe('wrong');
  });

  it('marks close guesses', () => {
    expect(kind('велосапет', '7')).toBe('close'); // distance 2
    expect(kind('велосипедик', '7')).toBe('close'); // contains the word
    expect(kind('мороженоеее', '8')).toBe('close');
    expect(kind('пингвин', '7')).toBe('wrong');
    expect(kind('кош', '1')).toBe('wrong'); // too short to count as containment
    expect(kind('котенок', '1')).toBe('wrong'); // 3-letter word: no containment or distance rules
  });

  it('computes the edit distance', () => {
    expect(levenshtein('кот', 'кот')).toBe(0);
    expect(levenshtein('кот', 'кит')).toBe(1);
    expect(levenshtein('', 'аб')).toBe(2);
  });
});

describe('draw content', () => {
  const words = loadDrawWords();

  it('has a big enough bank that satisfies the schema', () => {
    expect(words.length).toBeGreaterThanOrEqual(100);
    expect(new Set(words.map((w) => w.id)).size).toBe(words.length);
  });

  it('rejects malformed content', () => {
    expect(drawWordSchema.safeParse({ id: '', word: 'а' }).success).toBe(false);
    expect(drawWordSchema.safeParse({ id: 'x', word: 'а', aliases: [''] }).success).toBe(false);
    expect(drawWordsSchema.safeParse([{ id: 'x', word: 'Кот' }, { id: 'y', word: 'кот' }]).success).toBe(false);
    expect(drawWordsSchema.safeParse([{ id: 'x', word: 'кот' }, { id: 'x', word: 'пёс' }]).success).toBe(false);
    expect(drawWordsSchema.safeParse([{ id: 'x', word: '!!!' }]).success).toBe(false);
  });
});

describe('draw phase', () => {
  it('gives each player their own distinct word and a spare for one swap', () => {
    const { game } = setup(4);
    const wordsSeen = ['a', 'b', 'c', 'd'].map((id) => view(game, id).myWord);
    expect(new Set(wordsSeen).size).toBe(4);
    expect(view(game, 'a')).toMatchObject({ phase: 'draw', canSwap: true, lastSeq: 0, done: false, durationMs: 75_000, remainingMs: 75_000 });
  });

  it('swaps once and only before drawing anything', () => {
    const { game } = setup();
    const before = view(game, 'a').myWord;
    expect(game.handleInput('a', { type: 'swap' })).toEqual({ ok: true });
    const after = view(game, 'a').myWord;
    expect(after).not.toBe(before);
    expect(view(game, 'a').canSwap).toBe(false);
    expect(game.handleInput('a', { type: 'swap' })).toEqual({ ok: false, error: 'not_allowed' });
    expect(view(game, 'a').myWord).toBe(after);

    draw(game, 'b');
    expect(view(game, 'b').canSwap).toBe(false);
    expect(game.handleInput('b', { type: 'swap' })).toEqual({ ok: false, error: 'not_allowed' });
    op(game, 'c', { kind: 'clear' });
    expect(game.handleInput('c', { type: 'swap' })).toEqual({ ok: false, error: 'not_allowed' });
  });

  it('never gives a swapped-out or spare word to someone else in the same game', () => {
    const { game } = setup(6);
    const all = IDS.map((id) => view(game, id).myWord);
    for (const id of IDS) game.handleInput(id, { type: 'swap' });
    const swapped = IDS.map((id) => view(game, id).myWord);
    expect(new Set([...all, ...swapped]).size).toBe(12);
  });

  it('ends early when every connected player is done, ignoring disconnected ones', () => {
    const { game, list } = setup();
    list[2] = P('c', false);
    game.onPlayerConnectionChange();
    draw(game, 'a');
    draw(game, 'b');
    done(game, 'a');
    expect(host(game).phase).toBe('draw');
    expect(host(game).finished).toEqual(['a']);
    done(game, 'b');
    expect(host(game).phase).toBe('guess');
  });

  it('ends early when the last missing player disconnects', () => {
    const { game, list } = setup();
    draw(game, 'a');
    done(game, 'a');
    done(game, 'b');
    list[2] = P('c', false);
    game.onPlayerConnectionChange();
    expect(host(game).phase).toBe('guess');
  });

  it('lets "done" be undone by drawing again', () => {
    const { game, changes } = setup();
    draw(game, 'a');
    done(game, 'a');
    expect(host(game).finished).toEqual(['a']);
    expect(view(game, 'a').done).toBe(true);
    draw(game, 'a', 300);
    expect(host(game).finished).toEqual([]);
    expect(view(game, 'a').done).toBe(false);
    expect(changes.n).toBeGreaterThan(0);
    done(game, 'a');
    done(game, 'a', false);
    expect(host(game).finished).toEqual([]);
  });

  it('keeps whatever is drawn when time runs out and skips empty drawings', () => {
    const { clock, game } = setup();
    draw(game, 'a');
    draw(game, 'c');
    clock.advance(75_000);
    const h = host(game);
    expect(h).toMatchObject({ phase: 'guess', index: 1, total: 2, durationMs: 30_000 });
    expect(['a', 'c']).toContain(h.artistId);
    expect(h.strokes).toHaveLength(1);
  });

  it('goes straight to the final when nobody drew', () => {
    const { clock, game } = setup();
    op(game, 'a', { kind: 'clear' });
    clock.advance(75_000);
    expect(host(game)).toMatchObject({ phase: 'final', noDrawings: true });
    expect(game.isFinished()).toBe(true);
    expect(clock.pending()).toBe(0);
  });

  it('plays the drawings of disconnected artists', () => {
    const { clock, game, list } = setup(4);
    allDraw(game, ['a', 'b', 'c']);
    list[0] = P('a', false);
    list[1] = P('b', false);
    list[2] = P('c', false);
    game.onPlayerConnectionChange();
    clock.advance(75_000);
    const artists = new Set<string>();
    for (let i = 0; i < 3; i++) {
      artists.add(artist(game));
      clock.advance(30_000 + 6_000);
    }
    expect(artists).toEqual(new Set(['a', 'b', 'c']));
    expect(host(game).phase).toBe('final');
  });
});

describe('drawing ops', () => {
  it('stores strokes and returns them with lastSeq in the own view only', () => {
    const { game } = setup();
    draw(game, 'a', 100);
    draw(game, 'a', 300);
    expect(view(game, 'a').strokes).toEqual([stroke(100), stroke(300)]);
    expect(view(game, 'a').lastSeq).toBe(2);
    expect(view(game, 'b').strokes).toEqual([]);
    expect(JSON.stringify(host(game))).not.toContain('"strokes":[{');
  });

  it('acknowledges duplicates without applying them and rejects gaps', () => {
    const { game } = setup();
    const o = { kind: 'stroke', stroke: stroke() };
    expect(game.handleInput('a', { type: 'op', seq: 1, op: o })).toEqual({ ok: true });
    expect(game.handleInput('a', { type: 'op', seq: 1, op: o })).toEqual({ ok: true });
    expect(view(game, 'a').strokes).toHaveLength(1);
    expect(game.handleInput('a', { type: 'op', seq: 3, op: o })).toEqual({ ok: false, error: 'bad_input' });
    expect(view(game, 'a').lastSeq).toBe(1);
    expect(game.handleInput('a', { type: 'op', seq: 2, op: o })).toEqual({ ok: true });
    expect(view(game, 'a').strokes).toHaveLength(2);
  });

  it('undoes the last stroke, clears all, and undo on an empty sheet is harmless', () => {
    const { game } = setup();
    expect(op(game, 'a', { kind: 'undo' })).toEqual({ ok: true });
    draw(game, 'a', 100);
    draw(game, 'a', 200);
    op(game, 'a', { kind: 'undo' });
    expect(view(game, 'a').strokes).toEqual([stroke(100)]);
    draw(game, 'a', 300);
    op(game, 'a', { kind: 'clear' });
    expect(view(game, 'a').strokes).toEqual([]);
  });

  it('limits strokes to 200 and points to 6000 per drawing, consuming the rejected op', () => {
    const { game } = setup();
    for (let i = 0; i < 200; i++) expect(draw(game, 'a')).toEqual({ ok: true });
    expect(draw(game, 'a')).toEqual({ ok: false, error: 'drawing_too_big' });
    expect(view(game, 'a').lastSeq).toBe(201);
    op(game, 'a', { kind: 'undo' });
    expect(draw(game, 'a')).toEqual({ ok: true });

    const big: DrawStroke = { c: 1, w: 2, p: Array.from({ length: 400 }, (_, i) => i % 1000) };
    for (let i = 0; i < 30; i++) expect(op(game, 'b', { kind: 'stroke', stroke: big })).toEqual({ ok: true });
    expect(op(game, 'b', { kind: 'stroke', stroke: stroke() })).toEqual({ ok: false, error: 'drawing_too_big' });
    op(game, 'b', { kind: 'undo' });
    expect(op(game, 'b', { kind: 'stroke', stroke: stroke() })).toEqual({ ok: true });
  });

  it('rejects malformed ops', () => {
    const { game } = setup();
    const bad: unknown[] = [
      null,
      { type: 'op' },
      { type: 'op', seq: 0, op: { kind: 'clear' } },
      { type: 'op', seq: 1.5, op: { kind: 'clear' } },
      { type: 'op', seq: 1, op: { kind: 'boom' } },
      { type: 'op', seq: 1, op: { kind: 'stroke', stroke: { c: 7, w: 0, p: [1, 2] } } },
      { type: 'op', seq: 1, op: { kind: 'stroke', stroke: { c: 0, w: 3, p: [1, 2] } } },
      { type: 'op', seq: 1, op: { kind: 'stroke', stroke: { c: 0, w: 0, p: [1, 2, 3] } } },
      { type: 'op', seq: 1, op: { kind: 'stroke', stroke: { c: 0, w: 0, p: [] } } },
      { type: 'op', seq: 1, op: { kind: 'stroke', stroke: { c: 0, w: 0, p: [1, 1001] } } },
      { type: 'op', seq: 1, op: { kind: 'stroke', stroke: { c: 0, w: 0, p: [1.5, 2] } } },
      { type: 'op', seq: 1, op: { kind: 'stroke', stroke: { c: 0, w: 0, p: Array(402).fill(5) } } },
      { type: 'done', done: 'yes' },
      { type: 'guess', text: 'x'.repeat(41) },
      { type: 'guess', text: 7 },
    ];
    for (const payload of bad) expect(game.handleInput('a', payload)).toEqual({ ok: false, error: 'bad_input' });
    expect(game.handleInput('zzz', { type: 'swap' })).toEqual({ ok: false, error: 'not_allowed' });
    expect(view(game, 'a').strokes).toEqual([]);
  });

  it('does not rebroadcast the room for accepted ops', () => {
    const { game, changes } = setup();
    const n = changes.n;
    draw(game, 'a');
    draw(game, 'a', 200);
    op(game, 'a', { kind: 'undo' });
    op(game, 'a', { kind: 'clear' });
    expect(changes.n).toBe(n);
    done(game, 'a');
    expect(changes.n).toBe(n + 1);
  });

  it('rejects ops, done and swap outside the draw phase, and guesses during it', () => {
    const { game } = setup();
    expect(guess(game, 'a', 'кот')).toEqual({ ok: false, error: 'wrong_phase' });
    allDraw(game, ['a', 'b', 'c']);
    expect(draw(game, 'a')).toEqual({ ok: false, error: 'wrong_phase' });
    expect(done(game, 'a')).toEqual({ ok: false, error: 'wrong_phase' });
    expect(game.handleInput('a', { type: 'swap' })).toEqual({ ok: false, error: 'wrong_phase' });
  });
});

describe('guess phase', () => {
  it('shows the pattern and artist, and the word only to the artist', () => {
    const { game } = setup();
    allDraw(game, ['a', 'b', 'c']);
    const art = artist(game);
    const word = wordOf(game);
    const h = host(game);
    expect(h).toMatchObject({ phase: 'guess', index: 1, total: 3, pattern: wordPattern(word) });
    expect(view(game, art).isArtist).toBe(true);
    for (const id of guessers(game, ['a', 'b', 'c'])) {
      const v = view(game, id);
      expect(v.myWord).toBeNull();
      expect(v.strokes).toEqual([]);
      expect(v.artistId).toBe(art);
      expect(v.pattern).toBe(wordPattern(word));
    }
    expect(h.strokes).toHaveLength(1);
  });

  it('keeps the word, its id and aliases out of every view but the artist\'s own', () => {
    const words: DrawWord[] = fakeWords(22).map((w, i) => (i % 2 ? w : { ...w, aliases: [`алиас${i}`] }));
    const { game } = setup(3, {}, words);
    allDraw(game, ['a', 'b', 'c']);
    const art = artist(game);
    const target = words.find((w) => w.word === wordOf(game))!;
    const secrets = [target.word, target.id, ...(target.aliases ?? [])];
    for (const id of guessers(game, ['a', 'b', 'c'])) {
      const json = JSON.stringify(view(game, id));
      for (const s of secrets) expect(json).not.toContain(s);
    }
    const hostJson = JSON.stringify(host(game));
    for (const s of secrets) expect(hostJson).not.toContain(s);
    expect(JSON.stringify(view(game, art))).toContain(target.word);
  });

  it('keeps words and strokes out of the host view while drawing', () => {
    const { game } = setup();
    draw(game, 'a');
    const json = JSON.stringify(host(game));
    for (const id of ['a', 'b', 'c']) expect(json).not.toContain(view(game, id).myWord as string);
    expect(host(game).strokes).toEqual([]);
    expect(JSON.stringify(view(game, 'b'))).not.toContain(view(game, 'a').myWord as string);
  });

  it('scores guessers 200 + speed bonus and the artist 100 per correct guess, then reveals', () => {
    const { clock, game } = setup();
    allDraw(game, ['a', 'b', 'c']);
    const art = artist(game);
    const [g1, g2] = guessers(game, ['a', 'b', 'c']) as [string, string];
    clock.advance(6_000); // 24 s left of 30
    expect(guess(game, g1, wordOf(game))).toEqual({ ok: true });
    expect(score(game, g1)).toBe(200 + Math.round((300 * 24_000) / 30_000));
    expect(view(game, g1)).toMatchObject({ solved: true, lastResult: { kind: 'right', points: 440 } });
    expect(host(game).guessed).toEqual([g1]);
    clock.advance(24_000); // time is up with g2 not guessing
    const h = host(game);
    expect(h.phase).toBe('reveal');
    expect(h.reveal).toEqual({ word: wordOf2(game, art), guessers: [{ id: g1, points: 440 }], artistPoints: 100 });
    expect(score(game, art)).toBe(100);
    expect(score(game, g2)).toBe(0);
    expect(view(game, g1).reveal).toMatchObject({ gained: 440 });
    expect(view(game, art).reveal).toMatchObject({ gained: 100 });
    expect(view(game, g2).reveal).toMatchObject({ gained: 0 });
  });

  it('gives the artist nothing when nobody guessed, and moves on after the reveal', () => {
    const { clock, game } = setup();
    allDraw(game, ['a', 'b', 'c']);
    const first = artist(game);
    clock.advance(30_000);
    expect(host(game)).toMatchObject({ phase: 'reveal', reveal: { guessers: [], artistPoints: 0 } });
    expect(score(game, first)).toBe(0);
    clock.advance(6_000);
    expect(host(game)).toMatchObject({ phase: 'guess', index: 2 });
    expect(artist(game)).not.toBe(first);
  });

  it('ends early once every connected non-artist guessed right', () => {
    const { game, list } = setup(4);
    allDraw(game, ['a', 'b', 'c', 'd']);
    const word = wordOf(game);
    const gs = guessers(game, ['a', 'b', 'c', 'd']);
    list[IDS.indexOf(gs[2] as string)] = P(gs[2] as string, false);
    game.onPlayerConnectionChange();
    guess(game, gs[0] as string, word);
    expect(host(game).phase).toBe('guess');
    guess(game, gs[1] as string, word);
    expect(host(game).phase).toBe('reveal');
    expect(host(game).reveal!.artistPoints).toBe(200);
  });

  it('shares the full game: every drawing is played once and the final has shared places', () => {
    const { clock, game } = setup();
    allDraw(game, ['a', 'b', 'c']);
    const artists: string[] = [];
    for (let i = 0; i < 3; i++) {
      artists.push(artist(game));
      clock.advance(30_000 + 6_000);
    }
    expect(new Set(artists).size).toBe(3);
    const h = host(game);
    expect(h.phase).toBe('final');
    expect(h.noDrawings).toBe(false);
    expect(h.standings.every((s) => s.place === 1)).toBe(true);
    expect(view(game, 'a').standings).toHaveLength(3);
    expect(game.isFinished()).toBe(true);
    expect(clock.pending()).toBe(0);
  });

  it('tells wrong and close guesses apart and never leaks the close text', () => {
    const { clock, game } = setup();
    allDraw(game, ['a', 'b', 'c']);
    const word = wordOf(game);
    const [g1] = guessers(game, ['a', 'b', 'c']) as [string, string];
    expect(guess(game, g1, 'совсем не то')).toEqual({ ok: true });
    expect(view(game, g1).lastResult).toMatchObject({ kind: 'wrong', n: 1 });
    clock.advance(400);
    expect(guess(game, g1, word + 'ввв')).toEqual({ ok: true });
    expect(view(game, g1).lastResult).toMatchObject({ kind: 'close', n: 2 });
    const feed = host(game).feed;
    expect(feed).toEqual([
      { playerId: g1, text: 'совсем не то', close: false },
      { playerId: g1, text: null, close: true },
    ]);
    expect(JSON.stringify(host(game))).not.toContain(word + 'ввв');
    expect(JSON.stringify(view(game, g1))).not.toContain(word);
    for (const id of ['a', 'b', 'c']) if (id !== g1) expect(JSON.stringify(view(game, id))).not.toContain('"kind":"close"');
  });

  it('never shows correct guesses as text', () => {
    const { game } = setup();
    allDraw(game, ['a', 'b', 'c']);
    const word = wordOf(game);
    const g1 = guessers(game, ['a', 'b', 'c'])[0] as string;
    guess(game, g1, `  ${word.toUpperCase()}!`);
    expect(host(game).feed).toEqual([]);
    expect(JSON.stringify(host(game))).not.toContain(word);
    expect(guess(game, g1, word)).toEqual({ ok: false, error: 'already_answered' });
  });

  it('rejects the artist, empty-after-normalising guesses and enforces the rate and count limits', () => {
    const { clock, game } = setup();
    allDraw(game, ['a', 'b', 'c']);
    const art = artist(game);
    const g1 = guessers(game, ['a', 'b', 'c'])[0] as string;
    expect(guess(game, art, 'кот')).toEqual({ ok: false, error: 'not_allowed' });
    expect(guess(game, g1, '?!')).toEqual({ ok: false, error: 'bad_input' });
    expect(guess(game, g1, 'раз')).toEqual({ ok: true });
    expect(guess(game, g1, 'два')).toEqual({ ok: false, error: 'too_fast' });
    clock.advance(399);
    expect(guess(game, g1, 'два')).toEqual({ ok: false, error: 'too_fast' });
    clock.advance(1);
    expect(guess(game, g1, 'два')).toEqual({ ok: true });
    // Another player's rate is independent.
    const g2 = guessers(game, ['a', 'b', 'c'])[1] as string;
    expect(guess(game, g2, 'раз')).toEqual({ ok: true });
    // 30 guesses per drawing: 2 done so far; time moves 400 ms per guess, so stay inside the 30 s round.
    for (let i = 2; i < 30; i++) {
      clock.advance(400);
      expect(guess(game, g1, `мимо${i}`)).toEqual({ ok: true });
    }
    clock.advance(400);
    expect(guess(game, g1, 'ещё')).toEqual({ ok: false, error: 'too_fast' });
    expect(host(game).feed.length).toBeLessThanOrEqual(8);
  });

  it('rejects late guesses once the phase is over', () => {
    const { clock, game } = setup();
    allDraw(game, ['a', 'b', 'c']);
    clock.advance(30_000);
    expect(guess(game, guessersOf(game), 'кот')).toEqual({ ok: false, error: 'wrong_phase' });
  });
});

function wordOf2(g: DrawGame, art: string) {
  // During reveal the artist's view no longer holds the word; the reveal itself does.
  return host(g).reveal?.word ?? view(g, art).myWord;
}

function guessersOf(g: DrawGame) {
  return ['a', 'b', 'c'].find((id) => id !== host(g).artistId) as string;
}

describe('draw pause and rooms', () => {
  it('freezes the timer while paused and rejects input', () => {
    const { clock, game } = setup();
    clock.advance(10_000);
    game.pause();
    clock.advance(60_000);
    expect(host(game)).toMatchObject({ phase: 'draw', remainingMs: 65_000 });
    expect(draw(game, 'a')).toEqual({ ok: false, error: 'paused' });
    game.resume();
    clock.advance(64_999);
    expect(host(game).phase).toBe('draw');
    clock.advance(1);
    expect(host(game).phase).toBe('final');
  });

  it('freezes the guess timer too', () => {
    const { clock, game } = setup();
    allDraw(game, ['a', 'b', 'c']);
    clock.advance(5_000);
    game.pause();
    clock.advance(100_000);
    expect(guess(game, guessersOf(game), 'кот')).toEqual({ ok: false, error: 'paused' });
    game.resume();
    clock.advance(25_000);
    expect(host(game).phase).toBe('reveal');
  });

  it('does not repeat words within a room until the pool is exhausted', () => {
    const memory: Record<string, unknown> = {};
    const seen = new Set<string>();
    // 22 words: a 3-player game uses 6 (word + spare each), so 3 games use 18 distinct ones.
    for (let i = 0; i < 3; i++) {
      const { game } = setup(3, memory, fakeWords(22), i + 1);
      for (const id of ['a', 'b', 'c']) {
        const w = view(game, id).myWord as string;
        expect(seen.has(w)).toBe(false);
        seen.add(w);
      }
      game.dispose();
    }
    const { game } = setup(3, memory, fakeWords(22), 9); // pool nearly exhausted: still works
    expect(view(game, 'a').myWord).toBeTruthy();
  });

  it('lists the right scores and disposes cleanly', () => {
    const { clock, game } = setup();
    expect(game.scores()).toEqual({ a: 0, b: 0, c: 0 });
    game.dispose();
    expect(clock.pending()).toBe(0);
  });
});
