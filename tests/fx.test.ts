import { describe, expect, it } from 'vitest';
import type { DrawHostView, HostState, QuizHostView } from '../shared/protocol';
import { detectSounds, isTimed, tickSchedule } from '../client/src/host/fx';

const base = { role: 'host', code: 'ABCD', paused: false, screen: 'lobby', players: [], games: [], joinUrl: 'http://x' } as unknown as HostState;
const quiz = (o: Partial<QuizHostView> = {}) =>
  ({ game: 'quiz', phase: 'question', index: 1, total: 5, remainingMs: 20000, durationMs: 20000, question: null, answered: [], standings: [], ...o }) as unknown as QuizHostView;
const draw = (o: Partial<DrawHostView> = {}) =>
  ({ game: 'draw', phase: 'guess', index: 1, total: 3, remainingMs: 30000, durationMs: 30000, noDrawings: false, finished: [], guessed: [], feed: [], standings: [], ...o }) as unknown as DrawHostView;
const st = (o: Partial<HostState>): HostState => ({ ...base, ...o });
const pl = (id: string) => ({ id, name: id, color: '#000', connected: true, vip: false });

describe('detectSounds', () => {
  it('plays nothing for the baseline state', () => {
    expect(detectSounds(null, st({ players: [pl('a')], game: quiz() }))).toEqual([]);
  });
  it('plays nothing for an identical re-sent state', () => {
    const s = st({ game: quiz({ answered: ['a'] }), players: [pl('a')] });
    expect(detectSounds(s, structuredClone(s))).toEqual([]);
  });
  it('join once per batch in the lobby', () => {
    expect(detectSounds(st({ players: [pl('a')] }), st({ players: [pl('a'), pl('b'), pl('c')] }))).toEqual(['join']);
  });
  it('start, round, reveal, scores, fanfare', () => {
    expect(detectSounds(st({}), st({ game: quiz() }))).toEqual(['start']);
    expect(detectSounds(st({ game: quiz() }), st({ game: quiz({ index: 2 }) }))).toEqual(['round']);
    expect(detectSounds(st({ game: quiz() }), st({ game: quiz({ phase: 'reveal' }) }))).toEqual(['reveal']);
    expect(detectSounds(st({ game: quiz() }), st({ game: quiz({ phase: 'scoreboard' }) }))).toEqual(['scores']);
    expect(detectSounds(st({ game: quiz() }), st({ game: quiz({ phase: 'final' }) }))).toEqual(['fanfare']);
    expect(detectSounds(st({ game: draw() }), st({ game: draw({ phase: 'final', noDrawings: true }) }))).toEqual(['scores']);
  });
  it('submit when answered grows', () => {
    expect(detectSounds(st({ game: quiz() }), st({ game: quiz({ answered: ['a'] }) }))).toEqual(['submit']);
  });
  it('correct and close in the draw guess phase', () => {
    const f1 = { playerId: 'a', text: 'x', close: false };
    const f2 = { playerId: 'b', text: null, close: true };
    expect(detectSounds(st({ game: draw() }), st({ game: draw({ guessed: ['a'] }) }))).toEqual(['correct']);
    expect(detectSounds(st({ game: draw({ feed: [f1] }) }), st({ game: draw({ feed: [f1, f2] }) }))).toEqual(['close']);
    expect(detectSounds(st({ game: draw({ feed: [f1, f2] }) }), st({ game: draw({ feed: [f1, f2] }) }))).toEqual([]);
  });
});

describe('tickSchedule', () => {
  it('ticks at the 5..1 s marks and marks the last one', () => {
    expect(tickSchedule(20000).map((t) => t.delay)).toEqual([15000, 16000, 17000, 18000, 19000]);
    expect(tickSchedule(20000).at(-1)?.last).toBe(true);
    expect(tickSchedule(2500).map((t) => t.delay)).toEqual([500, 1500]);
    expect(tickSchedule(500)).toEqual([]);
  });
});

describe('sounds of the written-answer and impostor games', () => {
  const state = (game: unknown) => ({ ...base, game }) as HostState;
  const lie = (o: object) => ({ game: 'lie', phase: 'write', index: 1, submitted: [], voted: [], ...o });
  const spy = (o: object) => ({ game: 'spy', phase: 'clue1', index: 1, submitted: [], voted: [], ...o });

  it('sounds a submission and each new phase', () => {
    expect(detectSounds(state(lie({})), state(lie({ submitted: ['a'] })))).toEqual(['submit']);
    expect(detectSounds(state(lie({ phase: 'vote' })), state(lie({ phase: 'reveal' })))).toEqual(['reveal']);
    expect(detectSounds(state(spy({})), state(spy({ phase: 'clue2' })))).toEqual(['round']);
    expect(detectSounds(state(spy({ phase: 'vote' })), state(spy({ phase: 'vote', voted: ['a'] })))).toEqual(['submit']);
  });
});

describe('sounds of the broken telephone', () => {
  const state = (o: object) => ({ ...base, game: { game: 'chain', phase: 'write', index: 1, ready: [], chain: null, nothing: false, ...o } }) as unknown as HostState;
  const shown = (n: number) => ({ phase: 'show', chain: { entries: Array(n).fill({}), length: 3, works: false } });

  it('sounds each step, chain and new entry', () => {
    expect(detectSounds(state({}), state({ ready: ['a'] }))).toEqual(['submit']);
    expect(detectSounds(state({}), state({ phase: 'draw', index: 2 }))).toEqual(['round']);
    expect(detectSounds(state({ phase: 'write', index: 3 }), state(shown(1)))).toEqual(['round']);
    expect(detectSounds(state(shown(1)), state(shown(2)))).toEqual(['submit']);
    expect(detectSounds(state(shown(3)), state(shown(3)))).toEqual([]);
    expect(detectSounds(state(shown(3)), state({ phase: 'final', index: 0 }))).toEqual(['fanfare']);
    expect(detectSounds(state(shown(3)), state({ phase: 'final', index: 0, nothing: true }))).toEqual(['scores']);
  });
});

describe('sounds of the popular answers game', () => {
  const state = (o: object) => ({ ...base, game: { game: 'top', phase: 'play', index: 1, fx: { n: 3, kinds: ['miss', 'bank'] }, ...o } }) as unknown as HostState;

  it('plays the server events only, in order, and nothing for an undo', () => {
    expect(detectSounds(state({ fx: { n: 2, kinds: ['open'] } }), state({}))).toEqual(['wrong', 'scores']);
    expect(detectSounds(state({}), state({ phase: 'roundEnd' }))).toEqual([]);
    expect(detectSounds(state({ phase: 'steal' }), state({}))).toEqual([]);
    expect(detectSounds(state({}), state({ fx: { n: 4, kinds: ['buzz'] } }))).toEqual(['buzz']);
    expect(detectSounds(state({}), state({ fx: { n: 4, kinds: ['repeat'] } }))).toEqual(['repeat']);
  });

  it('still announces the start and times only the timed phases', () => {
    expect(detectSounds(st({}), state({ fx: { n: 0, kinds: [] } }))).toEqual(['start']);
    const timed = (['confer', 'run1', 'run2', 'play', 'check1'] as const).map((phase) => isTimed(state({ phase }).game!));
    expect(timed).toEqual([true, true, true, false, false]);
  });
});
