# Load test, 2026-12-22

`node scripts/loadtest.mjs <url> <rooms> <seconds> [workers]` against the production image and
PostgreSQL in Docker Desktop on the owner's PC, app container limited like production
(`cpus: 1.0`, `mem_limit: 384m`), `TRUST_PROXY=1` and `MAX_ROOMS=400` so the room cap and per-IP
limits do not stop the test. Each room: host screen plus 10 bot players. Half the rooms play the
quiz, half the drawing game (a 40-point stroke every 1.5–2.5 s per player, guesses), which is far
busier than people. Fresh server for every step, measured after all rooms joined.

| rooms | players | ack p50 | ack p95 | ack p99 | app CPU median / peak | app memory peak |
|---|---|---|---|---|---|---|
| 50 | 500 | 2 ms | 6 ms | 9 ms | — / 98 % (joins) | 86 MiB |
| 100 | 1000 | 2 ms | 8 ms | 46 ms | — / 105 % | 122 MiB |
| 150 | 1500 | 3 ms | 37 ms | 112 ms | 39 % / 106 % | 147 MiB |
| 200 | 2000 | 4 ms | 97 ms | 167 ms | 53 % / 105 % | 186 MiB |
| 300 | 3000 | 17 ms | 1004 ms | 1428 ms | 95 % / 110 % | 238 MiB |

No disconnects at any step. The only errors were `too_fast` from bots drawing faster than the
per-player input limit allows.

**Limit:** one CPU core serves about **200 rooms (2000 players)** comfortably; at 300 the single
Node process saturates and answers take a second. Memory is not the constraint. The default
`MAX_ROOMS=200` matches this, so overload shows as "server busy" instead of lag.

**Caveats:** bots ran on the same PC as the containers, Docker Desktop's VM is not the Hetzner
server, and real players send far fewer events than these bots, so real capacity is likely higher.

**Next steps if it ever gets close:** raise `cpus` (one Node process uses one core, so beyond ~1
core this needs several app processes with sticky rooms, e.g. rooms sharded by code), and stop
deploys from ending games (graceful hand-over or deploy only when no rooms are active).

## On the production server, 2026-12-22

Hetzner, 4 cores, Ubuntu 24.04, three game processes (`SHARDS=3`, 1 core and 384 MB each) behind
nginx, bots in a container on the same server (up to 2.5 cores, so the server was busier than it
ever would be with real players). Same bot behaviour as above, 90 s after all rooms joined.

| rooms | players | ack p50 | ack p95 | ack p99 | CPU per process avg / peak | memory per process |
|---|---|---|---|---|---|---|
| 600 (200 per process) | 6600 | 2 ms | 20 ms | 60 ms | 36 % / 54 % | 186 MiB |

Other sites on the server answered in 10–30 ms during the run, as before it.

Found on the way and fixed:
- nginx allowed 768 connections per worker for the whole server; a WebSocket takes two, so the
  server topped out near 1600 players. Raised to 8192 (`worker_rlimit_nofile 32768`).
- The `/socket.io/` location dropped `X-Forwarded-For` (a `proxy_set_header` in a location replaces
  the inherited ones), so every player looked like one address to the rate limits.

**Limit:** a process at 200 rooms uses about a third of its core, so `MAX_ROOMS=300` per process is
set on the server: 900 rooms, about 9000 players, with headroom. Not measured above 600 rooms: the
bots would need the cores the game uses.
