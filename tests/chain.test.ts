import { describe, expect, it } from 'vitest';
import { createChainGame } from '../server/games/chain';
import type { Game } from '../server/games/types';
import type { ChainHostView, ChainPlayerView, DrawStroke } from '../shared/protocol';
import { CHAIN_OPTS, FakeClock, P, fakePrompts, makeCtx } from './helpers';

type ChainGame = Game<ChainHostView, ChainPlayerView>;

const IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];

function setup(n = 4, { prompts = fakePrompts(40), seed = 1 } = {}) {
  const clock = new FakeClock();
  const list = IDS.slice(0, n).map((id) => P(id));
  const { ctx, changes } = makeCtx(clock, list, {}, seed);
  const game = createChainGame(ctx, CHAIN_OPTS(prompts));
  game.start();
  const ids = list.map((p) => p.id);
  return { clock, game, list, ids, changes };
}

const host = (g: ChainGame) => g.hostView();
const view = (g: ChainGame, id: string) => g.playerView(id);
const step = (g: ChainGame) => host(g).index;
const write = (g: ChainGame, id: string, text: string, at = step(g)) => g.handleInput(id, { type: 'text', step: at, text });
const like = (g: ChainGame, id: string, entry: number) => g.handleInput(id, { type: 'like', entry });
/** A stroke whose first coordinate identifies it. */
const stroke = (x: number): DrawStroke => ({ c: 0, w: 1, p: [x, 7, x + 1, 8] });
const op = (g: ChainGame, id: string, x: number, seq = view(g, id).lastSeq + 1, at = step(g)) =>
  g.handleInput(id, { type: 'op', step: at, seq, op: { kind: 'stroke', stroke: stroke(x) } });
const done = (g: ChainGame, id: string, value = true) => g.handleInput(id, { type: 'done', step: step(g), done: value });
const score = (g: ChainGame, id: string) => host(g).standings.find((s) => s.id === id)!.score;

const mark = (id: string, at: number) => `фраза ${id} шаг ${at}`;
const strokeX = (ids: string[], id: string, at: number) => 100 * at + ids.indexOf(id);

/** Everyone listed does the current step. */
function act(g: ChainGame, ids: string[], who: string[] = ids, text: (id: string, at: number) => string = mark) {
  const at = step(g);
  const drawing = host(g).phase === 'draw';
  for (const id of who) {
    if (drawing) {
      expect(op(g, id, strokeX(ids, id, at))).toEqual({ ok: true });
      expect(done(g, id)).toEqual({ ok: true });
    } else expect(write(g, id, text(id, at))).toEqual({ ok: true });
  }
}

function toShow(clock: FakeClock, g: ChainGame, ids: string[], text?: (id: string, at: number) => string) {
  while (host(g).phase !== 'show') {
    const before = step(g);
    act(g, ids, ids, text);
    if (step(g) === before && host(g).phase !== 'show') clock.advance(75_000);
  }
}

/** Advances the show until the chain on the screen is complete. */
function reveal(clock: FakeClock, g: ChainGame) {
  while (host(g).chain!.entries.length < host(g).chain!.length) clock.advance(100);
}

