import crypto from 'node:crypto';
import { StorageError } from './contentBackends';
import type { Db } from './db/db';

export const SESSION_MS = 12 * 60 * 60_000;
const MAX_SESSIONS = 20;
/** Expired database rows are removed at most this often. */
const CLEANUP_MS = 60_000;

/** Admin sessions, stored under the SHA-256 of the token; the oldest one is evicted over the limit. */
export interface Sessions {
  create(): Promise<string>;
  valid(token: string | undefined): Promise<boolean>;
  destroy(token: string | undefined): Promise<void>;
}

const newToken = (): string => crypto.randomBytes(32).toString('hex');
const hash = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');
const wellFormed = (token: string | undefined): token is string => !!token && /^[0-9a-f]{64}$/.test(token);

/** Without a database: sessions live in this process only. */
export class MemorySessions implements Sessions {
  private readonly map = new Map<string, number>();

  constructor(private readonly now: () => number) {}

  async create(): Promise<string> {
    const token = newToken();
    this.map.set(hash(token), this.now() + SESSION_MS);
    while (this.map.size > MAX_SESSIONS) this.map.delete(this.map.keys().next().value as string);
    return token;
  }

  async valid(token: string | undefined): Promise<boolean> {
    if (!wellFormed(token)) return false;
    const key = hash(token);
    const expires = this.map.get(key);
    if (expires === undefined) return false;
    if (expires <= this.now()) {
      this.map.delete(key);
      return false;
    }
    return true;
  }

  async destroy(token: string | undefined): Promise<void> {
    if (token) this.map.delete(hash(token));
  }
}

/** With a database: every process accepts a session created by any of them. Failures throw `StorageError`. */
export class DbSessions implements Sessions {
  private cleanedAt = 0;

  constructor(
    private readonly db: Db,
    private readonly now: () => number,
  ) {}

  async create(): Promise<string> {
    const token = newToken();
    await this.run('insert into admin_sessions (token_hash, expires_at) values ($1, $2)', [hash(token), this.iso(SESSION_MS)]);
    await this.run(
      'delete from admin_sessions where token_hash not in (select token_hash from admin_sessions order by expires_at desc limit $1)',
      [MAX_SESSIONS],
    );
    return token;
  }

  async valid(token: string | undefined): Promise<boolean> {
    if (!wellFormed(token)) return false;
    if (this.now() - this.cleanedAt >= CLEANUP_MS) {
      this.cleanedAt = this.now();
      await this.run('delete from admin_sessions where expires_at <= $1', [this.iso()]);
    }
    const rows = await this.run('select 1 from admin_sessions where token_hash = $1 and expires_at > $2', [hash(token), this.iso()]);
    return rows.length > 0;
  }

  async destroy(token: string | undefined): Promise<void> {
    if (token) await this.run('delete from admin_sessions where token_hash = $1', [hash(token)]);
  }

  private iso(offsetMs = 0): string {
    return new Date(this.now() + offsetMs).toISOString();
  }

  private async run(sql: string, params: unknown[]): Promise<unknown[]> {
    try {
      return (await this.db.query(sql, params)).rows;
    } catch (err) {
      throw new StorageError(`sessions: database query failed: ${(err as Error).message}`);
    }
  }
}
