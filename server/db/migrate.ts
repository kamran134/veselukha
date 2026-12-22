import type { Db } from './db';

export interface Migration {
  id: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    id: '001_init',
    sql: `
      create table content_sets (set_name text primary key, updated_at timestamptz not null default now());
      create table content_items (
        set_name text not null references content_sets(set_name) on delete cascade,
        position int not null,
        item_id text not null,
        data jsonb not null,
        primary key (set_name, position),
        unique (set_name, item_id)
      );
      create table games (
        id bigserial primary key,
        game text not null,
        room_code text not null,
        started_at timestamptz not null,
        finished_at timestamptz not null,
        player_count int not null,
        own_content boolean not null
      );
      create table game_results (
        game_id bigint not null references games(id) on delete cascade,
        place int not null,
        name text not null,
        color text not null,
        score int not null,
        primary key (game_id, name)
      );
      create index game_results_score on game_results (score desc);
      create index games_finished on games (finished_at desc);
    `,
  },
  {
    id: '002_admin_sessions',
    sql: `
      create table admin_sessions (token_hash text primary key, expires_at timestamptz not null);
    `,
  },
];

/** Arbitrary constant: all veselukha processes take the same lock while migrating. */
const LOCK_KEY = 7_340_011;

/** Applies pending migrations, each in its own transaction under an advisory lock. Returns the ids applied now. */
export async function migrate(db: Db, migrations: Migration[] = MIGRATIONS): Promise<string[]> {
  // Under the lock too: several processes may start on an empty database at the same moment.
  await db.tx(async (q) => {
    await q.query('select pg_advisory_xact_lock($1)', [LOCK_KEY]);
    await q.query('create table if not exists schema_migrations (id text primary key, applied_at timestamptz not null default now())');
  });
  const applied: string[] = [];
  for (const m of migrations) {
    await db.tx(async (q) => {
      await q.query('select pg_advisory_xact_lock($1)', [LOCK_KEY]);
      const done = await q.query('select 1 from schema_migrations where id = $1', [m.id]);
      if (done.rows.length > 0) return;
      // One statement per call: PGlite accepts no more than one (migrations contain no semicolons inside literals).
      for (const stmt of m.sql.split(';').map((x) => x.trim()).filter(Boolean)) await q.query(stmt);
      await q.query('insert into schema_migrations (id) values ($1)', [m.id]);
      applied.push(m.id);
    });
  }
  return applied;
}
