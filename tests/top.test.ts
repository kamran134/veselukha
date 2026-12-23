import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Game, GamePlayer } from '../server/games/types';
import { REVERSE_POINTS, createTopGame, loadTopItems, topItemsSchema } from '../server/games/top';
import type { TopHostView, TopInput, TopPlayerView, TopTeamId } from '../shared/protocol';
import { FakeClock, P, TOP_OPTS, fakeTop, makeCtx } from './helpers';

type TopGame = Game<TopHostView, TopPlayerView>;

const IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];

function setup(n = 7, seed = 1) {
  const clock = new FakeClock();
  const list: GamePlayer[] = IDS.slice(0, n).map((id, i) => ({ ...P(id), vip: i === 0 }));
  const { ctx, changes } = makeCtx(clock, list, {}, seed);
  const game = createTopGame(ctx, TOP_OPTS(fakeTop(12)));
  game.start();
  const offline = (...ids: string[]) => {
    for (const id of ids) {
      const i = list.findIndex((p) => p.id === id);
      list[i] = { ...list[i]!, connected: false };
    }
  };
  return { clock, game, list, changes, offline };
}

type Setup = ReturnType<typeof setup>;

const host = (g: TopGame) => g.hostView();
const view = (g: TopGame, id: string) => g.playerView(id);
const mcId = (g: TopGame) => host(g).mcId;
const mc = (g: TopGame) => view(g, mcId(g)).mc!;
const teams = (g: TopGame) => host(g).teams;
const player = (g: TopGame, team: TopTeamId, i: number) => teams(g)[team].players[i % teams(g)[team].players.length]!;

/** An MC action with the revision the phone shows. */
function act(g: TopGame, input: Record<string, unknown> & { type: TopInput['type'] }) {
  return g.handleInput(mcId(g), input.type === 'pick' ? input : { ...input, rev: mc(g).rev });
}
function ok(g: TopGame, input: Record<string, unknown> & { type: TopInput['type'] }) {
  expect(act(g, input)).toEqual({ ok: true });
}
const next = (g: TopGame) => ok(g, { type: 'next' });
const open = (g: TopGame, line: number) => ok(g, { type: 'open', line });
const miss = (g: TopGame) => ok(g, { type: 'miss' });
const pick = (g: TopGame, question: number, line: number | null) => ok(g, { type: 'pick', question, line });
const buzz = (g: TopGame, id: string) => g.handleInput(id, { type: 'buzz' });
const press = (g: TopGame, team: TopTeamId) => expect(buzz(g, host(g).pair![team])).toEqual({ ok: true });
const points = [34, 24, 16, 11, 7, 4];
const scores = (g: TopGame) => [teams(g)[0].score, teams(g)[1].score];

/** From `setup` to the face-off of round 1, the question shown. */
function toFaceoff(g: TopGame) {
  next(g);
  next(g);
}
/** Wins the face-off with the top line for `team`. */
function takeControl(g: TopGame, team: TopTeamId) {
  press(g, team);
  open(g, 0);
}
/** Plays a board round won by `team` with all six lines. */
function winRound(g: TopGame, team: TopTeamId) {
  if (host(g).question === null) next(g);
  takeControl(g, team);
  for (let line = 1; line < 6; line++) open(g, line);
}
/** Rounds 1-3 to `roundEnd`; `winners[i]` takes round i. */
function playThree(g: TopGame, winners: TopTeamId[] = [0, 0, 0]) {
  next(g);
  winners.forEach((team, i) => {
    winRound(g, team);
    if (i < winners.length - 1) next(g);
  });
}
/** To `bigPick` (team 0 leads unless the winners say otherwise). */
function toBig(s: Setup, winners: TopTeamId[] = [0, 0, 0]) {
  const { game } = s;
  playThree(game, winners);
  next(game); // ready
  next(game); // confer
  next(game); // reverse
  miss(game);
  miss(game);
  next(game);
  expect(host(game).phase).toBe('bigPick');
}