describe('chain steps', () => {
  it('has min(5, players) steps, alternating text and drawing, and nobody meets a chain twice', () => {
    for (const [players, total] of [
      [3, 3],
      [4, 4],
      [5, 5],
      [8, 5],
    ] as const) {
      const { clock, game, ids } = setup(players);
      for (let at = 1; at <= total; at++) {
        const drawing = at % 2 === 0;
        expect(host(game)).toMatchObject({ phase: drawing ? 'draw' : 'write', index: at, total, durationMs: drawing ? 75_000 : 45_000 });
        act(game, ids);
      }
      const chains: string[][] = [];
      for (let c = 1; c <= players; c++) {
        expect(host(game)).toMatchObject({ phase: 'show', index: c, total: players });
        reveal(clock, game);
        chains.push(host(game).chain!.entries.map((e) => e.authorId));
        clock.advance(9_000);
      }
      for (const authors of chains) expect(new Set(authors).size).toBe(total);
      for (let at = 0; at < total; at++) expect(new Set(chains.map((c) => c[at])).size).toBe(players);
      expect(host(game).phase).toBe('final');
      expect(game.isFinished()).toBe(true);
      expect(clock.pending()).toBe(0);
    }
  });

  it('shows a player only the source and the work of their own, and the host who is ready', () => {
    const { game, ids } = setup(5);
    act(game, ids, ids.slice(0, 4));
    expect(host(game)).toMatchObject({ ready: ['a', 'b', 'c', 'd'], chain: null });
    expect(JSON.stringify(host(game))).not.toContain('фраза');
    for (const id of ids) {
      const json = JSON.stringify(view(game, id));
      for (const other of ids.filter((x) => x !== id)) expect(json).not.toContain(mark(other, 1));
    }
    act(game, ids, ['e']);

    // Drawing step: each gets exactly one phrase, all different, none their own.
    const sources = ids.map((id) => (view(game, id).source as { text: string }).text);
    expect(new Set(sources).size).toBe(5);
    ids.forEach((id, i) => expect(sources[i]).not.toBe(mark(id, 1)));
    ids.slice(0, 4).forEach((id) => op(game, id, strokeX(ids, id, 2)));
    expect(JSON.stringify(host(game))).not.toContain('"p":');
    for (const id of ids) {
      const json = JSON.stringify(view(game, id));
      for (const other of ids.filter((x) => x !== id)) expect(json).not.toContain(`[${strokeX(ids, other, 2)},7`);
    }
    op(game, 'e', strokeX(ids, 'e', 2));
    for (const id of ids) done(game, id);
    const drawn = ids.map((id) => (view(game, id).source as { strokes: DrawStroke[] }).strokes[0]!.p[0]);
    expect(new Set(drawn).size).toBe(5);
    ids.forEach((id, i) => expect(drawn[i]).not.toBe(strokeX(ids, id, 2)));
  });

  it('keeps the drawing for a reconnect, acknowledges retries and refuses ops of another step', () => {
    const { game, ids, changes } = setup(3);
    expect(op(game, 'a', 1, 1, 1)).toEqual({ ok: false, error: 'wrong_phase' });
    act(game, ids);
    const before = changes.n;
    expect(op(game, 'a', 1)).toEqual({ ok: true });
    expect(op(game, 'a', 2)).toEqual({ ok: true });
    expect(op(game, 'a', 2, 2)).toEqual({ ok: true });
    expect(op(game, 'a', 3, 4)).toEqual({ ok: false, error: 'bad_input' });
    expect(changes.n).toBe(before);
    expect(view(game, 'a')).toMatchObject({ lastSeq: 2, done: false, strokes: [stroke(1), stroke(2)] });
    expect(op(game, 'a', 3, 1, 1)).toEqual({ ok: false, error: 'wrong_phase' });
    expect(write(game, 'a', 'рано')).toEqual({ ok: false, error: 'wrong_phase' });
    act(game, ids);
    // A late retry from the drawing step.
    expect(op(game, 'a', 9, 3, 2)).toEqual({ ok: false, error: 'wrong_phase' });
    expect(write(game, 'a', 'поздно', 1)).toEqual({ ok: false, error: 'wrong_phase' });
    expect(write(game, 'a', 'я'.repeat(61))).toEqual({ ok: false, error: 'bad_input' });
    expect(write(game, 'a', 'вовремя')).toEqual({ ok: true });
    expect(write(game, 'a', 'ещё раз')).toEqual({ ok: false, error: 'already_answered' });
    expect(view(game, 'a').myText).toBe('вовремя');
  });

  it('starts a silent chain with an idea and passes over missed entries', () => {
    const { clock, game, ids } = setup(5);
    const ideas = new Map(ids.map((id) => [id, view(game, id).ideas]));
    for (const list of ideas.values()) expect(new Set(list).size).toBe(3);
    act(game, ids, ['b', 'c', 'd', 'e']);
    clock.advance(45_000);
    // Someone got a's ready idea.
    expect(ids.map((id) => (view(game, id).source as { text: string }).text)).toContain(ideas.get('a')![0]);
    expect(view(game, 'a').ideas).toEqual([]);
    clock.advance(75_000); // nobody draws: everyone retells a text
    expect(host(game).phase).toBe('write');
    for (const id of ids) expect(view(game, id).source!.kind).toBe('text');
    clock.advance(45_000); // nobody writes
    for (const id of ids) expect(view(game, id).source!.kind).toBe('text');
    act(game, ids); // draw
    clock.advance(45_000); // nobody describes: nothing left but the show
    expect(host(game).phase).toBe('show');
    reveal(clock, game);
    expect(host(game).chain!.entries.map((e) => e.kind)).toEqual(['text', 'missed', 'missed', 'drawing', 'missed']);
  });

  it('hands over a drawing to redraw after a missed description', () => {
    const { clock, game, ids } = setup(4);
    act(game, ids);
    act(game, ids);
    clock.advance(45_000);
    expect(host(game).phase).toBe('draw');
    for (const id of ids) expect(view(game, id).source!.kind).toBe('drawing');
  });

  it('ignores disconnected players for the early end and offers ideas from a tiny pool', () => {
    const { game, list, ids } = setup(4, { prompts: fakePrompts(2) });
    for (const id of ids) expect(new Set(view(game, id).ideas).size).toBe(2);
    act(game, ids, ['a', 'b', 'c']);
    expect(step(game)).toBe(1);
    list[3] = P('d', false);
    game.onPlayerConnectionChange();
    expect(step(game)).toBe(2);
  });

  it('keeps a paused step frozen', () => {
    const { clock, game } = setup(3);
    clock.advance(10_000);
    game.pause();
    expect(write(game, 'a', 'x')).toEqual({ ok: false, error: 'paused' });
    clock.advance(100_000);
    expect(host(game)).toMatchObject({ phase: 'write', index: 1, remainingMs: 35_000 });
    game.resume();
    clock.advance(35_000);
    expect(host(game)).toMatchObject({ phase: 'draw', index: 2 });
  });
});

