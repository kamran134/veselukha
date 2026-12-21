# Веселуха — party game web app (spec: docs/SPEC.md)

Code and comments in English, all UI text in Russian. Single npm package: Express 5 + Socket.IO (server/), React 19 + Vite (client/), shared zod protocol (shared/).

## Run / Test / Deploy
- Install: `npm ci --no-audit --no-fund --loglevel=error`
- One call: `start.cmd` (build + server + opens /host; `-NoBrowser`, `-Port N`). Pauses on error, so agents call `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start.ps1 -NoBrowser` in background.
- Dev: `npm run dev` (server :3000, Vite :5173 with /socket.io and /api proxied; open http://localhost:5173/host). Phones in dev need `PUBLIC_URL=http://<LAN-IP>:5173`.
- Local prod-like: `npm run build` then `npm start` (one port, `PORT` default 3000, 0.0.0.0; host screen /host).
- Check: `npm run typecheck`, `npm test` (vitest, ~3 s; one file: `npx vitest run tests/quiz.test.ts`), `npm run build`.
- Env: `PORT`, `PUBLIC_URL` (QR/join address; REQUIRED when `NODE_ENV=production`, startup fails without it; also the only allowed socket origin there), `TRUST_PROXY` (proxy hops, default 0), `NODE_ENV`.
- Deploy: live at https://veselukha.game.org.az (Cloudflare, nginx, `deploy/compose.yml`). Update after push, on the server in `/opt/veselukha`: `git pull --ff-only && docker compose -f deploy/compose.yml up -d --build`; it ends running games. Verify: `node scripts/smoke.mjs https://veselukha.game.org.az`. The repo is public: no other server details in it.
- Port 3000 may be the owner's own running copy: test on `-Port 3055`, never kill it. `npm run build` replaces the client it serves, so ask them to restart after protocol changes.
- Health: `GET /healthz`. Rooms live in memory: single instance only, restart ends running games.
- Windows firewall must allow inbound TCP on the port for phones to connect (see README.md).
- Layout: `server/room.ts` (rooms, VIP, reconnects), `server/games/*` (game modules via registry, common parts in `shared.ts`; specs in `docs/SPEC-*.md`, content in `server/content/*.ru.json`), `server/security.ts` (limits, origin).