describe('top setup', () => {
  it('makes the VIP the MC and splits the others into two even teams', () => {
    const { game } = setup();
    expect(mcId(game)).toBe('a');
    expect(teams(game).map((t) => t.players.length)).toEqual([3, 3]);
    expect([...teams(game)[0].players, ...teams(game)[1].players].sort()).toEqual(['b', 'c', 'd', 'e', 'f', 'g']);
    expect(view(game, 'a').myTeam).toBeNull();
    expect(view(game, 'a').mc).not.toBeNull();
    expect(view(game, 'b').mc).toBeNull();
    expect(host(game)).toMatchObject({ phase: 'setup', total: 5, question: null, lines: [] });
  });

  it('lets the MC move players, shuffle, undo and needs two per team', () => {
    const { game } = setup(5);
    const moved = player(game, 0, 0);
    ok(game, { type: 'move', playerId: moved });
    expect(teams(game).map((t) => t.players.length)).toEqual([1, 3]);
    expect(act(game, { type: 'next' })).toEqual({ ok: false, error: 'not_enough_players' });
    ok(game, { type: 'undo' });
    expect(teams(game)[0].players).toContain(moved);
    ok(game, { type: 'shuffle' });
    expect(teams(game).flatMap((t) => t.players).sort()).toEqual(['b', 'c', 'd', 'e']);
    expect(act(game, { type: 'move', playerId: 'a' })).toEqual({ ok: false, error: 'bad_input' });
  });

  it('hands the MC role over by swapping seats', () => {
    const { game } = setup();
    const taker = player(game, 1, 1);
    ok(game, { type: 'giveMc', playerId: taker });
    expect(mcId(game)).toBe(taker);
    expect(teams(game)[1].players[1]).toBe('a');
    expect(mc(game).canUndo).toBe(false);
    expect(act(game, { type: 'giveMc', playerId: taker })).toEqual({ ok: false, error: 'bad_input' });
  });

  it('refuses MC actions from others, unknown payloads and a stale revision', () => {
    const { game } = setup();
    expect(game.handleInput('b', { type: 'next', rev: mc(game).rev })).toEqual({ ok: false, error: 'not_allowed' });
    expect(game.handleInput('a', { type: 'open' })).toEqual({ ok: false, error: 'bad_input' });
    const rev = mc(game).rev;
    next(game);
    expect(game.handleInput('a', { type: 'next', rev })).toEqual({ ok: false, error: 'wrong_phase' });
  });
});

