import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadPrompts, promptsSchema } from '../server/games/funny';
import type { Game } from '../server/games/types';
import { createWhoGame } from '../server/games/who';
import type { WhoHostView, WhoPlayerView } from '../shared/protocol';
import { FakeClock, P, WHO_OPTS, fakePrompts, makeCtx } from './helpers';

type WhoGame = Game<WhoHostView, WhoPlayerView>;

const IDS = ['a', 'b', 'c', 'd', 'e', 'f'];

function setup(n = 4, rounds = 10) {
  const clock = new FakeClock();
  const list = IDS.slice(0, n).map((id) => P(id));
  const { ctx } = makeCtx(clock, list);
  const game = createWhoGame(ctx, WHO_OPTS(fakePrompts(20), rounds));
  game.start();
  return { clock, game, list };
}

const host = (g: WhoGame) => g.hostView();
const view = (g: WhoGame, id: string) => g.playerView(id);
const vote = (g: WhoGame, voter: string, target: string) => g.handleInput(voter, { type: 'vote', playerId: target });
/** `votes` is a string of "voter>target" pairs, e.g. "ab bb". */
const votes = (g: WhoGame, pairs: string) => {
  for (const [voter, target] of pairs.split(' ')) expect(vote(g, voter!, target!)).toEqual({ ok: true });
};
const scores = (g: WhoGame) => g.scores();
/** From a reveal to the next vote phase (or the final). */
const next = (g: WhoGame, clock: FakeClock) => {
  clock.advance(7_000);
  if (host(g).phase === 'scoreboard') clock.advance(5_000);
};
/** Lets the vote time run out, so partial votes are revealed. */
const timeout = (clock: FakeClock) => clock.advance(20_000);

describe('who phases', () => {
  it('plays 10 rounds with a scoreboard after round 5 only and goes to final from the last reveal', () => {
    const { clock, game } = setup();
    const seen: string[] = [];
    const prompts = new Set<string>();
    for (let i = 1; i <= 10; i++) {
      expect(host(game)).toMatchObject({ phase: 'vote', index: i, total: 10, durationMs: 20_000, remainingMs: 20_000 });
      prompts.add(host(game).prompt!);
      clock.advance(19_999);
      expect(host(game).phase).toBe('vote');
      clock.advance(1);
      expect(host(game)).toMatchObject({ phase: 'reveal', durationMs: 7_000 });
      clock.advance(7_000);
      seen.push(host(game).phase);
      if (host(game).phase === 'scoreboard') {
        expect(host(game)).toMatchObject({ durationMs: 5_000, index: 5, prompt: null });
        clock.advance(5_000);
      }
    }
    expect(seen).toEqual(['vote', 'vote', 'vote', 'vote', 'scoreboard', 'vote', 'vote', 'vote', 'vote', 'final']);
    expect(prompts.size).toBe(10);
    expect(game.isFinished()).toBe(true);
    expect(host(game)).toMatchObject({ remainingMs: 0, prompt: null, titles: [] });
    expect(clock.pending()).toBe(0);
  });

  it('shows no scoreboard when round 5 is the last one', () => {
    const { clock, game } = setup(3, 5);
    for (let i = 0; i < 5; i++) {
      timeout(clock);
      clock.advance(7_000);
    }
    expect(host(game).phase).toBe('final');
  });

  it('ends the vote early once every connected player voted', () => {
    const { game, list } = setup();
    votes(game, 'aa ba ca');
    expect(host(game).phase).toBe('vote');
    list[3] = P('d', false);
    game.onPlayerConnectionChange();
    expect(host(game).phase).toBe('reveal');
  });

  it('keeps waiting for a connected player and when nobody is connected', () => {
    const { game, list } = setup(3);
    votes(game, 'aa ba');
    game.onPlayerConnectionChange();
    expect(host(game).phase).toBe('vote');
    list.splice(0, 3, P('a', false), P('b', false), P('c', false));
    game.onPlayerConnectionChange();
    expect(host(game).phase).toBe('vote');
  });

  it('keeps disconnected players as candidates, with their score', () => {
    const { clock, game, list } = setup();
    votes(game, 'ab bb ca da');
    next(game, clock);
    list[1] = P('b', false);
    votes(game, 'ab cb da');
    expect(host(game).reveal!.chosen).toEqual(['b']);
    expect(host(game).standings.find((s) => s.id === 'b')).toMatchObject({ connected: false, score: 100 });
  });

  it('pauses and resumes, rejecting input meanwhile', () => {
    const { clock, game } = setup();
    clock.advance(5_000);
    game.pause();
    expect(vote(game, 'a', 'b')).toEqual({ ok: false, error: 'paused' });
    clock.advance(60_000);
    expect(host(game)).toMatchObject({ phase: 'vote', remainingMs: 15_000 });
    game.resume();
    clock.advance(14_999);
    expect(host(game).phase).toBe('vote');
    clock.advance(1);
    expect(host(game).phase).toBe('reveal');
  });
});

