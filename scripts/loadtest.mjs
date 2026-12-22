// Load test: many rooms with 10 bot players each, playing quiz and drawing games in turn.
//   node scripts/loadtest.mjs <base url> <rooms> <seconds> [workers]
// LOADTEST_INSECURE=1 accepts a certificate that is not publicly trusted (an origin certificate on the server itself).
// Run it only against a local or isolated copy started with TRUST_PROXY=1: every room comes from
// its own fake X-Forwarded-For address so the per-IP room creation limit does not stop the test.
// Prints one JSON line: acknowledgement latency percentiles, errors and disconnects.
import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const PLAYERS = 10;

if (process.argv[2] === '--worker') {
  await worker(process.argv[3], Number(process.argv[4]), Number(process.argv[5]), Number(process.argv[6]));
} else {
  const [base = 'http://localhost:3400', rooms = '10', seconds = '60', workers = '4'] = process.argv.slice(2);
  const n = Number(rooms);
  const w = Math.min(Number(workers), n);
  const results = await Promise.all(
    Array.from({ length: w }, (_, i) => {
      const share = Math.floor(n / w) + (i < n % w ? 1 : 0);
      const first = i * Math.floor(n / w) + Math.min(i, n % w);
      return new Promise((resolve) => {
        const child = fork(fileURLToPath(import.meta.url), ['--worker', base, String(share), seconds, String(first)], { stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
        child.on('message', resolve);
      });
    }),
  );
  const lat = results.flatMap((r) => r.latencies).sort((a, b) => a - b);
  const pct = (p) => (lat.length ? Math.round(lat[Math.min(lat.length - 1, Math.floor((p / 100) * lat.length))]) : null);
  const sum = (k) => results.reduce((s, r) => s + r[k], 0);
  console.log(
    JSON.stringify({
      rooms: n,
      seconds: Number(seconds),
      roomsReady: sum('ready'),
      acks: lat.length,
      p50: pct(50),
      p95: pct(95),
      p99: pct(99),
      max: lat.length ? Math.round(lat[lat.length - 1]) : null,
      errors: sum('errors'),
      disconnects: sum('disconnects'),
      games: sum('games'),
      stateMsgs: sum('states'),
      errorCodes: results.reduce((m, r) => { for (const [k, v] of Object.entries(r.codes)) m[k] = (m[k] ?? 0) + v; return m; }, {}),
    }),
  );
  process.exit(0);
}

async function worker(base, rooms, seconds, first) {
  const { io } = createRequire(fileURLToPath(new URL('../package.json', import.meta.url)))('socket.io-client');
  const out = { latencies: [], codes: {}, errors: 0, disconnects: 0, games: 0, states: 0, ready: 0 };
  const sockets = [];
  let stopping = false;
  // `room` routes the connection to the process that owns the code (several processes behind a proxy).
  const open = (ip, room) =>
    new Promise((resolve, reject) => {
      const s = io(base, { forceNew: true, transports: ['websocket'], reconnection: false, rejectUnauthorized: process.env.LOADTEST_INSECURE !== '1', extraHeaders: { Origin: new URL(base).origin, 'X-Forwarded-For': ip }, query: room ? { room } : {} });
      sockets.push(s);
      s.on('disconnect', () => stopping || out.disconnects++);
      s.once('connect', () => resolve(s));
      s.once('connect_error', reject);
    });
  const ask = async (s, event, data = {}, measure = true) => {
    const t = performance.now();
    try {
      const r = await s.timeout(10_000).emitWithAck(event, data);
      if (measure) out.latencies.push(performance.now() - t);
      if (!r.ok && !['wrong_phase', 'already_answered', 'not_finished', 'already_guessed'].includes(r.error)) {
        out.errors++;
        out.codes[`${event}:${r.error}`] = (out.codes[`${event}:${r.error}`] ?? 0) + 1;
      }
      return r;
    } catch {
      out.errors++;
      out.codes[`${event}:timeout`] = (out.codes[`${event}:timeout`] ?? 0) + 1;
      return { ok: false };
    }
  };
  const later = (ms, fn) => setTimeout(() => stopping || fn(), ms);

  async function room(k) {
    const ip = `10.${(k >> 16) & 255}.${(k >> 8) & 255}.${k & 255}`;
    const creator = await open(ip);
    const { code, hostToken } = await ask(creator, 'host:create', {}, false);
    sockets.splice(sockets.indexOf(creator), 1);
    creator.removeAllListeners('disconnect'); // closed on purpose, not a lost connection
    creator.disconnect();
    const host = await open(ip, code);
    host.on('state', () => out.states++);
    await ask(host, 'host:resume', { code, hostToken }, false);
    const players = [];
    for (let i = 0; i < PLAYERS; i++) {
      const s = await open(ip, code);
      await ask(s, 'player:join', { code, name: `Бот ${i + 1}` }, false);
      players.push(s);
    }
    out.ready++;
    let gameNo = k % 2; // rooms alternate which game they start with
    const startNext = () => later(500 + Math.random() * 1500, () => ask(players[0], 'game:start', { gameId: gameNo++ % 2 ? 'draw' : 'quiz' }, false));
    players.forEach((s, i) => {
      let seen = '';
      let seq = 0;
      let drawing = null;
      s.on('state', (st) => {
        out.states++;
        const g = st.game;
        if (!g) return;
        const key = `${g.game}:${g.phase}:${g.index ?? ''}`;
        if (key === seen) return;
        seen = key;
        clearInterval(drawing);
        if (g.game === 'quiz' && g.phase === 'question') later(1000 + Math.random() * 12_000, () => ask(s, 'game:input', { payload: { answer: Math.floor(Math.random() * 4) } }));
        if (g.game === 'draw' && g.phase === 'draw') {
          // A stroke of 40 points every ~2 s, like a person drawing, then "done" after 40-70 s.
          drawing = setInterval(() => {
            const p = [];
            let x = 200 + Math.random() * 600, y = 200 + Math.random() * 600;
            for (let t = 0; t < 40; t++) p.push(Math.round((x += Math.random() * 20 - 10)), Math.round((y += Math.random() * 20 - 10)));
            ask(s, 'game:input', { payload: { type: 'op', seq: ++seq, op: { kind: 'stroke', stroke: { c: i % 6, w: 1, p } } } });
          }, 1500 + Math.random() * 1000);
          later(40_000 + Math.random() * 30_000, () => {
            clearInterval(drawing);
            ask(s, 'game:input', { payload: { type: 'done', done: true } });
          });
        }
        if (g.game === 'draw' && g.phase === 'guess' && !g.isArtist) {
          for (let t = 0; t < 3; t++) later(2000 + Math.random() * 20_000, () => ask(s, 'game:input', { payload: { type: 'guess', text: ['кот', 'дом', 'самолёт', 'солнце'][Math.floor(Math.random() * 4)] } }));
        }
        if (g.phase === 'final' && i === 0) {
          out.games++;
          later(1500, async () => {
            await ask(players[0], 'game:toLobby', {}, false);
            startNext();
          });
        }
      });
    });
    startNext();
  }

  // Rooms open gradually (about 5 per second per worker) so the ramp itself is not a spike.
  const started = [];
  for (let k = 0; k < rooms; k++) {
    started.push(room(first + k).catch(() => out.errors++));
    await new Promise((r) => setTimeout(r, 200));
  }
  await Promise.all(started);
  out.latencies = []; // measure the steady state only, not the joins
  await new Promise((r) => setTimeout(r, seconds * 1000));
  stopping = true;
  for (const s of sockets) s.disconnect();
  process.send(out, () => process.exit(0));
}