describe('chain show and likes', () => {
  it('reveals entries one at a time with their durations', () => {
    const { clock, game, ids } = setup(3);
    act(game, ids);
    act(game, ids);
    clock.advance(45_000); // the last description is missed
    const entries = () => host(game).chain!.entries;
    expect(entries()).toHaveLength(1);
    expect(host(game).chain!.length).toBe(3);
    for (const id of ids) expect(view(game, id).chain!.entries).toHaveLength(1);
    clock.advance(3_999);
    expect(entries()).toHaveLength(1);
    clock.advance(1);
    expect(entries().map((e) => e.kind)).toEqual(['text', 'drawing']);
    expect(entries()[1]!.strokes).toHaveLength(1);
    for (const id of ids) expect(JSON.stringify(view(game, id))).not.toContain('"p":');
    game.pause();
    expect(like(game, 'a', 0)).toEqual({ ok: false, error: 'paused' });
    clock.advance(60_000);
    expect(entries()).toHaveLength(2);
    game.resume();
    clock.advance(6_000);
    expect(entries()).toHaveLength(3);
    clock.advance(8_999);
    expect(host(game).index).toBe(1);
    clock.advance(1);
    expect(host(game).index).toBe(2);
    expect(entries()).toHaveLength(1);
  });

  it('gives each player two likes per chain, not for their own entries', () => {
    const { clock, game, ids } = setup(5);
    toShow(clock, game, ids);
    const author = () => host(game).chain!.entries.map((e) => e.authorId);
    const [first] = author();
    const fan = ids.find((id) => id !== first)!;
    expect(like(game, first!, 0)).toEqual({ ok: false, error: 'own_answer' });
    expect(like(game, fan, 1)).toEqual({ ok: false, error: 'bad_input' });
    expect(like(game, fan, 0)).toEqual({ ok: true });
    expect(like(game, fan, 0)).toEqual({ ok: false, error: 'already_answered' });
    expect(score(game, first!)).toBe(100);
    expect(host(game).chain!.entries[0]!.likes).toBe(1);
    expect(view(game, fan)).toMatchObject({ likesLeft: 1 });
    expect(view(game, fan).chain!.entries[0]).toMatchObject({ liked: true, mine: false });
    reveal(clock, game);
    const open = author().flatMap((a, i) => (a !== fan && i > 0 ? [i] : []));
    expect(like(game, fan, open[0]!)).toEqual({ ok: true });
    expect(like(game, fan, open[1]!)).toEqual({ ok: false, error: 'no_likes_left' });
    clock.advance(9_000);
    expect(view(game, fan)).toMatchObject({ likesLeft: 2 });
  });

  it('cannot like a ready idea or a missed entry', () => {
    const { clock, game } = setup(3);
    clock.advance(45_000 + 75_000 + 45_000);
    reveal(clock, game);
    const fan = host(game).chain!.entries[0]!.authorId === 'a' ? 'b' : 'a';
    expect(like(game, fan, 0)).toEqual({ ok: false, error: 'not_allowed' });
    expect(like(game, fan, 1)).toEqual({ ok: false, error: 'not_allowed' });
  });

  it('ends the last stay early once everyone is through, but not before 3 s', () => {
    const { clock, game, ids } = setup(3);
    toShow(clock, game, ids);
    reveal(clock, game);
    const authors = host(game).chain!.entries.map((e) => e.authorId);
    clock.advance(5_000);
    for (const id of ids) authors.forEach((a, i) => a !== id && like(game, id, i));
    // Nothing is left to like, and the entry has been there long enough.
    expect(host(game)).toMatchObject({ index: 2 });
    reveal(clock, game);
    const next = host(game).chain!.entries.map((e) => e.authorId);
    for (const id of ids) next.forEach((a, i) => a !== id && like(game, id, i));
    expect(host(game).index).toBe(2);
    clock.advance(2_800);
    expect(host(game).index).toBe(2);
    clock.advance(200);
    expect(host(game).index).toBe(3);
  });

  it('keeps a chain without anything to like for 3 s and says that nobody did anything', () => {
    const { clock, game, ids } = setup(3);
    clock.advance(45_000 + 75_000 + 45_000);
    reveal(clock, game);
    clock.advance(2_900);
    expect(host(game).index).toBe(1);
    clock.advance(100);
    expect(host(game).index).toBe(2);
    clock.advance(60_000);
    expect(host(game)).toMatchObject({ phase: 'final', nothing: true });
    expect(ids.map((id) => score(game, id))).toEqual([0, 0, 0]);
    expect(view(game, 'a').nothing).toBe(true);
  });

  it('pays every author when the phone works', () => {
    const { clock, game, ids } = setup(3);
    toShow(clock, game, ids, (_, at) => (at === 1 ? 'Кот проводит совещание' : 'кот проводит савещание!'));
    expect(host(game).chain!.works).toBe(false);
    reveal(clock, game);
    expect(host(game).chain!.works).toBe(true);
    expect(view(game, 'a').chain!.works).toBe(true);
    expect(ids.map((id) => score(game, id))).toEqual([100, 100, 100]);
  });

  it('does not count a different phrase, or a match without a drawing between', () => {
    const different = setup(3);
    toShow(different.clock, different.game, different.ids, (_, at) => (at === 1 ? 'слон на велосипеде' : 'бабушка варит суп'));
    reveal(different.clock, different.game);
    expect(different.game.hostView().chain!.works).toBe(false);

    const { clock, game, ids } = setup(3);
    act(game, ids, ids, () => 'одно и то же');
    clock.advance(75_000);
    act(game, ids, ids, () => 'одно и то же');
    reveal(clock, game);
    expect(host(game).chain!.works).toBe(false);
  });
});
