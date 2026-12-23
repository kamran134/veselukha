import { describe, expect, it, vi } from 'vitest';
import type { RoomState } from '../shared/protocol';
import { DEFAULT_ROOM_TIMING, Room } from '../server/room';
import { DRAW_OPTS, FUNNY_OPTS, FakeClock, QUIZ_OPTS, WHO_OPTS, fakePrompts, fakeQuestions, fakeWords, seeded, LIE_OPTS, SPY_OPTS, fakeLies, fakeCategories, CHAIN_OPTS, TOP_OPTS, fakeTop } from './helpers';

function setup() {
  const clock = new FakeClock();
  const emitted = new Map<string, RoomState>();
  const onExpire = vi.fn();
  const disconnected: string[] = [];
  const room = new Room('ABCD', 'host-token', {
    emit: (id, s) => emitted.set(id, s),
    disconnectSocket: (id) => {
      disconnected.push(id);
      room.detachSocket(id); // Socket.IO fires `disconnect` synchronously
    },
    now: clock.now,
    random: seeded(3),
    schedule: clock.schedule,
    timing: DEFAULT_ROOM_TIMING,
    gameOptions: () => ({ quiz: QUIZ_OPTS(fakeQuestions(12), 3), funny: FUNNY_OPTS(fakePrompts(12), 3), draw: DRAW_OPTS(fakeWords(22)), who: WHO_OPTS(fakePrompts(12)), lie: LIE_OPTS(fakeLies(12)), spy: SPY_OPTS(fakeCategories(12)), chain: CHAIN_OPTS(fakePrompts(40)), top: TOP_OPTS(fakeTop(12)) }),
    baseUrl: () => 'http://x',
    onExpire,
  });
  let n = 0;
  const addPlayer = (name: string) => {
    const r = room.join(name);
    if (!r.ok) throw new Error(r.error);
    room.attachPlayer(r.player, `s${++n}`);
    return { player: r.player, socket: r.player.socketId! };
  };
  return { clock, room, emitted, onExpire, disconnected, addPlayer };
}

