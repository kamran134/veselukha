# Веселуха: architecture and milestone 1 spec

Original party-game web app. A shared screen (TV/laptop) shows the game, up to 10 players join from
phone browsers with a room code. UI text is Russian; identifiers and comments are English.
Do not reuse names, characters, wording, art or visual style of any existing commercial party game.

## Stack
Single npm package, ESM, strict TypeScript. Node >= 22.12.
Server: Express 5 + Socket.IO 4, run with `tsx`. Client: React 19 + Vite. Validation: zod. Tests: vitest.
`qrcode` for the join QR. No router, state or CSS library, no database.

## Layout
- `shared/protocol.ts`: zod schemas for client messages, types for views and events
- `server/app.ts`: `createApp(options)` returning http server, io and `close()`; `server/index.ts` starts it
- `server/room.ts`: Room (players, phase, reconnects); `server/roomManager.ts`: codes, lookup, cleanup
- `server/games/types.ts`: game module contract; `server/games/quiz.ts`; `server/games/registry.ts`
- `server/content/quiz.{ru,az}.json`: questions (languages: `docs/SPEC-i18n.md`)
- `client/`: Vite root (`index.html`, `src/`); `src/host/` shared screen, `src/player/` phone
- `tests/`: unit and socket integration tests

## Rooms
- Code: 4 letters from `ABCDEFGHJKMNPRSTUVWXYZ`, crypto-random, unique, case-insensitive on input.
- Routes: `/` is the landing page (join form with code and name, plus "Создать комнату");
  `/host` is the shared screen; `/?code=ABCD` prefills the code (QR target).
- `/host` creates a room and keeps `{code, hostToken}` in sessionStorage, so a refresh resumes it.
- Joining returns `playerToken` (crypto-random), kept in localStorage per room code. Reconnecting with
  it restores the same player and score, including mid-game. Tokens never appear in any broadcast.
- Names: trimmed, 1-16 characters, unique in the room ignoring case. Each player gets a distinct colour.
- Max 10 players, min 2 to start. New players join only in the lobby.
- First player is the VIP. The VIP phone and the host screen can both start the game, and after the
  final both can return to the lobby. If the VIP is disconnected for 15 s, VIP passes to the next
  connected player.
- In the lobby a player disconnected for 60 s is removed. In a game, players are kept.
- A player who drops during a game counts as present for 5 s more, so a reload or a locked screen does
  not end the phase early for them.
- Host disconnected: the game pauses (timer frozen, input rejected, phones show a notice) and resumes
  on reconnect. Rooms with nobody connected for 10 minutes are deleted; all timers are cleared.

## Protocol
Client to server, all with acks `{ok:true, ...} | {ok:false, error:<code>}`; error codes are mapped to
Russian text on the client. Every payload is validated with zod; bad input must never crash the server.
- `host:create`, `host:resume {code, hostToken}`
- `player:join {code, name}`, `player:resume {code, playerToken}`
- `game:start {gameId}`, `game:toLobby`
- `game:input {payload}`: payload validated by the active game's own schema
Server to client: one event, `state`, carrying a full view for that recipient. Host and each player get
different views, built server-side. No deltas. A second socket using the same token replaces the first.
Views carry `remainingMs` and `durationMs`, not absolute times (phone clocks differ).

## Game module contract
A game is created from a context `{players, now, random, schedule, onChange}`, so tests can inject clock
and randomness. It exposes `start()`, `handleInput(playerId, payload)`, `hostView()`,
`playerView(playerId)`, `pause()`, `resume()`, `onPlayerConnectionChange()`, `isFinished()`, `scores()`,
`dispose()`. Rooms know nothing about quiz rules. The later drawing and funny-answers games plug in via
the registry with no room changes.

## Quiz
- 10 random questions per game, not repeated within a room until the pool is exhausted. 4 options,
  shuffled per question.
- Phases: `question` (20 s) -> `reveal` (6 s) -> `scoreboard` (5 s) -> next; after the last: `final`.
  `question` ends early once every connected player has answered.
- One answer per player per question, no changes. Late, duplicate or invalid answers are rejected.
- Score: correct = 500 + round(500 * remaining / duration). Wrong or none = 0.
- During `question` NO view contains the correct answer or who chose what: the host sees only who has
  answered. `reveal` shows the correct option, who picked each option and points gained.
- Ties share a place in the scoreboard and final.
- Content: at least 60 original, unambiguous Russian questions with stable facts: general knowledge,
  science, geography, cinema, food, nature, technology. Avoid records and office holders that change.
  Shape `{id, category, question, options[4], correctIndex, fact?}`, schema-checked at startup.

## UI
- Host: readable from 3 m, 16:9, large type. Lobby shows a huge code, QR, join address, player list,
  game picker (quiz enabled; "Рисовалка" and "Смешные ответы" shown as "скоро"), start button.
- Join address: LAN IPv4 from the server (skip internal and link-local 169.254.*), override with
  `PUBLIC_URL`. Never show localhost when a LAN address exists.
- Phone: portrait from 320 px wide, tap targets >= 56 px, inputs >= 16 px font (no iOS zoom), `100dvh`,
  safe-area insets. Options have colour AND a shape or letter. Text of options is shown on the phone.
- Look: warm, playful, own identity: cream background, dark ink, thick rounded shapes, coral, teal,
  mustard and violet accents, CSS only, system fonts (must work without internet).
  Respect `prefers-reduced-motion`. Show a clear "Переподключаемся…" state.

## Scripts
- `npm run dev`: server on 3000 and Vite on 5173 with `/socket.io` and `/api` proxied, both on LAN
- `npm run build`: type-check and build the client; `npm start`: serve the built client and sockets on
  one port (`PORT`, default 3000, bound to 0.0.0.0); `npm test`; `npm run typecheck`

## Production readiness
Local testing comes first, but production will be one Node process on a server with a real domain,
behind a TLS-terminating reverse proxy. Nothing is deployed in this milestone.
- The client uses same-origin relative URLs only, so wss works under https with no rebuild per domain.
- `PUBLIC_URL` (e.g. `https://example.com`) drives the QR and join address. In production
  (`NODE_ENV=production`) it is required: fail at startup with a clear message. `npm start` without
  `NODE_ENV` stays usable locally and falls back to the LAN address.
- Socket origin check in production: only the `PUBLIC_URL` origin. Locally, no restriction.
- `TRUST_PROXY` (hop count, default 0): client IP comes from `X-Forwarded-For` only when it is set.
- Abuse limits, configurable through `createApp` options: failed joins/resumes 20 per minute per IP,
  room creation 10 per minute per IP, 200 live rooms, socket payload 16 KB. Limiter state is pruned.
  Ten players behind one NAT must be able to join without hitting a limit.
- `GET /healthz` returns 200 with no room details. SIGTERM/SIGINT shut down cleanly.
- Hashed assets are cached long-term, `index.html` is `no-cache`. Basic security headers.
- Multi-stage `Dockerfile` (Node 24 LTS, non-root, healthcheck) and `.dockerignore`.
- Rooms are in memory: a single instance only, and a restart ends running games. State this in README.

## Acceptance
- Tests cover the origin check, the join limiter, and startup refusing production without `PUBLIC_URL`.
- typecheck, tests and build pass.
- Unit tests: scoring, early end, late and duplicate answers, ties, pause/resume, no answer leakage in
  either view during `question`, content schema and unique ids.
- Integration tests over real sockets on an ephemeral port: join by code, 11th player rejected, duplicate
  name rejected, reconnect keeps score, malformed payloads survive, a full game reaches `final` using
  short injected durations. The whole test run takes under 30 s.
