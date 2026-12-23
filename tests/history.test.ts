import { describe, expect, it, vi } from 'vitest';
import type { TopPlayerView, RoomState } from '../shared/protocol';
import { PgliteDb } from '../server/db/pglite';
import { migrate, MIGRATIONS } from '../server/db/migrate';
import { HistoryRecorder, HistoryStore, type GameSummary } from '../server/history';
import { DEFAULT_ROOM_TIMING, Room } from '../server/room';
import { DRAW_OPTS, FUNNY_OPTS, FakeClock, QUIZ_OPTS, WHO_OPTS, fakePrompts, fakeQuestions, fakeWords, rightIndex, seeded, LIE_OPTS, SPY_OPTS, fakeLies, fakeCategories, CHAIN_OPTS, TOP_OPTS, fakeTop } from './helpers';

async function freshDb() {
  const db = new PgliteDb();
  await migrate(db);
  return db;
}

function summary(over: Partial<GameSummary> = {}): GameSummary {
  return {
    game: 'quiz',
    roomCode: 'ABCD',
    startedAt: Date.parse('2026-12-20T10:00:00Z'),
    finishedAt: Date.parse('2026-12-20T10:10:00Z'),
    own: false,
    results: [
      { id: '1', name: 'Аня', color: '#111', connected: true, score: 300, place: 1 },
      { id: '2', name: 'Боря', color: '#222', connected: true, score: 100, place: 2 },
    ],
    ...over,
  };
}

const noWait = { backoffMs: [0, 0, 0], warn: () => {} };

describe('migrations', () => {
  it('apply on an empty database and are idempotent', async () => {
    const db = new PgliteDb();
    expect(await migrate(db)).toEqual(MIGRATIONS.map((m) => m.id));
    expect(await migrate(db)).toEqual([]);
    const t = await db.query<{ table_name: string }>("select table_name from information_schema.tables where table_schema = 'public'");
    expect(t.rows.map((r) => r.table_name)).toEqual(expect.arrayContaining(['content_sets', 'content_items', 'games', 'game_results', 'schema_migrations']));
    await db.close();
  });
});

describe('HistoryRecorder and HistoryStore', () => {
  it('writes a game with its results', async () => {
    const db = await freshDb();
    const rec = new HistoryRecorder(db, noWait);
    rec.record(summary());
    await rec.drain(2000);
    const list = await new HistoryStore(db).list(10);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ game: 'quiz', roomCode: 'ABCD', playerCount: 2, own: false });
    expect(list.items[0]!.results.map((r) => [r.name, r.score, r.place])).toEqual([['Аня', 300, 1], ['Боря', 100, 2]]);
    await db.close();
  });

  it('retries a failed write and then drops the game without throwing', async () => {
    const db = await freshDb();
    const warn = vi.fn();
    const rec = new HistoryRecorder(db, { backoffMs: [0, 0, 0], warn });
    await db.close();
    expect(() => rec.record(summary())).not.toThrow();
    await rec.drain(2000);
    expect(rec.pending()).toBe(0);
    const failures = warn.mock.calls.filter((c) => String(c[0]).startsWith('history: write failed'));
    expect(failures).toHaveLength(4); // first try + 3 retries
  });

  it('caps the queue and drops the oldest game', async () => {
    const db = await freshDb();
    const warn = vi.fn();
    const rec = new HistoryRecorder(db, { backoffMs: [0], maxQueue: 2, warn });
    // The first game is taken by the writer at once; the next three overflow a queue of 2.
    for (let i = 0; i < 4; i++) rec.record(summary({ roomCode: `R${i}` }));
    expect(warn).toHaveBeenCalledWith('history: queue is full, dropped the oldest game');
    await rec.drain(5000);
    const codes = (await new HistoryStore(db).list(10)).items.map((g) => g.roomCode).sort();
    expect(codes).toEqual(['R0', 'R2', 'R3']);
    await db.close();
  });

  it('records: top 10 per game ordered by score, then earlier date; totals per type', async () => {
    const db = await freshDb();
    const rec = new HistoryRecorder(db, noWait);
    for (let i = 0; i < 12; i++) {
      rec.record(
        summary({
          roomCode: `Q${i}`,
          finishedAt: Date.parse('2026-12-20T10:00:00Z') + i * 60_000,
          results: [{ id: 'a', name: `P${i}`, color: '#abc', connected: true, score: i === 11 ? 500 : 100 + (i % 3) * 100, place: 1 }],
        }),
      );
    }
    rec.record(summary({ game: 'draw', results: [{ id: 'a', name: 'Рис', color: '#abc', connected: true, score: 40, place: 1 }] }));
    await rec.drain(10_000);
    const data = await new HistoryStore(db).records();
    expect(data.totalGames).toBe(13);
    expect(data.games.quiz.totalGames).toBe(12);
    expect(data.games.draw.top.map((t) => t.name)).toEqual(['Рис']);
    const top = data.games.quiz.top;
    expect(top).toHaveLength(10);
    expect(top[0]).toMatchObject({ name: 'P11', score: 500 });
    const scores = top.map((t) => t.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    const tied = top.filter((t) => t.score === 300);
    expect(tied.map((t) => t.date)).toEqual([...tied.map((t) => t.date)].sort());
    expect(data.games.funny).toEqual({ totalGames: 0, top: [] });
    await db.close();
  });

  it('removes one game together with its results', async () => {
    const db = await freshDb();
    const rec = new HistoryRecorder(db, noWait);
    rec.record(summary());
    await rec.drain(2000);
    const store = new HistoryStore(db);
    const id = (await store.list(10)).items[0]!.id;
    expect(await store.remove(id)).toBe(true);
    expect(await store.remove(id)).toBe(false);
    expect((await db.query('select 1 from game_results')).rows).toHaveLength(0);
    await db.close();
  });
});