describe('top face-off', () => {
  it('shows the question on demand and then the buttons of one pair', () => {
    const { game } = setup();
    next(game);
    expect(host(game)).toMatchObject({ phase: 'faceoff', question: null, buzzOpen: false, pair: [player(game, 0, 0), player(game, 1, 0)] });
    expect(buzz(game, player(game, 0, 0))).toEqual({ ok: false, error: 'wrong_phase' });
    next(game);
    expect(host(game)).toMatchObject({ question: expect.stringMatching(/^вопрос\d+\?$/), buzzOpen: true });
    expect(view(game, player(game, 0, 0)).canBuzz).toBe(true);
    expect(view(game, player(game, 0, 1)).canBuzz).toBe(false);
    expect(buzz(game, player(game, 0, 1))).toEqual({ ok: false, error: 'not_allowed' });
    expect(buzz(game, mcId(game))).toEqual({ ok: false, error: 'not_allowed' });
    press(game, 1);
    expect(host(game)).toMatchObject({ active: 1, answererId: player(game, 1, 0), buzzOpen: false });
    expect(buzz(game, player(game, 0, 0))).toEqual({ ok: false, error: 'wrong_phase' });
  });

  it('gives control at once for the top line, and the turn starts after the face-off player', () => {
    const { game } = setup();
    toFaceoff(game);
    takeControl(game, 1);
    expect(host(game)).toMatchObject({ phase: 'play', active: 1, bank: 34, answererId: player(game, 1, 1), strikes: 0 });
  });

  it.each<[string, number | null, number | null, TopTeamId]>([
    ['the second is better', 3, 1, 1],
    ['the first stays better', 1, 3, 0],
    ['a line beats a miss', null, 5, 1],
    ['a miss does not beat a line', 5, null, 0],
  ])('%s', (_, first, second, winner) => {
    const { game } = setup();
    toFaceoff(game);
    press(game, 0);
    if (first === null) miss(game);
    else open(game, first);
    expect(host(game)).toMatchObject({ phase: 'faceoff', active: 1 });
    if (second === null) miss(game);
    else open(game, second);
    expect(host(game)).toMatchObject({ phase: 'play', active: winner, strikes: 0 });
    expect(host(game).bank).toBe((first === null ? 0 : points[first]!) + (second === null ? 0 : points[second]!));
  });

  it('goes to the next pair with live buttons when both miss', () => {
    const { game } = setup();
    toFaceoff(game);
    press(game, 0);
    miss(game);
    miss(game);
    expect(host(game)).toMatchObject({ phase: 'faceoff', active: null, buzzOpen: true, strikes: 0, pair: [player(game, 0, 1), player(game, 1, 1)] });
  });

  it('lets the MC give the word by hand, only to the pair', () => {
    const { game } = setup();
    toFaceoff(game);
    expect(act(game, { type: 'buzzFor', playerId: player(game, 0, 1) })).toEqual({ ok: false, error: 'bad_input' });
    expect(act(game, { type: 'open', line: 0 })).toEqual({ ok: false, error: 'wrong_phase' });
    ok(game, { type: 'buzzFor', playerId: player(game, 1, 0) });
    expect(host(game).active).toBe(1);
  });
});

describe('top play and steal', () => {
  const playing = () => {
    const s = setup();
    toFaceoff(s.game);
    takeControl(s.game, 0);
    return s;
  };

  it('passes the turn, counts strikes and refuses an open line', () => {
    const { game } = playing();
    expect(act(game, { type: 'open', line: 0 })).toEqual({ ok: false, error: 'bad_input' });
    open(game, 2);
    expect(host(game)).toMatchObject({ answererId: player(game, 0, 2), bank: 50 });
    miss(game);
    expect(host(game)).toMatchObject({ answererId: player(game, 0, 0), strikes: 1, fx: { kinds: ['miss'] } });
    miss(game);
    miss(game);
    expect(host(game)).toMatchObject({ phase: 'steal', active: 1, answererId: null, strikes: 3 });
  });

  it.each<[string, number | null, TopTeamId, number]>([
    ['a line on the board takes the whole bank', 1, 1, 58],
    ['a miss leaves the bank to the first team', null, 0, 34],
  ])('steal: %s', (_, line, winner, bank) => {
    const { game } = playing();
    for (let i = 0; i < 3; i++) miss(game);
    if (line === null) miss(game);
    else open(game, line);
    expect(host(game)).toMatchObject({ phase: 'roundEnd', award: { team: winner, points: bank }, bank: 0 });
    expect(teams(game)[winner].score).toBe(bank);
    expect(host(game).fx.kinds).toEqual([line === null ? 'miss' : 'open', 'bank']);
    expect(host(game).lines.filter((l) => l.late)).toHaveLength(line === null ? 5 : 4);
    expect(host(game).lines.every((l) => l.text !== null)).toBe(true);
  });

  it('gives the bank when all six lines are open and multiplies rounds 2 and 3', () => {
    const { game } = setup();
    playThree(game, [0, 1, 0]);
    expect(scores(game)).toEqual([96 + 96 * 3, 96 * 2]);
    expect(host(game)).toMatchObject({ round: 'triple', multiplier: 3 });
  });
});

