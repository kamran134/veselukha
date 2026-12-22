import { GAME_IDS, type GameId } from '../shared/i18n';
import type { GameRecords, RecordsResponse, Standing } from '../shared/protocol';
import type { Db } from './db/db';

/** One finished game, as reported by the room. */
export interface GameSummary {
  game: string;
  roomCode: string;
  startedAt: number;
  finishedAt: number;
  /** The room used its own content for this game. */
  own: boolean;
  results: Standing[];
}

export const HISTORY_QUEUE_MAX = 500;
/** Pause before retry 1, 2 and 3; after the third retry the item is dropped. */
export const HISTORY_BACKOFF_MS = [1_000, 5_000, 20_000];

export interface HistoryRecorderOptions {
  backoffMs?: number[];
  maxQueue?: number;
  warn?: (message: string) => void;
}

/**
 * Writes finished games to the database in the background. `record()` never throws and never waits:
 * failed writes are retried with backoff, then dropped, so a sick database cannot affect a running game.
 */
export class HistoryRecorder {
  private readonly queue: GameSummary[] = [];
  private running = false;
  private closed = false;
  private idleWaiters: (() => void)[] = [];
  private sleepCancel: (() => void) | null = null;
  private readonly backoff: number[];
  private readonly maxQueue: number;
  private readonly warn: (m: string) => void;

  constructor(
    private readonly db: Db,
    options: HistoryRecorderOptions = {},
  ) {
    this.backoff = options.backoffMs ?? HISTORY_BACKOFF_MS;
    this.maxQueue = options.maxQueue ?? HISTORY_QUEUE_MAX;
    this.warn = options.warn ?? ((m) => console.warn(m));
  }

  record(summary: GameSummary): void {
    if (this.closed) return;
    if (this.queue.length >= this.maxQueue) {
      this.queue.shift();
      this.warn('history: queue is full, dropped the oldest game');
    }
    this.queue.push(summary);
    void this.pump();
  }

  pending(): number {
    return this.queue.length + (this.running ? 1 : 0);
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length > 0 && !this.closed) {
        const item = this.queue.shift()!;
        let attempt = 0;
        for (;;) {
          try {
            await writeGame(this.db, item);
            break;
          } catch (err) {
            this.warn(`history: write failed (${(err as Error).message.slice(0, 120)})`);
            if (attempt >= this.backoff.length || this.closed) {
              this.warn('history: giving up on a game');
              break;
            }
            await this.sleep(this.backoff[attempt]!);
            attempt++;
          }
        }
      }
    } finally {
      this.running = false;
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const w of waiters) w();
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.sleepCancel = null;
        resolve();
      }, ms);
      t.unref();
      this.sleepCancel = () => {
        clearTimeout(t);
        this.sleepCancel = null;
        resolve();
      };
    });
  }

  /** Resolves when the queue is empty and nothing is being written (or never later than `timeoutMs`). */
  async drain(timeoutMs: number): Promise<void> {
    if (!this.running && this.queue.length === 0) return;
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, timeoutMs);
      t.unref();
      this.idleWaiters.push(() => {
        clearTimeout(t);
        resolve();
      });
    });
  }

  /** Shutdown: waits a little for pending writes, then stops retrying. */
  async close(timeoutMs = 3_000): Promise<void> {
    await this.drain(timeoutMs);
    this.closed = true;
    this.sleepCancel?.();
  }
}

async function writeGame(db: Db, g: GameSummary): Promise<void> {
  await db.tx(async (q) => {
    const res = await q.query<{ id: string }>(
      'insert into games (game, room_code, started_at, finished_at, player_count, own_content) values ($1, $2, $3, $4, $5, $6) returning id',
      [g.game, g.roomCode, new Date(g.startedAt).toISOString(), new Date(g.finishedAt).toISOString(), g.results.length, g.own],
    );
    const id = res.rows[0]!.id;
    await q.query(
      `insert into game_results (game_id, place, name, color, score)
       select $1, t.pl, t.n, t.c, t.s from unnest($2::int[], $3::text[], $4::text[], $5::int[]) as t(pl, n, c, s)`,
      [id, g.results.map((r) => r.place), g.results.map((r) => r.name), g.results.map((r) => r.color), g.results.map((r) => r.score)],
    );
  });
}

