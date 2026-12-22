# Several game processes and deploys that do not end games

Approved by the owner on 2026-12-22 ("делай всё необходимое, чтобы наша игра могла работать для
большей аудитории"). Goal: rooms spread over several Node processes (3 on the 4-core server), and a
deploy starts the new version next to the old one, so running games finish on the old version.

## Routing model
- **Code groups.** The 22 code letters are split into 6 fixed groups by the first letter of the
  room code: `ABCD`, `EFGH`, `JKMN`, `PRST`, `UVW`, `XYZ` (export `CODE_GROUPS` from
  `shared/protocol.ts`, plus `codeGroup(code): number | null`). There are 6 instance slots, 0–5;
  slot `i` creates only codes whose first letter is in group `i`. Env `INSTANCE_SLOT` (0–5);
  unset = any letter (local dev, tests, single process: behaviour as today).
- **The reverse proxy** (nginx, config in `deploy/nginx.conf.example`, written by the owner's
  admin, not by the app) sends a request whose query has `room=<CODE>` to the slot of that code,
  and every other request to any running slot. A slot that is stopped refuses connections and a
  draining slot answers 503: nginx then tries the next slot. The app's part: answer 503 where this
  spec says so, and the client's part: always send `room`.
- **Client:** the Socket.IO client sends `query: { room: <code> }` whenever it knows its room:
  host after create/resume (from sessionStorage at page load), player from `?code=`/the last code at
  page load, and before `player:join` with a typed code. When the code to use differs from the
  socket's current `room` query, set the new query and reconnect (`socket.disconnect().connect()`),
  wait for `connect`, then emit. The `room` value is the normalised code (upper case). This must
  work against a single process too (where it changes nothing).
- `scripts/smoke.mjs` and `scripts/loadtest.mjs` must send `room` for every player socket (and the
  host after create, reconnecting like the client), or they will fail behind several processes.

## Draining (old version finishing its games)
`createApp` returns a new `drain(): void`; `server/index.ts` calls it on `SIGUSR2` (skip the
handler on win32). When draining:
- **Requests:** wrap the HTTP server's `request` and `upgrade` handling (after Socket.IO attaches,
  take its listeners and put one wrapper in front) so that while draining every request gets
  `503` with `Retry-After: 1` and closes (upgrade: write a raw `HTTP/1.1 503` and destroy the
  socket), **except** a `/socket.io/` request whose `room` query names a room that exists in this
  process. Established connections are untouched. `/healthz` answers 503 `{"draining":true}`.
- **Rooms:** a room with no game, or whose game is finished, is closed at once; a room with a game in
  progress is closed when it goes back to the lobby (`toLobby`), when a new `game:start` is asked
  for (refuse it and close), or 10 minutes after its game finished. Closing a room tells every
  client it closed with reason `server_updated` (reuse the existing "closed by server" path; add the
  reason) and removes it from the manager.
- **Exit:** when the process has no rooms left, it closes like on SIGTERM (history queue drained)
  and exits 0. `DRAIN_MAX_MS` (default 3 h) closes all rooms anyway.
- `host:create` is refused with `server_busy` while draining (nginx should not send it there).

## Client on `server_updated`
- Host screen: forget the stored session, create a new room automatically (new connection without
  `room`, then set `room` to the new code), and show a banner for 15 s: "Игра обновилась. Новая
  комната: <код>". Settings chosen in the lobby (background, own content) are lost: acceptable.
- Phone: back to the join screen with the name kept and the notice "Игра обновилась. Введите новый
  код с экрана." (no automatic retry).

## State shared between processes
All processes use the same PostgreSQL and the same `/data` volume.
- **Admin sessions** move to the database when a database is configured: migration `002` adds
  `admin_sessions(token_hash text primary key, expires_at timestamptz not null)`; login inserts,
  logout deletes, every check selects (and deletes expired rows now and then). Without a database
  they stay in memory as now. Login failure limits stay per process (documented: the effective
  limit is ×N processes).
- **Content cache:** every 30 s each process reads `select set_name, updated_at from content_sets`
  and reloads sets whose `updated_at` changed, appeared or disappeared (reset → built-in). The
  process that handled the admin edit updates at once as today. A failing poll only logs.
- **Backgrounds:** `BackgroundStore` must not trust an in-memory index: re-read `index.json` when
  its mtime changed (check on every list/get). Writes stay as they are (atomic rename).
- Records cache (30 s) and rate limits stay per process.
- `MAX_ROOMS` stays per process.

## Must not change
- Single process without `INSTANCE_SLOT`, without draining: identical behaviour; all current tests
  pass. Game rules, timing, scoring, views, sounds, admin auth rules (other than where sessions live).
- Do not edit `deploy/compose.yml`, `deploy/server-deploy.sh`, `deploy/nginx.conf.example` or
  `.github/`: the deploy side is written separately.

## Tests
- `codeGroup` and slot-restricted code generation (every generated code starts with a letter of
  the slot's group; unset slot uses all letters).
- Draining: 503 for page, healthz, socket handshakes without `room` or with an unknown room; a
  socket handshake (polling and websocket) for an existing room still connects; established
  sockets keep working; lobby rooms close with `server_updated` immediately; a running game keeps
  running to its final phase and the room closes on `toLobby`; the process `onDrained` callback
  fires when the last room is gone (expose a test hook instead of exiting the test process);
  `DRAIN_MAX_MS` closes everything; `host:create` refused.
- Admin sessions shared: a session created through app 1 is accepted by app 2 on the same PGlite.
- Content poll: an edit through app 1 shows in app 2 after a poll (use a short poll interval option).
- Background index reload after another store instance added a file.