describe('top reverse round', () => {
  const toReverse = (s: Setup, winners: TopTeamId[]) => {
    playThree(s.game, winners);
    next(s.game);
    expect(host(s.game)).toMatchObject({ phase: 'ready', question: null });
    expect(host(s.game).lines.map((l) => l.points)).toEqual([...REVERSE_POINTS]);
    next(s.game);
    expect(host(s.game)).toMatchObject({ phase: 'confer', remainingMs: 20_000 });
    s.clock.advance(20_000);
  };

  it('lets the trailing team answer first and gives points straight to the teams', () => {
    const s = setup();
    toReverse(s, [0, 0, 0]);
    const { game } = s;
    expect(host(game)).toMatchObject({ phase: 'reverse', active: 1, answererId: null });
    const before = scores(game);
    open(game, 5);
    expect(host(game).active).toBe(0);
    expect(act(game, { type: 'open', line: 5 })).toEqual({ ok: false, error: 'bad_input' });
    open(game, 0);
    expect(host(game)).toMatchObject({ phase: 'roundEnd', reverse: [15, 240], award: null });
    expect(scores(game)).toEqual([before[0]! + 15, before[1]! + 240]);
    expect(host(game).lines[5]!.team).toBe(1);
    expect(host(game).lines[0]!.team).toBe(0);
  });

  it('decides by lot when the scores are equal', () => {
    const first = new Set<number>();
    for (let seed = 1; seed <= 12; seed++) {
      const s = setup(7, seed);
      const { game } = s;
      // 96 x1 and x2 for team 0, 96 x3 for team 1: a tie.
      toReverse(s, [0, 0, 1]);
      expect(scores(game)).toEqual([288, 288]);
      first.add(host(game).active!);
    }
    expect([...first].sort()).toEqual([0, 1]);
  });
});

