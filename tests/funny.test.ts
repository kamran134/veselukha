import { describe, expect, it } from 'vitest';
import { createFunnyGame, loadPrompts, promptSchema, promptsSchema } from '../server/games/funny';
import type { Game } from '../server/games/types';
import type { FunnyHostView, FunnyPlayerView } from '../shared/protocol';
import { FUNNY_OPTS, FakeClock, P, fakePrompts, makeCtx } from './helpers';

type FunnyGame = Game<FunnyHostView, FunnyPlayerView>;

const IDS = ['a', 'b', 'c', 'd', 'e', 'f'];
const players = (n: number) => IDS.slice(0, n).map((id) => P(id));

function setup(n = 3, rounds = 3, memory: Record<string, unknown> = {}, poolSize = 12, seed = 1) {
  const clock = new FakeClock();
  const list = players(n);
  const { ctx, changes } = makeCtx(clock, list, memory, seed);
  const game = createFunnyGame(ctx, FUNNY_OPTS(fakePrompts(poolSize), rounds));
  game.start();
  return { clock, game, list, changes };
}

const host = (g: FunnyGame) => g.hostView();
const view = (g: FunnyGame, id: string) => g.playerView(id);
const write = (g: FunnyGame, id: string, text = `ans-${id}`) => g.handleInput(id, { type: 'answer', text });
const vote = (g: FunnyGame, id: string, ...ids: number[]) => g.handleInput(id, { type: 'vote', ids });
/** Public id of the answer written by `author` (texts are `ans-<id>` by default). */
const idOf = (g: FunnyGame, author: string) => host(g).answers.find((a) => a.text === `ans-${author}`)!.id;
const score = (g: FunnyGame, id: string) => host(g).standings.find((s) => s.id === id)!.score;

function allWrite(g: FunnyGame, ids: string[]) {
  for (const id of ids) write(g, id);
}

describe('funny phases', () => {
  it('runs write -> vote -> reveal -> scoreboard -> next round and goes from the last reveal to final', () => {
    const { clock, game } = setup(3, 2);
    expect(host(game)).toMatchObject({ phase: 'write', index: 1, total: 2, durationMs: 60_000, remainingMs: 60_000 });
    clock.advance(59_999);
    expect(host(game).phase).toBe('write');
    write(game, 'a');
    clock.advance(1);
    expect(host(game)).toMatchObject({ phase: 'reveal' }); // only one answer: vote is skipped
    expect(host(game).durationMs).toBe(10_000);
    clock.advance(10_000);
    expect(host(game).phase).toBe('scoreboard');
    clock.advance(5_000);
    expect(host(game)).toMatchObject({ phase: 'write', index: 2 });
    allWrite(game, ['a', 'b', 'c']);
    expect(host(game)).toMatchObject({ phase: 'vote', durationMs: 30_000 });
    clock.advance(30_000);
    expect(host(game).phase).toBe('reveal');
    clock.advance(10_000);
    expect(host(game).phase).toBe('final');
    expect(game.isFinished()).toBe(true);
    expect(host(game).remainingMs).toBe(0);
    expect(clock.pending()).toBe(0);
  });

  it('ends write early once every connected player submitted, ignoring disconnected ones', () => {
    const { game, list } = setup();
    list[2] = P('c', false);
    game.onPlayerConnectionChange();
    write(game, 'a');
    expect(host(game).phase).toBe('write');
    write(game, 'b');
    expect(host(game).phase).toBe('vote');
  });

  it('ends write early when the last missing player disconnects', () => {
    const { game, list } = setup();
    write(game, 'a');
    write(game, 'b');
    expect(host(game).phase).toBe('write');
    list[2] = P('c', false);
    game.onPlayerConnectionChange();
    expect(host(game).phase).toBe('vote');
    expect(host(game).answers.map((a) => a.text).sort()).toEqual(['ans-a', 'ans-b']);
  });

  it('ends vote early once every connected player voted, and counts votes of players who then disconnect', () => {
    const { game, list } = setup();
    allWrite(game, ['a', 'b', 'c']);
    expect(vote(game, 'a', idOf(game, 'b'))).toEqual({ ok: true });
    expect(vote(game, 'b', idOf(game, 'c'))).toEqual({ ok: true });
    expect(host(game).phase).toBe('vote');
    list[2] = P('c', false); // c never votes but is gone
    game.onPlayerConnectionChange();
    expect(host(game).phase).toBe('reveal');
    expect(score(game, 'b')).toBe(200);
    expect(score(game, 'c')).toBe(200);
  });

  it('keeps waiting in write for a connected player who has not submitted', () => {
    const { game } = setup();
    write(game, 'a');
    write(game, 'b');
    game.onPlayerConnectionChange();
    expect(host(game).phase).toBe('write');
  });

  it('lets a player without an answer vote', () => {
    const { clock, game } = setup();
    write(game, 'a');
    write(game, 'b');
    clock.advance(60_000);
    expect(host(game).phase).toBe('vote');
    expect(vote(game, 'c', idOf(game, 'a'))).toEqual({ ok: true });
    expect(view(game, 'c').answers.every((a) => !a.mine)).toBe(true);
  });
});

