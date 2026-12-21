import type { IncomingHttpHeaders } from 'node:http';

/** Sliding-window counter per key. Entries are pruned so the map cannot grow without bound. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  private recent(key: string): number[] {
    const cutoff = this.now() - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (list.length) this.hits.set(key, list);
    else this.hits.delete(key);
    return list;
  }

  /** True when the key has already used up its allowance in the window. */
  isBlocked(key: string): boolean {
    return this.recent(key).length >= this.limit;
  }

  record(key: string): void {
    const list = this.recent(key);
    list.push(this.now());
    this.hits.set(key, list);
  }

  prune(): void {
    for (const key of [...this.hits.keys()]) this.recent(key);
  }

  size(): number {
    return this.hits.size;
  }
}

/** Client IP; X-Forwarded-For is honoured only when `trustProxy` (number of trusted hops) > 0. */
export function clientIp(headers: IncomingHttpHeaders, remoteAddress: string | undefined, trustProxy: number): string {
  if (trustProxy > 0) {
    const raw = headers['x-forwarded-for'];
    const parts = (Array.isArray(raw) ? raw.join(',') : (raw ?? ''))
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const ip = parts[parts.length - trustProxy];
    if (ip) return ip;
  }
  return remoteAddress ?? 'unknown';
}

/**
 * Socket.IO `allowRequest` check: another site's page may not open a socket. Browsers omit Origin on
 * same-origin GET (the first polling request) and always send it cross-origin and for WebSocket, so a
 * missing header is accepted.
 */
export function isOriginAllowed(origin: string | undefined, publicUrl: string): boolean {
  if (origin === undefined) return true;
  try {
    return new URL(origin).origin === new URL(publicUrl).origin;
  } catch {
    return false;
  }
}