describe('top big game', () => {
  const toRun = (winners?: TopTeamId[]) => {
    const s = setup();
    toBig(s, winners);
    next(s.game);
    expect(host(s.game)).toMatchObject({ phase: 'run1', remainingMs: 30_000 });
    return s;
  };

  it('is played by the leading team with two chosen players', () => {
    const s = setup();
    toBig(s);
    const { game } = s;
    expect(host(game).big).toMatchObject({ team: 0, byLot: false, target: 200, sum: 0, won: null });
    const [a, b, c] = teams(game)[0].players as [string, string, string];
    expect(host(game).big!.players).toEqual([a, b]);
    expect(act(game, { type: 'finalists', first: c, second: c })).toEqual({ ok: false, error: 'bad_input' });
    expect(act(game, { type: 'finalists', first: c, second: player(game, 1, 0) })).toEqual({ ok: false, error: 'bad_input' });
    ok(game, { type: 'finalists', first: c, second: a });
    expect(host(game).big!.players).toEqual([c, a]);
  });

  it('runs both players, refuses a repeated answer and lets the MC correct', () => {
    const { game, clock } = toRun();
    const [first, second] = host(game).big!.players;
    expect(host(game).answererId).toBe(first);
    pick(game, 0, 0);
    ok(game, { type: 'goto', question: 2 });
    pick(game, 2, null);
    expect(mc(game).big!.current).toBe(3);
    expect(host(game).answered).toBe(2);
    pick(game, 3, 1);
    pick(game, 4, 0);
    pick(game, 1, 0);
    expect(host(game).phase).toBe('check1');
    expect(clock.pending()).toBe(0);
    pick(game, 2, 2);
    const before = teams(game)[0].score;
    next(game);
    expect(host(game)).toMatchObject({ phase: 'show1', big: { sum: 34 + 34 + 16 + 24 + 34, won: null } });
    expect(teams(game)[0].score).toBe(before + 142);
    expect(host(game).bigRows).toHaveLength(5);
    expect(host(game).bigRows![0]!.second).toBeNull();

    next(game);
    expect(host(game)).toMatchObject({ phase: 'run2', remainingMs: 40_000, answererId: second, bigRows: null });
    const n = host(game).fx.n;
    pick(game, 0, 0); // said by the first player
    expect(host(game)).toMatchObject({ answered: 0, fx: { n: n + 1, kinds: ['repeat'] } });
    for (let q = 0; q < 5; q++) pick(game, q, 5);
    expect(host(game).phase).toBe('check2');
    expect(act(game, { type: 'pick', question: 0, line: 0 })).toEqual({ ok: false, error: 'bad_input' });
    pick(game, 0, 1);
    next(game);
    expect(host(game)).toMatchObject({ phase: 'show2', big: { sum: 142 + 24 + 16, won: false } });
    expect(host(game).bigRows![0]!.second).toMatchObject({ points: 24 });
    next(game);
    expect(host(game)).toMatchObject({ phase: 'final', winner: 0 });
    expect(host(game).bigRows).toHaveLength(5);
    expect(game.isFinished()).toBe(true);
  });

  it('leaves the prize open while the sum is below the target', () => {
    const { game } = toRun();
    for (let q = 0; q < 5; q++) pick(game, q, 0);
    // 5 x 34 = 170: not enough yet.
    next(game);
    expect(host(game).big).toMatchObject({ sum: 170, won: null });
  });

  it('shows the prize and ends after show1 when the target is reached', () => {
    const clock = new FakeClock();
    const list = IDS.map((id, i) => ({ ...P(id), vip: i === 0 }));
    const items = fakeTop(12).map((item) => ({ ...item, answers: item.answers.map((a, k) => ({ ...a, points: k === 0 ? 45 : a.points })) }));
    const game = createTopGame(makeCtx(clock, list).ctx, TOP_OPTS(items));
    game.start();
    toBig({ game, clock } as Setup);
    next(game);
    for (let q = 0; q < 5; q++) pick(game, q, 0);
    next(game);
    expect(host(game)).toMatchObject({ phase: 'show1', big: { sum: 225, won: true } });
    next(game);
    expect(host(game).phase).toBe('final');
  });

  it('ends a run by the timer or by the MC', () => {
    const { game, clock } = toRun();
    pick(game, 0, 0);
    clock.advance(30_000);
    expect(host(game)).toMatchObject({ phase: 'check1', remainingMs: 0 });
    next(game);
    next(game);
    expect(host(game).phase).toBe('run2');
    next(game);
    expect(host(game).phase).toBe('check2');
    expect(clock.pending()).toBe(0);
  });

  it('decides the team by lot on a tie and says so', () => {
    const s = setup();
    playThree(s.game, [0, 0, 1]);
    next(s.game);
    next(s.game);
    next(s.game);
    miss(s.game);
    miss(s.game);
    next(s.game);
    expect(host(s.game).big).toMatchObject({ byLot: true });
  });
});

