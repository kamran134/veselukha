import { PGlite } from '@electric-sql/pglite';
import type { Db } from './db';

/** In-process Postgres (WASM) for tests only: never imported by the server itself. */
export class PgliteDb implements Db {
  private readonly lite: PGlite;

  constructor(lite?: PGlite) {
    this.lite = lite ?? new PGlite();
  }

  async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> {
    const res = await this.lite.query<T>(sql, params);
    return { rows: res.rows };
  }

  async tx<T>(fn: (q: Db) => Promise<T>): Promise<T> {
    return this.lite.transaction(async (t) => {
      const scoped: Db = {
        query: async <R = Record<string, unknown>>(sql: string, params?: unknown[]) => ({ rows: (await t.query<R>(sql, params)).rows }),
        tx: (inner) => inner(scoped),
        close: async () => {},
      };
      return fn(scoped);
    });
  }

  async close(): Promise<void> {
    await this.lite.close();
  }
}