describe('Room', () => {
  it('limits to 10 players, rejects duplicate names ignoring case and joins after start', () => {
    const { room, addPlayer } = setup();
    room.attachHost('h');
    for (let i = 0; i < 10; i++) addPlayer(`P${i}`);
    expect(room.join('extra')).toEqual({ ok: false, error: 'room_full' });
    const s2 = setup();
    s2.addPlayer('Саша');
    expect(s2.room.join('саша')).toEqual({ ok: false, error: 'name_taken' });
    s2.room.attachHost('h');
    s2.addPlayer('Маша');
    expect(s2.room.startGame({ role: 'host' }, 'quiz')).toEqual({ ok: true });
    expect(s2.room.join('Новый')).toEqual({ ok: false, error: 'game_started' });
  });

  it('assigns distinct colours', () => {
    const { room, addPlayer } = setup();
    room.attachHost('h');
    for (let i = 0; i < 10; i++) addPlayer(`P${i}`);
    expect(new Set(room.hostState().players.map((p) => p.color)).size).toBe(10);
  });

  it('requires 2 connected players, a known enabled game and the host or VIP', () => {
    const { room, addPlayer } = setup();
    room.attachHost('h');
    const a = addPlayer('A');
    expect(room.startGame({ role: 'host' }, 'quiz')).toEqual({ ok: false, error: 'not_enough_players' });
    const b = addPlayer('B');
    expect(room.startGame({ role: 'player', playerId: b.player.id }, 'quiz')).toEqual({ ok: false, error: 'not_allowed' });
    expect(room.startGame({ role: 'host' }, 'nope')).toEqual({ ok: false, error: 'unknown_game' });
    expect(room.startGame({ role: 'host' }, 'draw')).toEqual({ ok: false, error: 'not_enough_players' });
    expect(room.startGame({ role: 'player', playerId: a.player.id }, 'quiz')).toEqual({ ok: true });
  });

  it('passes VIP to the next connected player after 15 s', () => {
    const { clock, room, addPlayer } = setup();
    room.attachHost('h');
    const a = addPlayer('A');
    addPlayer('B');
    room.detachSocket(a.socket);
    clock.advance(14_000);
    expect(room.hostState().players.find((p) => p.name === 'A')!.vip).toBe(true);
    clock.advance(1_000);
    const vips = room.hostState().players.filter((p) => p.vip).map((p) => p.name);
    expect(vips).toEqual(['B']);
  });

  it('keeps VIP if the VIP returns in time', () => {
    const { clock, room, addPlayer } = setup();
    room.attachHost('h');
    const a = addPlayer('A');
    addPlayer('B');
    room.detachSocket(a.socket);
    clock.advance(10_000);
    room.attachPlayer(a.player, 'new-socket');
    clock.advance(60_000);
    expect(room.hostState().players.find((p) => p.vip)!.name).toBe('A');
  });

  it('removes a lobby player after 60 s offline but keeps players during a game', () => {
    const { clock, room, addPlayer } = setup();
    room.attachHost('h');
    const a = addPlayer('A');
    addPlayer('B');
    const c = addPlayer('C');
    room.detachSocket(a.socket);
    clock.advance(59_000);
    expect(room.hostState().players).toHaveLength(3);
    clock.advance(1_000);
    expect(room.hostState().players.map((p) => p.name)).toEqual(['B', 'C']);

    room.startGame({ role: 'host' }, 'quiz');
    room.detachSocket(c.socket);
    clock.advance(10 * 60_000 - 1);
    expect(room.hostState().players).toHaveLength(2);
  });

  it('lets a returning player resume the same identity and replaces the old socket', () => {
    const { room, addPlayer, disconnected, emitted } = setup();
    room.attachHost('h');
    const a = addPlayer('A');
    room.attachPlayer(a.player, 'other');
    expect(disconnected).toEqual([a.socket]);
    expect(emitted.get('other')!.role).toBe('player');
  });

  it('does not end a question early when an undecided player swaps sockets', () => {
    const { room, addPlayer } = setup();
    room.attachHost('h');
    const a = addPlayer('A');
    const b = addPlayer('B');
    room.startGame({ role: 'host' }, 'quiz');
    room.input(a.player.id, { answer: 0 });
    room.attachPlayer(b.player, 'b2');
    expect(room.hostState().game!.phase).toBe('question');
    expect(room.input(b.player.id, { answer: 0 })).toEqual({ ok: true });
  });

  it('ends a question early only after a dropped player has been gone for the grace period', () => {
    const { clock, room, addPlayer } = setup();
    room.attachHost('h');
    const a = addPlayer('A');
    const b = addPlayer('B');
    room.startGame({ role: 'host' }, 'quiz');
    room.input(a.player.id, { answer: 0 });
    const phase = () => room.hostState().game!.phase;
    room.detachSocket(b.socket);
    clock.advance(4_000);
    expect(phase()).toBe('question');
    room.attachPlayer(b.player, 'b2'); // back in time, e.g. after a page reload
    clock.advance(4_000);
    expect(phase()).toBe('question');
    room.detachSocket('b2');
    clock.advance(4_999);
    expect(phase()).toBe('question');
    clock.advance(1);
    expect(phase()).toBe('reveal');
  });

  it('pauses the game when the host disconnects and rejects input meanwhile', () => {
    const { clock, room, addPlayer } = setup();
    room.attachHost('h');
    const a = addPlayer('A');
    addPlayer('B');
    room.startGame({ role: 'host' }, 'quiz');
    clock.advance(5_000);
    room.detachSocket('h');
    expect(room.input(a.player.id, { answer: 0 })).toEqual({ ok: false, error: 'paused' });
    expect(room.playerState(a.player).paused).toBe(true);
    clock.advance(60_000);
    expect(room.playerState(a.player).game!.phase).toBe('question');
    expect(room.playerState(a.player).game!.remainingMs).toBe(15_000);
    room.attachHost('h2');
    expect(room.input(a.player.id, { answer: 0 })).toEqual({ ok: true });
    expect(room.playerState(a.player).paused).toBe(false);
  });

  it('deletes an abandoned room after 10 minutes and cancels the timer on activity', () => {
    const { clock, room, onExpire, addPlayer } = setup();
    room.attachHost('h');
    room.detachSocket('h');
    clock.advance(9 * 60_000);
    addPlayer('A'); // someone connects -> timer cancelled
    clock.advance(60 * 60_000);
    expect(onExpire).not.toHaveBeenCalled();
    room.detachSocket('s1');
    clock.advance(10 * 60_000);
    expect(onExpire).toHaveBeenCalledWith('ABCD');
  });

  it('clears every timer on dispose', () => {
    const { clock, room, addPlayer } = setup();
    room.attachHost('h');
    addPlayer('A');
    addPlayer('B');
    room.startGame({ role: 'host' }, 'quiz');
    room.detachSocket('h');
    room.dispose();
    expect(clock.pending()).toBe(0);
  });

  it('only allows returning to the lobby after the final', () => {
    const { clock, room, addPlayer } = setup();
    room.attachHost('h');
    addPlayer('A');
    addPlayer('B');
    room.startGame({ role: 'host' }, 'quiz');
    expect(room.toLobby({ role: 'host' })).toEqual({ ok: false, error: 'not_finished' });
    clock.advance(10 * 60_000);
    expect(room.hostState().game!.phase).toBe('final');
    expect(room.toLobby({ role: 'host' })).toEqual({ ok: true });
    expect(room.hostState().screen).toBe('lobby');
  });

  it('never puts tokens into any view', () => {
    const { room, addPlayer } = setup();
    room.attachHost('h');
    const a = addPlayer('A');
    const json = JSON.stringify([room.hostState(), room.playerState(a.player)]);
    expect(json).not.toContain(a.player.token);
    expect(json).not.toContain('host-token');
  });
});

describe('Room per-game start rules', () => {
  it('lists canStart per game and recipient, and requires 3 players for funny', () => {
    const { room, addPlayer } = setup();
    room.attachHost('h');
    const a = addPlayer('A');
    const b = addPlayer('B');
    const can = (s: RoomState) => Object.fromEntries(s.games.map((g) => [g.id, g.canStart]));
    expect(can(room.hostState())).toEqual({ quiz: true, draw: false, funny: false, who: false, lie: false, spy: false, chain: false, top: false });
    expect(can(room.playerState(a.player))).toEqual({ quiz: true, draw: false, funny: false, who: false, lie: false, spy: false, chain: false, top: false });
    expect(can(room.playerState(b.player))).toEqual({ quiz: false, draw: false, funny: false, who: false, lie: false, spy: false, chain: false, top: false }); // not the VIP
    expect(room.hostState().games.find((g) => g.id === 'funny')).toMatchObject({ minPlayers: 3, enabled: true });
    expect(room.startGame({ role: 'host' }, 'funny')).toEqual({ ok: false, error: 'not_enough_players' });
    addPlayer('C');
    expect(can(room.hostState()).funny).toBe(true);
    expect(room.startGame({ role: 'host' }, 'funny')).toEqual({ ok: true });
    expect(can(room.hostState())).toEqual({ quiz: false, draw: false, funny: false, who: false, lie: false, spy: false, chain: false, top: false });
  });
});