describe('funny scoring', () => {
  it('gives 100 per vote plus 100 to the answer with the most votes', () => {
    const { game } = setup();
    allWrite(game, ['a', 'b', 'c']);
    vote(game, 'a', idOf(game, 'b'));
    vote(game, 'c', idOf(game, 'b'));
    vote(game, 'b', idOf(game, 'a'));
    const h = host(game);
    expect(h.phase).toBe('reveal');
    expect(h.standings.map((s) => [s.id, s.score])).toEqual([
      ['b', 300],
      ['a', 100],
      ['c', 0],
    ]);
    const rev = h.reveal!;
    expect(rev.nobody).toBe(false);
    expect(rev.answers.map((a) => [a.authorId, a.voterIds.sort(), a.points, a.top])).toEqual([
      ['b', ['a', 'c'], 300, true],
      ['a', ['b'], 100, false],
      ['c', [], 0, false],
    ]);
    expect(view(game, 'b').reveal).toEqual({ nobody: false, gained: 300, mine: { text: 'ans-b', votes: 2, points: 300, top: true } });
    expect(view(game, 'c').reveal!.mine).toEqual({ text: 'ans-c', votes: 0, points: 0, top: false });
  });

  it('gives every tied top answer the bonus, but nothing for zero votes', () => {
    const { game } = setup(4);
    allWrite(game, ['a', 'b', 'c', 'd']);
    vote(game, 'a', idOf(game, 'b'));
    vote(game, 'b', idOf(game, 'a'));
    vote(game, 'c', idOf(game, 'a'));
    vote(game, 'd', idOf(game, 'b'));
    expect(host(game).phase).toBe('reveal');
    expect(score(game, 'a')).toBe(300);
    expect(score(game, 'b')).toBe(300);
    expect(score(game, 'c')).toBe(0);
    expect(score(game, 'd')).toBe(0);
    const places = Object.fromEntries(host(game).standings.map((s) => [s.id, s.place]));
    expect(places).toEqual({ a: 1, b: 1, c: 3, d: 3 });
  });

  it('doubles everything in the last round, including the flat 100', () => {
    const { clock, game } = setup(3, 2);
    expect(host(game).doubled).toBe(false);
    allWrite(game, ['a', 'b', 'c']);
    clock.advance(30_000); // nobody votes
    clock.advance(10_000);
    clock.advance(5_000);
    expect(host(game)).toMatchObject({ phase: 'write', index: 2, doubled: true });
    allWrite(game, ['a', 'b', 'c']);
    vote(game, 'a', idOf(game, 'b'));
    vote(game, 'b', idOf(game, 'c'));
    vote(game, 'c', idOf(game, 'b'));
    expect(score(game, 'b')).toBe(600);
    expect(score(game, 'c')).toBe(200);
    expect(score(game, 'a')).toBe(0);
    expect(view(game, 'b').reveal!.gained).toBe(600);

    const single = setup(3, 1);
    expect(single.game.hostView().doubled).toBe(true);
    write(single.game, 'a');
    single.clock.advance(60_000);
    expect(single.game.hostView().standings.find((s) => s.id === 'a')!.score).toBe(200);
  });

  it('skips the vote for 0 answers and gives no points', () => {
    const { clock, game, changes } = setup();
    const before = changes.n;
    clock.advance(60_000);
    const h = host(game);
    expect(h).toMatchObject({ phase: 'reveal', answers: [] });
    expect(h.reveal).toEqual({ nobody: true, answers: [] });
    expect(h.standings.every((s) => s.score === 0)).toBe(true);
    expect(view(game, 'a').reveal).toEqual({ nobody: true, gained: 0, mine: null });
    expect(changes.n).toBeGreaterThan(before);
  });

  it('skips the vote for exactly 1 answer and gives the author a flat 100', () => {
    const { clock, game } = setup();
    write(game, 'b');
    clock.advance(60_000);
    expect(host(game).phase).toBe('reveal');
    expect(score(game, 'b')).toBe(100);
    expect(host(game).reveal!.answers).toEqual([{ id: 0, text: 'ans-b', authorId: 'b', voterIds: [], points: 100, top: true }]);
    expect(view(game, 'a').reveal).toEqual({ nobody: false, gained: 0, mine: null });
  });
});