describe('top MC controls', () => {
  it('undoes a buzz and a miss silently', () => {
    const { game } = setup();
    toFaceoff(game);
    press(game, 0);
    let fx = host(game).fx;
    ok(game, { type: 'undo' });
    expect(host(game)).toMatchObject({ active: null, buzzOpen: true, fx });
    takeControl(game, 0);
    miss(game);
    fx = host(game).fx;
    ok(game, { type: 'undo' });
    expect(host(game)).toMatchObject({ strikes: 0, fx });
  });

  it('does not undo across a timed phase', () => {
    const s = setup();
    playThree(s.game);
    next(s.game);
    next(s.game);
    expect(mc(s.game).canUndo).toBe(false);
    expect(act(s.game, { type: 'undo' })).toEqual({ ok: false, error: 'wrong_phase' });
    next(s.game);
    expect(mc(s.game).canUndo).toBe(false);
  });

  it('counts a double miss with the same revision once', () => {
    const { game } = setup();
    toFaceoff(game);
    takeControl(game, 0);
    const rev = mc(game).rev;
    expect(game.handleInput('a', { type: 'miss', rev })).toEqual({ ok: true });
    expect(game.handleInput('a', { type: 'miss', rev })).toEqual({ ok: false, error: 'wrong_phase' });
    expect(host(game).strikes).toBe(1);
  });

  it('finishes at once with the current scores, and leaves the MC out of them', () => {
    const { game } = setup();
    playThree(game, [0]);
    ok(game, { type: 'finish' });
    expect(host(game)).toMatchObject({ phase: 'final', winner: 0, fx: { kinds: ['final'] } });
    expect(Object.keys(game.scores()).sort()).toEqual(['b', 'c', 'd', 'e', 'f', 'g']);
    expect(host(game).standings.map((r) => r.id)).not.toContain('a');
    expect(game.handleInput('a', { type: 'next', rev: mc(game).rev })).toEqual({ ok: false, error: 'wrong_phase' });
  });

  it('pauses the timer and refuses input', () => {
    const s = setup();
    playThree(s.game);
    next(s.game);
    next(s.game);
    s.clock.advance(5_000);
    s.game.pause();
    expect(act(s.game, { type: 'next' })).toEqual({ ok: false, error: 'paused' });
    s.clock.advance(60_000);
    expect(host(s.game)).toMatchObject({ phase: 'confer', remainingMs: 15_000 });
    s.game.resume();
    s.clock.advance(15_000);
    expect(host(s.game).phase).toBe('reverse');
  });

  it('lets another player take over from a disconnected MC, swapping seats', () => {
    const s = setup();
    const { game } = s;
    const taker = player(game, 0, 1);
    expect(game.handleInput(taker, { type: 'takeMc' })).toEqual({ ok: false, error: 'not_allowed' });
    s.offline('a');
    expect(host(game).mcAway).toBe(true);
    expect(view(game, taker).canTakeMc).toBe(true);
    expect(game.handleInput(taker, { type: 'takeMc' })).toEqual({ ok: true });
    expect(mcId(game)).toBe(taker);
    expect(teams(game)[0].players[1]).toBe('a');
  });

  it('keeps the finalists away from the MC phone while somebody else is there', () => {
    const s = setup();
    const { game } = s;
    toBig(s);
    next(game);
    const [first, second] = host(game).big!.players;
    s.offline('a');
    expect(view(game, first).canTakeMc).toBe(false);
    expect(game.handleInput(second, { type: 'takeMc' })).toEqual({ ok: false, error: 'not_allowed' });
    const others = [...teams(game)[0].players, ...teams(game)[1].players].filter((id) => id !== first && id !== second);
    expect(view(game, others[0]!).canTakeMc).toBe(true);
    s.offline(...others);
    expect(view(game, second).canTakeMc).toBe(true);
  });

  it('may hand the role to a finalist before the run', () => {
    const s = setup();
    toBig(s);
    const [first, second] = host(s.game).big!.players;
    s.offline('a');
    expect(s.game.handleInput(second, { type: 'takeMc' })).toEqual({ ok: true });
    expect(host(s.game).big!.players).toEqual([first, 'a']);
  });
});

