import { createApp } from './app';
import { loadConfig } from './config';
import { pickLanAddress } from './lan';

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`Configuration error: ${(err as Error).message}`);
  process.exit(1);
}

let app;
try {
  app = createApp({
    publicUrl: config.publicUrl,
    production: config.production,
    trustProxy: config.trustProxy,
    dataDir: config.dataDir,
    adminPassword: config.adminPassword,
  });
} catch (err) {
  console.error(`Startup error: ${(err as Error).message}`);
  process.exit(1);
}
const { server, close } = app;

server.listen(config.port, '0.0.0.0', () => {
  console.log(`Veselukha listening on 0.0.0.0:${config.port} (${config.production ? 'production' : 'local'})`);
  console.log(`Admin page: ${config.adminPassword ? 'on (/admin)' : 'off (ADMIN_PASSWORD is not set)'}; data in ${config.dataDir}`);
  if (config.publicUrl) console.log(`Public URL: ${config.publicUrl}`);
  else {
    console.log(`Host screen: http://localhost:${config.port}/host`);
    const lan = pickLanAddress();
    if (lan) console.log(`Phones:      http://${lan}:${config.port}`);
  }
});

let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    console.log(`${sig} received, shutting down`);
    setTimeout(() => process.exit(1), 10_000).unref();
    void close().then(() => process.exit(0));
  });
}