describe('funny vote rules', () => {
  it('allows 1 vote with 2-4 answers and 2 votes with 5 or more', () => {
    const four = setup(4);
    allWrite(four.game, ['a', 'b', 'c', 'd']);
    expect(host(four.game).votesAllowed).toBe(1);
    expect(view(four.game, 'a').votesAllowed).toBe(1);
    expect(vote(four.game, 'a', idOf(four.game, 'b'), idOf(four.game, 'c'))).toEqual({ ok: false, error: 'too_many_votes' });
    expect(vote(four.game, 'a', idOf(four.game, 'b'))).toEqual({ ok: true });

    const five = setup(5);
    allWrite(five.game, ['a', 'b', 'c', 'd', 'e']);
    expect(host(five.game).votesAllowed).toBe(2);
    const [x, y, z] = ['b', 'c', 'd'].map((id) => idOf(five.game, id)) as [number, number, number];
    expect(vote(five.game, 'a', x, y, z)).toEqual({ ok: false, error: 'too_many_votes' });
    expect(vote(five.game, 'a', x, y)).toEqual({ ok: true });
    expect(vote(five.game, 'b', idOf(five.game, 'c'))).toEqual({ ok: true }); // fewer than allowed is fine
    expect(view(five.game, 'b').myVotes).toEqual([idOf(five.game, 'c')]);
  });

  it('rejects own answers, duplicates, bad ids, second votes and wrong phases', () => {
    const { game } = setup(5);
    expect(vote(game, 'a', 0)).toEqual({ ok: false, error: 'wrong_phase' });
    allWrite(game, ['a', 'b', 'c', 'd', 'e']);
    expect(write(game, 'a')).toEqual({ ok: false, error: 'wrong_phase' });
    const mine = idOf(game, 'a');
    const other = idOf(game, 'b');
    expect(vote(game, 'a', mine)).toEqual({ ok: false, error: 'own_answer' });
    expect(vote(game, 'a', other, mine)).toEqual({ ok: false, error: 'own_answer' });
    expect(vote(game, 'a', other, other)).toEqual({ ok: false, error: 'bad_input' });
    expect(vote(game, 'a', 5)).toEqual({ ok: false, error: 'bad_input' });
    expect(vote(game, 'a', -1)).toEqual({ ok: false, error: 'bad_input' });
    expect(vote(game, 'a', 1.5)).toEqual({ ok: false, error: 'bad_input' });
    expect(vote(game, 'a')).toEqual({ ok: false, error: 'bad_input' });
    expect(game.handleInput('a', { type: 'vote', ids: 'x' })).toEqual({ ok: false, error: 'bad_input' });
    expect(game.handleInput('nobody', { type: 'vote', ids: [other] })).toEqual({ ok: false, error: 'not_allowed' });
    expect(view(game, 'a').myVotes).toBeNull(); // nothing was recorded by the rejected attempts
    expect(vote(game, 'a', other)).toEqual({ ok: true });
    expect(vote(game, 'a', idOf(game, 'c'))).toEqual({ ok: false, error: 'already_answered' });
  });
});