describe('who scoring', () => {
  it('gives 100 to each voter of the chosen player and nothing for being chosen', () => {
    const { game } = setup();
    votes(game, 'ac bc ca da');
    expect(host(game).reveal).toMatchObject({ outcome: 'chosen', chosen: ['a', 'c'], points: 100 });
    expect(scores(game)).toEqual({ a: 100, b: 100, c: 100, d: 100 });
  });

  it('lists players by votes and omits those without any', () => {
    const { game } = setup();
    votes(game, 'ac bd cd dd');
    expect(host(game).reveal!.results).toEqual([
      { playerId: 'd', voterIds: ['b', 'c', 'd'] },
      { playerId: 'c', voterIds: ['a'] },
    ]);
    expect(host(game).reveal!.chosen).toEqual(['d']);
    expect(scores(game)).toEqual({ a: 0, b: 100, c: 100, d: 100 });
    expect(view(game, 'd').reveal).toEqual({ outcome: 'chosen', chosen: ['d'], votes: 3, gained: 100 });
    expect(view(game, 'a').reveal).toEqual({ outcome: 'chosen', chosen: ['d'], votes: 0, gained: 0 });
  });

  it('gives 200 when at least 3 votes all went to one player, also with a self vote', () => {
    const { game } = setup(3);
    votes(game, 'aa ba ca');
    expect(host(game).reveal).toMatchObject({ outcome: 'chosen', chosen: ['a'], points: 200 });
    expect(scores(game)).toEqual({ a: 200, b: 200, c: 200 });
  });

  it('gives only 100 for two votes on one player', () => {
    const { clock, game } = setup();
    votes(game, 'ab cb');
    timeout(clock);
    expect(host(game).reveal).toMatchObject({ outcome: 'chosen', chosen: ['b'], points: 100 });
    expect(scores(game)).toEqual({ a: 100, b: 0, c: 100, d: 0 });
  });

  it('chooses nobody when no player has two votes', () => {
    const { game } = setup();
    votes(game, 'aa bc cd db');
    expect(host(game).reveal).toMatchObject({ outcome: 'split', chosen: [], points: 0 });
    expect(host(game).reveal!.results).toHaveLength(4);
    expect(scores(game)).toEqual({ a: 0, b: 0, c: 0, d: 0 });
  });

  it('tells apart a round without any vote', () => {
    const { clock, game } = setup();
    timeout(clock);
    expect(host(game).reveal).toEqual({ outcome: 'nobody', chosen: [], results: [], points: 0 });
    expect(view(game, 'a').reveal).toEqual({ outcome: 'nobody', chosen: [], votes: 0, gained: 0 });
  });

  it('titles every chosen player with their best prompt, the first one on a tie', () => {
    const { clock, game } = setup();
    const first = host(game).prompt!;
    votes(game, 'aa ba cb db'); // a and b chosen with 2
    next(game, clock);
    const second = host(game).prompt!;
    votes(game, 'aa ba ca dc'); // a: 3
    next(game, clock);
    votes(game, 'aa ba ca dd'); // a: 3 again
    next(game, clock);
    votes(game, 'ac bd'); // nobody chosen
    timeout(clock);
    while (host(game).phase !== 'final') clock.advance(5_000);
    expect(host(game).titles).toEqual([
      { playerId: 'a', prompt: second, votes: 3 },
      { playerId: 'b', prompt: first, votes: 2 },
    ]);
    expect(view(game, 'b').title).toEqual({ playerId: 'b', prompt: first, votes: 2 });
    expect(view(game, 'c').title).toBeNull();
  });
});

describe('who input and secrecy', () => {
  it('validates the vote', () => {
    const { clock, game } = setup();
    for (const payload of [null, 'x', {}, { type: 'vote' }, { type: 'vote', playerId: 1 }, { type: 'vote', playerId: '' }, { type: 'vote', playerId: 'x'.repeat(100) }, { type: 'answer', text: 'a' }]) {
      expect(game.handleInput('a', payload)).toEqual({ ok: false, error: 'bad_input' });
    }
    expect(vote(game, 'a', 'zzz')).toEqual({ ok: false, error: 'bad_input' });
    expect(vote(game, 'zzz', 'a')).toEqual({ ok: false, error: 'not_allowed' });
    expect(vote(game, 'a', 'a')).toEqual({ ok: true });
    expect(vote(game, 'a', 'b')).toEqual({ ok: false, error: 'already_answered' });
    timeout(clock);
    expect(vote(game, 'b', 'a')).toEqual({ ok: false, error: 'wrong_phase' });
  });

  it('shows only who has voted to the host and only the own vote to a player', () => {
    const { game } = setup();
    const before = [view(game, 'c'), view(game, 'd')];
    votes(game, 'ba ad');
    const h = host(game);
    expect(h.voted).toEqual(['a', 'b']); // seat order, not the order of voting
    expect(h.reveal).toBeNull();
    expect(h.titles).toEqual([]);
    expect(h.standings.every((s) => s.score === 0)).toBe(true);
    expect(view(game, 'a').myVote).toBe('d');
    expect(view(game, 'b').myVote).toBe('a');
    // The view of someone who has not voted does not change at all when others vote.
    expect([view(game, 'c'), view(game, 'd')]).toEqual(before);
    for (const v of before) expect(JSON.stringify({ ...v, standings: [] })).not.toMatch(/"[abcd]"/);
    const own = JSON.stringify(view(game, 'a'));
    expect(own).not.toContain('"b"');
  });
});

describe('who content', () => {
  it.each(['ru', 'az'])('has a valid %s list of at least 10 prompts', (lang) => {
    const list = loadPrompts(path.resolve(import.meta.dirname, `../server/content/who.${lang}.json`));
    expect(list.length).toBeGreaterThanOrEqual(10);
    expect(promptsSchema.safeParse([...list, list[0]]).success).toBe(false);
    if (lang === 'az') expect(JSON.stringify(list)).not.toMatch(/[А-Яа-яЁё]/);
  });
});
