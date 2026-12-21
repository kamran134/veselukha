import pg from 'pg';

/** The only database surface the app uses; implemented by `PgDb` (production) and `PgliteDb` (tests). */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Runs `fn` in one transaction: committed when it resolves, rolled back when it throws. */
  tx<T>(fn: (q: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export class PgDb implements Db {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = new pg.Pool({
      connectionString,
      max: 5,
      statement_timeout: 5_000,
      connectionTimeoutMillis: 5_000,
    });
    // An idle client can fail (database restart); the pool drops it, nothing else to do.
    this.pool.on('error', (err) => console.error(`db: idle client error: ${err.message}`));
  }

  async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> {
    const res = await this.pool.query(sql, params);
    return { rows: res.rows as T[] };
  }

  async tx<T>(fn: (q: Db) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const scoped: Db = {
      query: async <R = Record<string, unknown>>(sql: string, params?: unknown[]) => {
        const res = await client.query(sql, params);
        return { rows: res.rows as R[] };
      },
      tx: (inner) => inner(scoped), // already inside a transaction
      close: async () => {},
    };
    try {
      await client.query('begin');
      const result = await fn(scoped);
      await client.query('commit');
      return result;
    } catch (err) {
      try {
        await client.query('rollback');
      } catch {
        /* the connection is gone; release below discards it */
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
