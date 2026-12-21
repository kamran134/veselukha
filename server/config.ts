import path from 'node:path';

export interface Config {
  port: number;
  production: boolean;
  publicUrl?: string;
  trustProxy: number;
  /** Most rooms at once; more are refused with `server_busy`. */
  maxRooms: number;
  /** Directory for mutable data (edited content, uploaded backgrounds). */
  dataDir: string;
  /** Unset: the admin page is switched off. */
  adminPassword?: string;
  /** PostgreSQL connection string; unset: file content store, no game history. */
  databaseUrl?: string;
}

export const ADMIN_PASSWORD_MIN = 12;

/** Reads and validates the environment. Throws an Error with a human-readable message. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === 'production';
  const rawUrl = env.PUBLIC_URL?.trim();
  let publicUrl: string | undefined;
  if (rawUrl) {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new Error(`PUBLIC_URL is not a valid URL: "${rawUrl}" (expected e.g. https://example.com)`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('PUBLIC_URL must start with http:// or https://');
    publicUrl = url.origin + url.pathname.replace(/\/+$/, '');
  } else if (production) {
    throw new Error('PUBLIC_URL is required when NODE_ENV=production (e.g. PUBLIC_URL=https://example.com)');
  }

  const trustRaw = env.TRUST_PROXY?.trim() ?? '';
  const trustProxy = trustRaw === '' ? 0 : Number(trustRaw);
  if (!Number.isInteger(trustProxy) || trustProxy < 0) throw new Error('TRUST_PROXY must be a non-negative integer (number of proxy hops)');

  const portRaw = env.PORT?.trim();
  const port = portRaw ? Number(portRaw) : 3000;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer between 0 and 65535');

  const dataDir = path.resolve(env.DATA_DIR?.trim() || './data');

  const adminPassword = env.ADMIN_PASSWORD || undefined;
  if (adminPassword !== undefined && adminPassword.length < ADMIN_PASSWORD_MIN) {
    throw new Error(`ADMIN_PASSWORD must be at least ${ADMIN_PASSWORD_MIN} characters (or unset to switch the admin page off)`);
  }

  const databaseUrl = env.DATABASE_URL?.trim() || undefined;
  if (databaseUrl !== undefined && !/^postgres(ql)?:\/\//.test(databaseUrl)) {
    throw new Error('DATABASE_URL must start with postgres:// or postgresql:// (or be unset to run without a database)');
  }

  const roomsRaw = env.MAX_ROOMS?.trim() ?? '';
  const maxRooms = roomsRaw === '' ? 200 : Number(roomsRaw);
  if (!Number.isInteger(maxRooms) || maxRooms < 1 || maxRooms > 10_000) throw new Error('MAX_ROOMS must be an integer between 1 and 10000');

  return { port, production, publicUrl, trustProxy, maxRooms, dataDir, adminPassword, databaseUrl };
}