describe('funny answer rules', () => {
  it('trims and collapses whitespace, and accepts 1 to 80 characters', () => {
    const { game } = setup();
    expect(write(game, 'a', '  привет \n\t  мир  ')).toEqual({ ok: true });
    expect(view(game, 'a').myAnswer).toBe('привет мир');
    expect(write(game, 'b', 'x'.repeat(80))).toEqual({ ok: true });
    expect(write(game, 'c', 'y'.repeat(80))).toEqual({ ok: true });
  });

  it('rejects empty, too long, control characters and non-strings', () => {
    const { game } = setup();
    for (const text of ['', '   \n ', 'x'.repeat(81), 'a\u0000b', 'a\u0007b', 'a\u007fb']) {
      expect(write(game, 'a', text), JSON.stringify(text)).toEqual({ ok: false, error: 'bad_input' });
    }
    for (const payload of [undefined, null, 5, 'x', {}, { type: 'answer' }, { type: 'answer', text: 5 }, { type: 'nope' }, { type: 'answer', text: 'x'.repeat(5000) }]) {
      expect(game.handleInput('a', payload)).toEqual({ ok: false, error: 'bad_input' });
    }
    expect(view(game, 'a').myAnswer).toBeNull();
  });

  it('counts an emoji as one character', () => {
    const { game } = setup();
    expect(write(game, 'a', '😂'.repeat(80))).toEqual({ ok: true });
    expect(write(game, 'b', '😂'.repeat(81))).toEqual({ ok: false, error: 'bad_input' });
  });

  it('accepts one answer per player, with no changes', () => {
    const { game } = setup();
    expect(write(game, 'a', 'one')).toEqual({ ok: true });
    expect(write(game, 'a', 'two')).toEqual({ ok: false, error: 'already_answered' });
    expect(view(game, 'a').myAnswer).toBe('one');
    expect(game.handleInput('stranger', { type: 'answer', text: 'x' })).toEqual({ ok: false, error: 'not_allowed' });
  });

  it('keeps submitted answers of players who disconnect', () => {
    const { clock, game, list } = setup();
    write(game, 'a');
    list[0] = P('a', false);
    game.onPlayerConnectionChange();
    write(game, 'b');
    clock.advance(60_000);
    expect(host(game).answers.map((a) => a.text).sort()).toEqual(['ans-a', 'ans-b']);
    expect(host(game).standings.find((s) => s.id === 'a')!.connected).toBe(false);
  });
});

describe('funny secrecy', () => {
  it('shows nobody else\'s answer during write, only the recipient\'s own', () => {
    const { game } = setup(4);
    write(game, 'a', 'секрет-a');
    write(game, 'b', 'секрет-b');
    const h = JSON.stringify(host(game));
    expect(h).not.toContain('секрет');
    expect(host(game).submitted).toEqual(['a', 'b']);
    const va = JSON.stringify(view(game, 'a'));
    expect(va).toContain('секрет-a');
    expect(va).not.toContain('секрет-b');
    const vc = JSON.stringify(view(game, 'c'));
    expect(vc).not.toContain('секрет');
    expect(view(game, 'c').myAnswer).toBeNull();
    expect(host(game).answers).toEqual([]);
    expect(view(game, 'a').answers).toEqual([]);
  });

  it('shows no authorship, votes or author-correlated ordering during vote', () => {
    const orders = new Set<string>();
    for (let seed = 1; seed <= 12; seed++) {
      const { game, list } = setup(5, 3, {}, 12, seed);
      allWrite(game, ['a', 'b', 'c', 'd', 'e']);
      vote(game, 'a', idOf(game, 'b'));
      const h = host(game);
      expect(h.phase).toBe('vote');
      expect(h.reveal).toBeNull();
      expect(h.submitted).toEqual([]);
      expect(h.voted).toEqual(['a']); // who voted, never for what
      expect(h.answers.map((a) => a.id)).toEqual([0, 1, 2, 3, 4]);
      for (const a of h.answers) expect(Object.keys(a).sort()).toEqual(['id', 'text']);
      const answersJson = JSON.stringify(h.answers);
      for (const p of list) {
        expect(answersJson).not.toContain(`"${p.id}"`);
        expect(answersJson).not.toContain(p.name);
      }
      expect(JSON.stringify(h)).not.toMatch(/authorId|voterIds|myVotes/);
      orders.add(h.answers.map((a) => a.text).join(','));

      for (const p of list) {
        const v = view(game, p.id);
        expect(v.answers.map((a) => a.mine)).toEqual(h.answers.map((a) => a.text === `ans-${p.id}`));
        expect(v.answers.filter((a) => a.mine)).toHaveLength(1);
        for (const a of v.answers) expect(Object.keys(a).sort()).toEqual(['id', 'mine', 'text']);
        expect(JSON.stringify(v)).not.toMatch(/authorId|voterIds|"voted"|"submitted"/);
        expect(v.reveal).toBeNull();
      }
      expect(view(game, 'a').myVotes).toEqual([idOf(game, 'b')]);
      expect(view(game, 'b').myVotes).toBeNull();
      expect(view(game, 'c').myVotes).toBeNull();
    }
    expect(orders.size).toBeGreaterThan(3); // the shuffle is not tied to submission order
  });

  it('reveals author, voters and points only in reveal', () => {
    const { game } = setup();
    allWrite(game, ['a', 'b', 'c']);
    expect(JSON.stringify(host(game))).not.toMatch(/authorId/);
    vote(game, 'a', idOf(game, 'b'));
    vote(game, 'b', idOf(game, 'a'));
    vote(game, 'c', idOf(game, 'a'));
    expect(JSON.stringify(host(game).reveal)).toContain('authorId');
  });
});

