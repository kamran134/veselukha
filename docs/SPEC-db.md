# PostgreSQL: content and game history

Approved by the owner on 2026-12-22: move content (quiz questions, funny prompts, drawing words) from
files to PostgreSQL, add game history with records. No accounts. Gameplay stays in memory; the
database is never on the hot path of a running game.

## Decisions
- **PostgreSQL 17** in its own container next to the app (same compose project), not exposed on
  any host port, only on the compose network. Chosen over SQLite so growth does not need a move.
- **Driver:** `pg` (node-postgres). **Tests:** `@electric-sql/pglite` (Postgres compiled to WASM,
  in-process), behind a tiny interface, so tests need no Docker. Both are new dependencies:
  `pg` runtime, `@electric-sql/pglite` and `@types/pg` dev.
- **Backgrounds stay as files** in the `data` volume (images do not belong in the database); only
  their index could move later. `DATA_DIR` keeps working for them.
- **Without `DATABASE_URL`** (local `start.cmd`, `npm run dev`) the app behaves exactly as now:
  file content store, no history; the records UI says "История игр не ведётся". So local play needs
  no database.

## Database layer: `server/db/*`
- `db.ts`: `interface Db { query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  tx<T>(fn: (q: Db) => Promise<T>): Promise<T>; close(): Promise<void> }` with two
  implementations: `PgDb` (a `pg.Pool`, max 5 connections, `statement_timeout` 5 s,
  `connectionTimeoutMillis` 5 s) and `PgliteDb` (tests only, imported only from tests).
- `migrate.ts`: ordered SQL migrations in code (array of `{id, sql}`), table `schema_migrations`,
  applied in one transaction each at startup, guarded by `pg_advisory_xact_lock` so two processes
  cannot migrate at once. Startup fails clearly if migration fails.
- Schema v1:
  ```sql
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
    game text not null,            -- quiz | funny | draw
    room_code text not null,
    started_at timestamptz not null,
    finished_at timestamptz not null,
    player_count int not null,
    own_content boolean not null   -- the room used its own content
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
  ```
  A row in `content_sets` means "this set was edited in the admin page"; no row means the built-in
  list from the repository is used (so built-in additions shipped with the code still arrive).

## Content store
- Keep the current `ContentStore` API used by the rest of the code (`get`, `isCustom`, `replace`,
  `reset`, validation and issues), but split persistence behind an interface:
  `FileContentBackend` (today's behaviour) and `PgContentBackend`.
- `get()` stays synchronous and reads an in-memory cache. On startup the store loads every set from
  the database into the cache before the server starts listening. `replace`/`reset` become async:
  validate, write in one transaction (delete set rows, insert all items with positions), then swap
  the cache. A failed write leaves the cache untouched and returns an error to the admin page
  (`{error:'storage_failed'}`, 503). Admin routes `await` them.
- One-time import: on startup with a database, for each set that has no `content_sets` row and
  whose `DATA_DIR/content/<set>.json` exists and is valid, import it into the database and rename
  the file to `<set>.imported.json` (keep it as a backup). Log `content: imported <set> (<n> items)`.
- Invalid rows in the database (should not happen): log, use the built-in list for that set.

## Game history and records
- When a game reaches its final phase, the room reports one summary:
  `{game, roomCode, startedAt, finishedAt, own: boolean, results: Standing[]}` through a new
  `RoomDeps.onGameFinished?(summary)` callback (exactly once per game: guard in the room, not in the
  game modules). A game ended early by "back to lobby" before the final phase is not recorded; a
  draw game with `noDrawings` is not recorded; games where every score is 0 are not recorded.
- `server/history.ts`: `HistoryRecorder` with `record(summary)` that queues and writes
  asynchronously (one insert of `games` + `game_results` in a transaction). It never throws into the
  room; errors are logged (`history: write failed`) and the item is retried up to 3 times with
  backoff, then dropped. Queue capped at 500 items; overflow drops the oldest with a warning.
  On SIGTERM the app waits up to 3 s for the queue to drain (inside the existing shutdown).
- Names are stored as entered (already length-limited by the join schema).
- Read API (public, cached in memory for 30 s, rate-limited like other public routes):
  `GET /api/records` → for each game type: top 10 results all time `{name, color, score, date}`,
  plus `totalGames` per type and overall.
- Admin API: `GET /api/admin/history?limit=50&before=<id>` → recent games with results;
  `DELETE /api/admin/history/:id` removes one game (e.g. test games).

## UI
- Host lobby: a "Рекорды" button next to "Настройки" opens a modal with three columns (one per
  game), top 10 each: place, name (player colour dot), score, date (dd.mm). Empty: "Пока нет
  рекордов — сыграйте!". Without a database: "История игр не ведётся".
- Host final screen of every game: if a player's score entered that game's top 10, show a badge
  "Рекорд!" on their standings row. The host fetches `/api/records` when the final phase starts and
  compares (the write may still be in flight: compare with the score itself, not the stored row).
- Admin page: new tab "История": list of recent games (date, game, room, players with scores),
  "Ещё" pagination, delete with confirm.

## Deploy
- `deploy/compose.yml`: service `db` (`postgres:17-alpine`), `POSTGRES_DB=veselukha`,
  `POSTGRES_USER=veselukha`, `POSTGRES_PASSWORD=${POSTGRES_PASSWORD:?}`, volume `pgdata`,
  healthcheck `pg_isready`, `mem_limit: 256m`, `cpus: 0.5`, `shm_size: 64m`, restart
  `unless-stopped`, no `ports`. App: `depends_on: db: condition: service_healthy`,
  `DATABASE_URL=postgres://veselukha:${POSTGRES_PASSWORD}@db:5432/veselukha`.
- `deploy/.env.example`: `POSTGRES_PASSWORD=` (letters and digits only, it goes into a URL).
- `deploy/server-deploy.sh` brings the stack up with `docker compose up -d --no-build` already, so
  the db service starts with it. The health check of the app covers the database (startup fails
  without it). Nothing else in the script changes.
- Backups: `deploy/backup.sh` (`docker compose exec -T db pg_dump -Fc` into
  `/var/backups/veselukha/<date>.dump`, keeps 14) — installed by hand, run from cron daily.
- CI (`.github/workflows/deploy.yml`) does not need Postgres: tests use PGlite.

## Tests
- Migrations apply on an empty database and are idempotent.
- PgContentBackend: replace/reset/get round trip, cache unchanged when a write fails (simulate by
  closing the db), one-time file import renames the file and is not repeated.
- History: summary written once per game (also when the final phase is re-broadcast), not for
  early "to lobby", `noDrawings` or all-zero games; failing db does not break the room or the game;
  queue cap; records query returns top 10 per game ordered by score then date.
- Records API caching and shape; admin history list/delete need a session.
- All existing tests keep passing; the file backend tests stay.

## Must not change
- Game rules, timing, scoring, phone views, sounds/animations, the admin auth rules.
- Behaviour without `DATABASE_URL`.