// ---- Reading ----

export const RECORD_GAMES = GAME_IDS;
export const RECORDS_TOP = 10;

/** What this server sends: every game is present. */
export type RecordsData = Extract<RecordsResponse, { enabled: true }> & { games: Record<GameId, GameRecords> };

export interface HistoryGame {
  id: number;
  game: string;
  roomCode: string;
  startedAt: string;
  finishedAt: string;
  playerCount: number;
  own: boolean;
  results: { place: number; name: string; color: string; score: number }[];
}

export class HistoryStore {
  constructor(private readonly db: Db) {}

  async records(): Promise<RecordsData> {
    const out: RecordsData = {
      enabled: true,
      totalGames: 0,
      games: Object.fromEntries(RECORD_GAMES.map((g) => [g, { totalGames: 0, top: [] }])) as unknown as RecordsData['games'],
    };
    const totals = await this.db.query<{ game: string; n: string | number }>('select game, count(*) as n from games group by game');
    for (const t of totals.rows) {
      const n = Number(t.n);
      out.totalGames += n;
      if (t.game in out.games) out.games[t.game as GameId].totalGames = n;
    }
    for (const game of RECORD_GAMES) {
      const rows = await this.db.query<{ name: string; color: string; score: number; finished_at: Date | string }>(
        `select r.name, r.color, r.score, g.finished_at
           from game_results r join games g on g.id = r.game_id
          where g.game = $1
          order by r.score desc, g.finished_at asc, r.name asc
          limit ${RECORDS_TOP}`,
        [game],
      );
      out.games[game].top = rows.rows.map((r) => ({
        name: r.name,
        color: r.color,
        score: Number(r.score),
        date: new Date(r.finished_at).toISOString(),
      }));
    }
    return out;
  }

  /** Newest first; `before` is the id of the last game of the previous page. */
  async list(limit: number, before?: number): Promise<{ items: HistoryGame[]; hasMore: boolean }> {
    const games = await this.db.query<{
      id: string | number;
      game: string;
      room_code: string;
      started_at: Date | string;
      finished_at: Date | string;
      player_count: number;
      own_content: boolean;
    }>(
      `select id, game, room_code, started_at, finished_at, player_count, own_content
         from games where ($1::bigint is null or id < $1::bigint) order by id desc limit $2`,
      [before ?? null, limit + 1],
    );
    const page = games.rows.slice(0, limit);
    const items: HistoryGame[] = page.map((g) => ({
      id: Number(g.id),
      game: g.game,
      roomCode: g.room_code,
      startedAt: new Date(g.started_at).toISOString(),
      finishedAt: new Date(g.finished_at).toISOString(),
      playerCount: g.player_count,
      own: g.own_content,
      results: [],
    }));
    if (items.length > 0) {
      const res = await this.db.query<{ game_id: string | number; place: number; name: string; color: string; score: number }>(
        'select game_id, place, name, color, score from game_results where game_id = any($1::bigint[]) order by place, name',
        [items.map((i) => i.id)],
      );
      const byId = new Map(items.map((i) => [i.id, i]));
      for (const r of res.rows) byId.get(Number(r.game_id))?.results.push({ place: r.place, name: r.name, color: r.color, score: r.score });
    }
    return { items, hasMore: games.rows.length > limit };
  }

  /** True when a game was removed. */
  async remove(id: number): Promise<boolean> {
    const res = await this.db.query('delete from games where id = $1 returning id', [id]);
    return res.rows.length > 0;
  }
}
