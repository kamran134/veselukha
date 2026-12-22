// Checks a running copy from the outside: node scripts/smoke.mjs https://game.example.com
// Opens a room, joins three players over WebSocket and starts the drawing game. Takes a few seconds.
import { io } from 'socket.io-client';

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/+$/, '');
const origin = new URL(base).origin;
const sockets = [];
const fail = (msg) => {
  throw new Error(msg);
};
// Exits through the event loop: process.exit() right after fetch() can crash Node on Windows.
process.on('uncaughtException', (e) => {
  console.error(`FAIL ${e.message}`);
  process.exitCode = 1;
  for (const s of sockets) s.disconnect();
});

const get = (path) => fetch(base + path, { signal: AbortSignal.timeout(10_000) });

const health = await get('/healthz').catch((e) => fail(`healthz: ${e.cause?.code ?? e.message}`));
if (!health.ok || (await health.text()) !== 'ok') fail(`healthz answered ${health.status}`);
const page = await get('/host');
if (!page.ok || !(await page.text()).includes('id="root"')) fail(`/host answered ${page.status}`);

// Browsers omit Origin on same-origin GET, which is how a page opens its first polling request.
const polling = await get('/socket.io/?EIO=4&transport=polling');
if (!polling.ok) fail(`same-origin polling handshake answered ${polling.status}`);

// `room` routes the connection to the process that owns the code (several processes behind a proxy).
async function open(room) {
  const s = io(base, { forceNew: true, transports: ['websocket'], reconnection: false, extraHeaders: { Origin: origin }, query: room ? { room } : {} });
  sockets.push(s);
  s.on('state', (state) => (s.last = state));
  await new Promise((resolve, reject) => {
    s.once('connect', resolve);
    s.once('connect_error', (e) => reject(new Error(`websocket: ${e.message}`)));
  });
  return s;
}
const ask = async (s, event, data = {}) => {
  const r = await s.timeout(5000).emitWithAck(event, data);
  if (!r.ok) fail(`${event}: ${r.error}`);
  return r;
};
const until = async (what, check) => {
  for (let i = 0; i < 50; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  fail(`no ${what} within 5 s`);
};

const creator = await open();
const { code, hostToken } = await ask(creator, 'host:create');
creator.disconnect();
const host = await open(code);
await ask(host, 'host:resume', { code, hostToken });
const players = [];
for (const name of ['Проверка 1', 'Проверка 2', 'Проверка 3']) {
  const p = await open(code);
  await ask(p, 'player:join', { code, name });
  players.push(p);
}
await ask(players[0], 'game:start', { gameId: 'draw' });
await until('drawing phase on every screen', () => [host, ...players].every((s) => s.last?.game?.phase === 'draw'));
for (const s of sockets) s.disconnect();
console.log(`OK ${base}: page, polling, WebSocket, room with 3 players, game start`);