describe('top secrecy', () => {
  /** Every text of the content that is allowed on the screen or on a player's phone right now. */
  function allowed(g: TopGame): Set<string> {
    const h = host(g);
    const set = new Set<string>();
    if (h.question) set.add(h.question);
    for (const l of h.lines) if (l.text !== null) set.add(l.text);
    for (const row of h.bigRows ?? []) {
      set.add(row.question);
      for (const cell of [row.first, row.second]) if (cell?.text) set.add(cell.text);
    }
    return set;
  }

  function check(g: TopGame, seen: Set<string>) {
    const h = host(g);
    seen.add(h.phase);
    const views = [h, ...IDS.filter((id) => id !== h.mcId).map((id) => view(g, id))];
    const found = new Set(JSON.stringify(views).match(/вопрос\d+\?|ответ\d+-\d/g) ?? []);
    const ok = allowed(g);
    expect([...found].filter((x) => !ok.has(x))).toEqual([]);
    for (const id of IDS.filter((id) => id !== h.mcId)) expect(view(g, id).mc).toBeNull();
    // What the screen may show is checked against the phase too, so a leak cannot allow itself.
    const opened = h.lines.filter((l) => l.text !== null).length;
    if (['setup', 'ready'].includes(h.phase)) expect(found.size).toBe(0);
    if (['bigPick', 'run1', 'check1', 'run2', 'check2'].includes(h.phase)) expect(found.size).toBe(0);
    if (['faceoff', 'play', 'steal', 'reverse'].includes(h.phase)) expect(found.size).toBeLessThanOrEqual(opened + 1);
    if (h.phase === 'show1') for (const row of h.bigRows!) expect(row.second).toBeNull();
  }

  it('sends nothing unopened to the screen or to players in any phase of a full game', () => {
    const { game } = setup();
    const seen = new Set<string>();
    const step = (fn: () => void) => {
      fn();
      check(game, seen);
    };
    check(game, seen);
    step(() => next(game));
    for (let round = 0; round < 3; round++) {
      step(() => next(game));
      step(() => press(game, 0));
      step(() => open(game, 2));
      step(() => miss(game));
      step(() => open(game, 1));
      step(() => miss(game));
      step(() => miss(game));
      step(() => miss(game));
      step(() => open(game, 4));
      step(() => next(game));
    }
    step(() => next(game)); // confer
    step(() => next(game)); // reverse
    step(() => open(game, 3));
    step(() => miss(game));
    step(() => next(game)); // bigPick
    step(() => next(game)); // run1
    for (let q = 0; q < 5; q++) step(() => pick(game, q, q));
    step(() => next(game)); // show1
    step(() => next(game)); // run2
    for (let q = 0; q < 5; q++) step(() => pick(game, q, (q + 1) % 6));
    step(() => next(game)); // show2
    step(() => next(game)); // final
    expect([...seen].sort()).toEqual(
      ['setup', 'faceoff', 'play', 'steal', 'roundEnd', 'ready', 'confer', 'reverse', 'bigPick', 'run1', 'check1', 'show1', 'run2', 'check2', 'show2', 'final'].sort(),
    );
  });
});

describe('top content', () => {
  it.each(['ru', 'az'])('has a valid %s list of at least 9 questions', (lang) => {
    const list = loadTopItems(path.resolve(import.meta.dirname, `../server/content/top.${lang}.json`));
    expect(list.length).toBeGreaterThanOrEqual(9);
    if (lang === 'az') expect(JSON.stringify(list)).not.toMatch(/[А-Яа-яЁё]/);
  });

  it('rejects malformed content', () => {
    const [item, other] = fakeTop(2) as [ReturnType<typeof fakeTop>[number], ReturnType<typeof fakeTop>[number]];
    const bad = (patch: (a: typeof item.answers) => typeof item.answers) => topItemsSchema.safeParse([{ ...item, answers: patch(item.answers) }]).success;
    expect(topItemsSchema.safeParse([item, other]).success).toBe(true);
    expect(topItemsSchema.safeParse([item, { ...other, id: item.id }]).success).toBe(false);
    expect(topItemsSchema.safeParse([item, { ...other, question: item.question }]).success).toBe(false);
    expect(bad((a) => a.slice(1))).toBe(false);
    expect(bad((a) => a.map((x) => ({ ...x, text: 'x' })))).toBe(false);
    expect(bad((a) => [...a].reverse())).toBe(false);
    expect(bad((a) => a.map((x, k) => ({ ...x, points: 40 - k })))).toBe(false);
  });
});
