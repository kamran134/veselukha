import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from './db/db';

export type ContentSetName = 'quiz' | 'funny' | 'draw';
export type RawSets = Partial<Record<ContentSetName, unknown>>;

/** Where edited content is persisted. `get()` of the store never touches it: reads come from the store's cache. */
export interface ContentBackend {
  save(set: ContentSetName, items: unknown[]): void | Promise<void>;
  clear(set: ContentSetName): void | Promise<void>;
}

export class StorageError extends Error {}

/** Today's behaviour: `<DATA_DIR>/content/<set>.json`, written atomically, the previous file kept as `.prev.json`. */
export class FileContentBackend implements ContentBackend {
  readonly dir: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'content');
  }

  file(set: ContentSetName, suffix = ''): string {
    return path.join(this.dir, `${set}${suffix}.json`);
  }

  /** Reads every existing file; a file that cannot be parsed is reported through `onError` and skipped. */
  loadSync(onError: (set: ContentSetName, err: Error) => void): RawSets {
    const out: RawSets = {};
    for (const set of ['quiz', 'funny', 'draw'] as const) {
      const file = this.file(set);
      if (!fs.existsSync(file)) continue;
      try {
        out[set] = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (err) {
        onError(set, err as Error);
      }
    }
    return out;
  }

  save(set: ContentSetName, items: unknown[]): void {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const target = this.file(set);
      if (fs.existsSync(target)) fs.copyFileSync(target, this.file(set, '.prev'));
      const tmp = `${target}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(items, null, 1), 'utf8');
      fs.renameSync(tmp, target);
    } catch (err) {
      throw new StorageError(`content: cannot write ${set}.json: ${(err as Error).message}`);
    }
  }

  clear(set: ContentSetName): void {
    try {
      fs.rmSync(this.file(set), { force: true });
    } catch (err) {
      throw new StorageError(`content: cannot remove ${set}.json: ${(err as Error).message}`);
    }
  }
}

/** PostgreSQL: a row in `content_sets` means the set was edited; its items live in `content_items`. */
export class PgContentBackend implements ContentBackend {
  constructor(private readonly db: Db) {}

  /** Sets that have a `content_sets` row, with their items in order. */
  async loadAll(): Promise<RawSets> {
    const sets = await this.db.query<{ set_name: ContentSetName }>('select set_name from content_sets');
    const out: RawSets = {};
    for (const { set_name } of sets.rows) {
      const items = await this.db.query<{ data: unknown }>('select data from content_items where set_name = $1 order by position', [set_name]);
      out[set_name] = items.rows.map((r) => r.data);
    }
    return out;
  }

  async hasSet(set: ContentSetName): Promise<boolean> {
    return (await this.db.query('select 1 from content_sets where set_name = $1', [set])).rows.length > 0;
  }

  async save(set: ContentSetName, items: unknown[]): Promise<void> {
    try {
      await this.db.tx(async (q) => {
        await q.query('delete from content_sets where set_name = $1', [set]); // cascades to the items
        await q.query('insert into content_sets (set_name) values ($1)', [set]);
        const CHUNK = 250;
        for (let from = 0; from < items.length; from += CHUNK) {
          const part = items.slice(from, from + CHUNK);
          await q.query(
            `insert into content_items (set_name, position, item_id, data)
             select $1, t.p, t.i, t.d::jsonb from unnest($2::int[], $3::text[], $4::text[]) as t(p, i, d)`,
            [set, part.map((_, k) => from + k), part.map((it) => String((it as { id: string }).id)), part.map((it) => JSON.stringify(it))],
          );
        }
      });
    } catch (err) {
      throw new StorageError(`content: cannot write ${set} to the database: ${(err as Error).message}`);
    }
  }

  async clear(set: ContentSetName): Promise<void> {
    try {
      await this.db.query('delete from content_sets where set_name = $1', [set]);
    } catch (err) {
      throw new StorageError(`content: cannot reset ${set} in the database: ${(err as Error).message}`);
    }
  }
}
