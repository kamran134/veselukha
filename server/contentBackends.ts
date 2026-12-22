import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Lang } from '../shared/i18n';
import { CONTENT_KINDS, type ContentKind } from '../shared/protocol';
import type { Db } from './db/db';

export type { ContentKind };
/**
 * A stored list: the plain name is the Russian one (data saved before there were languages stays valid, and the
 * previous version of the server ignores the names it does not know).
 */
export type ContentSetName = ContentKind | `${ContentKind}.az`;
export const CONTENT_SETS: readonly ContentSetName[] = [...CONTENT_KINDS, ...CONTENT_KINDS.map((k) => `${k}.az` as const)];

export function contentSet<K extends ContentKind>(kind: K, lang: Lang): K | `${K}.az` {
  return lang === 'az' ? `${kind}.az` : kind;
}

export function splitSet(set: ContentSetName): { kind: ContentKind; lang: Lang } {
  const [kind, lang] = set.split('.') as [ContentKind, 'az' | undefined];
  return { kind, lang: lang ?? 'ru' };
}

export type RawSets = Partial<Record<ContentSetName, unknown>>;

/** Where edited content is persisted. `get()` of the store never touches it: reads come from the store's cache. */
export interface ContentBackend {
  /** The database backend returns the version stamp of what it wrote. */
  save(set: ContentSetName, items: unknown[]): void | Promise<string | void>;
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
    for (const set of CONTENT_SETS) {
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

  /** `updated_at` of every edited set, as text so no precision is lost. */
  async versions(): Promise<Map<ContentSetName, string>> {
    const res = await this.db.query<{ set_name: ContentSetName; version: string }>(
      'select set_name, updated_at::text as version from content_sets',
    );
    return new Map(res.rows.map((r) => [r.set_name, r.version]));
  }

  /** The items of one set in order. */
  async load(set: ContentSetName): Promise<unknown[]> {
    const items = await this.db.query<{ data: unknown }>('select data from content_items where set_name = $1 order by position', [set]);
    return items.rows.map((r) => r.data);
  }

  async hasSet(set: ContentSetName): Promise<boolean> {
    return (await this.db.query('select 1 from content_sets where set_name = $1', [set])).rows.length > 0;
  }

  async save(set: ContentSetName, items: unknown[]): Promise<string> {
    try {
      return await this.db.tx(async (q) => {
        await q.query('delete from content_sets where set_name = $1', [set]); // cascades to the items
        const inserted = await q.query<{ version: string }>(
          'insert into content_sets (set_name) values ($1) returning updated_at::text as version',
          [set],
        );
        const CHUNK = 250;
        for (let from = 0; from < items.length; from += CHUNK) {
          const part = items.slice(from, from + CHUNK);
          await q.query(
            `insert into content_items (set_name, position, item_id, data)
             select $1, t.p, t.i, t.d::jsonb from unnest($2::int[], $3::text[], $4::text[]) as t(p, i, d)`,
            [set, part.map((_, k) => from + k), part.map((it) => String((it as { id: string }).id)), part.map((it) => JSON.stringify(it))],
          );
        }
        return inserted.rows[0]!.version;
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
