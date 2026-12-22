# Веселуха — party game web app (spec: docs/SPEC.md)

Code and comments in English, UI text in Russian and Azerbaijani, only through the dictionaries (`client/src/i18n/`, `server/texts.ts`, `shared/i18n.ts`; rules in `docs/SPEC-i18n.md`; `/admin` is Russian only). Single npm package: Express 5 + Socket.IO (server/), React 19 + Vite (client/), shared zod protocol (shared/).

## Run / Test / Deploy
- Install: `npm ci --no-audit --no-fund --loglevel=error`
- One call: `start.cmd` (build + server + opens /host; `-NoBrowser`, `-Port N`). Pauses on error, so agents call `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start.ps1 -NoBrowser` in background.
- Dev: `npm run dev` (server :3000, Vite :5173 with /socket.io and /api proxied; open http://localhost:5173/host). Phones in dev need `PUBLIC_URL=http://<LAN-IP>:5173`.
- Local prod-like: `npm run build` then `npm start` (one port, `PORT` default 3000, 0.0.0.0; host screen /host).
- Check: `npm run typecheck`, `npm test` (vitest, ~3 s; one file: `npx vitest run tests/quiz.test.ts`), `npm run build`.
- Env: `PORT`, `PUBLIC_URL` (QR/join address; REQUIRED when `NODE_ENV=production`, startup fails without it; also the only allowed socket origin there), `TRUST_PROXY` (proxy hops, default 0), `NODE_ENV`, `DATA_DIR` (edited content and uploaded backgrounds; default `./data`, `/data` volume in Docker), `ADMIN_PASSWORD` (≥ 12 chars; unset = `/admin` off), `DATABASE_URL`, `MAX_ROOMS` (per process, default 200), `INSTANCE_SLOT` (0-5, code letter group; unset = single process), `DRAIN_MAX_MS`.
- Deploy: push to `main` runs `.github/workflows/deploy.yml`: tests, image to GHCR, SSH to the server, smoke check of https://veselukha.game.org.az. Blue/green by generation (web0-2 / web3-5, `SHARDS` processes each, spec `docs/SPEC-scale.md`): the old generation drains on SIGUSR2 and exits when its games end, so deploys do not end games; DB migrations must stay compatible with the previous version. nginx routes by `sid`/`room` (`deploy/nginx.conf.example`). `.md` and `docs/` changes do not deploy. The CI key can only run `deploy/server-deploy.sh`, installed by hand as `/usr/local/bin/veselukha-deploy`: reinstall it after editing. A failed health check removes the new generation; the live one keeps serving. The repo is public: no secrets or server details in it.
- Port 3000 may be the owner's own running copy: test on `-Port 3055`, never kill it. `npm run build` replaces the client it serves, so ask them to restart after protocol changes.
- Health: `GET /healthz`. Rooms live in memory (history and content in PostgreSQL when `DATABASE_URL` is set; tests use PGlite): each process holds its own rooms (routing by code letter); a crash or restart of one process ends its games.
- Windows firewall must allow inbound TCP on the port for phones to connect (see README.md).
- Content: `/admin` edits permanent questions/words and uploads backgrounds (`server/admin.ts`, `contentStore.ts`, `backgrounds.ts`); per-room content and background are set in the host lobby (`server/customContent.ts`, spec `docs/SPEC-content.md`).
- Layout: `server/room.ts` (rooms, VIP, reconnects), `server/games/*` (game modules via registry, common parts in `shared.ts`; specs in `docs/SPEC-*.md`, content in `server/content/*.{ru,az}.json`), `server/security.ts` (limits, origin).
