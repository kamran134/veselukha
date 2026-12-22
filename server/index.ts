import { createApp } from './app';
import { loadConfig } from './config';
import { PgDb, type Db } from './db/db';
import { pickLanAddress } from './lan';

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`Configuration error: ${(err as Error).message}`);
  process.exit(1);
}

const db: Db | undefined = config.databaseUrl ? new PgDb(config.databaseUrl) : undefined;

let app;
try {
  app = createApp({
    publicUrl: config.publicUrl,
    production: config.production,
    trustProxy: config.trustProxy,
    limits: { maxRooms: config.maxRooms },
    instanceSlot: config.instanceSlot,
    drainMaxMs: config.drainMaxMs,
    onDrained: () => shutdown('drained'),
    dataDir: config.dataDir,
    adminPassword: config.adminPassword,
    db,
  });
} catch (err) {
  console.error(`Startup error: ${(err as Error).message}`);
  process.exit(1);
}
const { server, close } = app;

try {
  await app.ready; // migrations and content must be in place before the first player can connect
} catch (err) {
  console.error(`Database startup failed: ${(err as Error).message}`);
  await db?.close().catch(() => {});
  process.exit(1);
}

server.listen(config.port, '0.0.0.0', () => {
  console.log(`Veselukha listening on 0.0.0.0:${config.port} (${config.production ? 'production' : 'local'}${config.instanceSlot === undefined ? '' : `, slot ${config.instanceSlot}`})`);
  console.log(`Admin page: ${config.adminPassword ? 'on (/admin)' : 'off (ADMIN_PASSWORD is not set)'}; data in ${config.dataDir}; database: ${db ? 'on' : 'off (no DATABASE_URL, game history is not kept)'}`);
  if (config.publicUrl) console.log(`Public URL: ${config.publicUrl}`);
  else {
    console.log(`Host screen: http://localhost:${config.port}/host`);
    const lan = pickLanAddress();
    if (lan) console.log(`Phones:      http://${lan}:${config.port}`);
  }
});

let stopping = false;
function shutdown(reason: string): void {
  if (stopping) return;
  stopping = true;
  console.log(`${reason}, shutting down`);
  setTimeout(() => process.exit(1), 10_000).unref();
  void close()
    .then(() => db?.close())
    .catch(() => {})
    .then(() => process.exit(0));
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => shutdown(`${sig} received`));
// Sent by the deploy script to the old version: finish the running games, then exit. Windows has no SIGUSR2.
if (process.platform !== 'win32') {
  process.on('SIGUSR2', () => {
    console.log('SIGUSR2 received, draining');
    app.drain();
  });
}