describe('Room reports finished games', () => {
  function setup() {
    const clock = new FakeClock();
    const reports: GameSummary[] = [];
    const room = new Room('ABCD', 'host-token', {
      emit: (_id: string, _s: RoomState) => {},
      disconnectSocket: (id) => room.detachSocket(id),
      now: clock.now,
      random: seeded(3),
      schedule: clock.schedule,
      timing: DEFAULT_ROOM_TIMING,
      gameOptions: () => ({ quiz: QUIZ_OPTS(fakeQuestions(12), 3), funny: FUNNY_OPTS(fakePrompts(12), 3), draw: DRAW_OPTS(fakeWords(22)), who: WHO_OPTS(fakePrompts(12)), lie: LIE_OPTS(fakeLies(12)), spy: SPY_OPTS(fakeCategories(12)), chain: CHAIN_OPTS(fakePrompts(40)), top: TOP_OPTS(fakeTop(12)) }),
      baseUrl: () => 'http://x',
      onGameFinished: (s) => reports.push(s),
      onExpire: () => {},
    });
    let n = 0;
    const add = (name: string) => {
      const r = room.join(name);
      if (!r.ok) throw new Error(r.error);
      room.attachPlayer(r.player, `s${++n}`);
      return r.player;
    };
    room.attachHost('h');
    const a = add('A');
    const b = add('B');
    add('C');
    /** Plays a quiz to the end: A always answers right, B never. */
    const playQuiz = () => {
      for (let guard = 0; guard < 200; guard++) {
        const g = room.playerState(a).game as { phase: string; question?: { options: string[] } } | null;
        if (g?.phase === 'final') return;
        if (g?.phase === 'question' && g.question) {
          room.input(a.id, { answer: rightIndex(g.question.options) });
          const wrong = (rightIndex(g.question.options) + 1) % 4;
          room.input(b.id, { answer: wrong });
        }
        clock.advance(3_000);
      }
      throw new Error('quiz did not finish');
    };
    return { clock, room, reports, a, b, playQuiz };
  }

  it('leaves the MC of the popular answers out of the results', () => {
    const { room, reports, a } = setup();
    for (const name of ['D', 'E']) {
      const r = room.join(name);
      if (r.ok) room.attachPlayer(r.player, `x${name}`);
    }
    expect(room.startGame({ role: 'host' }, 'top')).toEqual({ ok: true });
    const act = (input: Record<string, unknown>) => {
      const g = room.playerState(a).game as TopPlayerView;
      expect(room.input(a.id, { ...input, rev: g.mc!.rev })).toEqual({ ok: true });
    };
    act({ type: 'next' });
    act({ type: 'next' });
    const g = room.playerState(a).game as TopPlayerView;
    act({ type: 'buzzFor', playerId: g.pair![0] });
    for (let line = 0; line < 6; line++) act({ type: 'open', line });
    act({ type: 'finish' });
    expect(reports).toHaveLength(1);
    expect(reports[0]!.results).toHaveLength(4);
    expect(reports[0]!.results.map((r) => r.name)).not.toContain('A');
  });

  it('reports once, also when the final screen is broadcast again', () => {
    const { room, reports, a, playQuiz } = setup();
    expect(room.startGame({ role: 'host' }, 'quiz')).toEqual({ ok: true });
    playQuiz();
    room.broadcast();
    room.broadcast();
    room.attachHost('h2'); // a reconnecting host re-broadcasts too
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ game: 'quiz', roomCode: 'ABCD', own: false });
    expect(reports[0]!.results[0]).toMatchObject({ id: a.id, place: 1 });
    expect(reports[0]!.results[0]!.score).toBeGreaterThan(0);
    expect(room.toLobby({ role: 'host' })).toEqual({ ok: true });
    expect(reports).toHaveLength(1);
    // A second game in the same room is a new report.
    expect(room.startGame({ role: 'host' }, 'quiz')).toEqual({ ok: true });
    playQuiz();
    expect(reports).toHaveLength(2);
  });

  it('does not report a game left before its final phase', () => {
    const { room, reports } = setup();
    room.startGame({ role: 'host' }, 'quiz');
    expect(room.toLobby({ role: 'host' })).toEqual({ ok: false, error: 'not_finished' });
    expect(reports).toHaveLength(0);
  });

  it('does not report a drawing game nobody drew in', () => {
    const { clock, room, reports } = setup();
    expect(room.startGame({ role: 'host' }, 'draw')).toEqual({ ok: true });
    clock.advance(75_000);
    expect((room.hostState().game as { phase: string }).phase).toBe('final');
    expect(reports).toHaveLength(0);
  });

  it('does not report a game where every score is 0', () => {
    const { room, reports, a, b, clock } = setup();
    room.startGame({ role: 'host' }, 'quiz');
    for (let i = 0; i < 100; i++) {
      const g = room.playerState(a).game as { phase: string; question?: { options: string[] } };
      if (g.phase === 'final') break;
      if (g.phase === 'question' && g.question) {
        const wrong = (rightIndex(g.question.options) + 1) % 4;
        room.input(a.id, { answer: wrong });
        room.input(b.id, { answer: wrong });
      }
      clock.advance(3_000);
    }
    expect((room.hostState().game as { phase: string }).phase).toBe('final');
    expect(reports).toHaveLength(0);
  });

  it('a throwing callback does not break the room', () => {
    const { room, playQuiz } = setup();
    (room as unknown as { deps: { onGameFinished: () => void } }).deps.onGameFinished = () => {
      throw new Error('boom');
    };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    room.startGame({ role: 'host' }, 'quiz');
    playQuiz();
    expect((room.hostState().game as { phase: string }).phase).toBe('final');
    err.mockRestore();
  });
});