describe('funny pause and lifecycle', () => {
  it('freezes the timer and rejects input while paused, then resumes with the remaining time', () => {
    const { clock, game, changes } = setup();
    clock.advance(10_000);
    game.pause();
    clock.advance(500_000);
    expect(host(game)).toMatchObject({ phase: 'write', remainingMs: 50_000 });
    expect(write(game, 'a')).toEqual({ ok: false, error: 'paused' });
    const n = changes.n;
    game.resume();
    expect(changes.n).toBe(n + 1);
    expect(write(game, 'a')).toEqual({ ok: true });
    expect(write(game, 'b')).toEqual({ ok: true });
    clock.advance(49_999);
    expect(host(game).phase).toBe('write');
    clock.advance(1);
    expect(host(game).phase).toBe('vote');
  });

  it('keeps a phase armed during a pause frozen until resume', () => {
    const { clock, game } = setup();
    allWrite(game, ['a', 'b', 'c']);
    clock.advance(30_000); // vote ends, reveal armed
    game.pause();
    clock.advance(100_000);
    expect(host(game)).toMatchObject({ phase: 'reveal', remainingMs: 10_000 });
    game.resume();
    clock.advance(10_000);
    expect(host(game).phase).toBe('scoreboard');
  });

  it('does not end a phase early while paused', () => {
    const { game } = setup();
    write(game, 'a');
    write(game, 'b');
    game.pause();
    game.onPlayerConnectionChange();
    expect(host(game).phase).toBe('write');
  });

  it('dispose clears every timer', () => {
    const { clock, game } = setup();
    game.dispose();
    expect(clock.pending()).toBe(0);
  });

  it('does not repeat prompts within a room until the pool is exhausted', () => {
    const memory: Record<string, unknown> = {};
    const seen: string[] = [];
    for (let i = 0; i < 2; i++) {
      const { clock, game } = setup(3, 3, memory, 6, i + 1);
      for (let r = 0; r < 3; r++) {
        seen.push(host(game).prompt!);
        clock.advance(60_000 + 10_000 + 5_000); // nobody writes: write, reveal, scoreboard
      }
      expect(host(game).phase).toBe('final');
    }
    expect(seen).toHaveLength(6);
    expect(new Set(seen).size).toBe(6);
    const { game } = setup(3, 3, memory, 6, 9); // pool exhausted: a new cycle starts
    expect(host(game).total).toBe(3);
  });
});

describe('funny content', () => {
  const prompts = loadPrompts();

  it('has at least 40 prompts that satisfy the schema, with unique ids and texts', () => {
    expect(prompts.length).toBeGreaterThanOrEqual(40);
    expect(new Set(prompts.map((p) => p.id)).size).toBe(prompts.length);
    expect(new Set(prompts.map((p) => p.text.toLowerCase())).size).toBe(prompts.length);
  });

  it('rejects malformed content', () => {
    const ok = prompts[0]!;
    expect(promptSchema.safeParse({ id: 'x' }).success).toBe(false);
    expect(promptSchema.safeParse({ id: '', text: 'a' }).success).toBe(false);
    expect(promptsSchema.safeParse([ok, ok]).success).toBe(false);
    expect(promptsSchema.safeParse([ok, { id: 'other', text: ok.text }]).success).toBe(false);
  });
});
