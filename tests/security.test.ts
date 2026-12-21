import { describe, expect, it } from 'vitest';
import { loadConfig } from '../server/config';
import { createApp } from '../server/app';
import { RateLimiter, clientIp, isOriginAllowed } from '../server/security';
import { FakeClock, fakeQuestions } from './helpers';

describe('RateLimiter', () => {
  it('blocks after the limit and recovers after the window; state is pruned', () => {
    const clock = new FakeClock();
    const rl = new RateLimiter(3, 60_000, clock.now);
    for (let i = 0; i < 3; i++) {
      expect(rl.isBlocked('ip')).toBe(false);
      rl.record('ip');
    }
    expect(rl.isBlocked('ip')).toBe(true);
    expect(rl.isBlocked('other')).toBe(false);
    clock.advance(60_001);
    expect(rl.isBlocked('ip')).toBe(false);
    rl.record('x');
    rl.record('y');
    clock.advance(61_000);
    rl.prune();
    expect(rl.size()).toBe(0);
  });
});

describe('clientIp', () => {
  it('ignores X-Forwarded-For unless TRUST_PROXY is set', () => {
    const h = { 'x-forwarded-for': '1.1.1.1, 2.2.2.2' };
    expect(clientIp(h, '9.9.9.9', 0)).toBe('9.9.9.9');
    expect(clientIp(h, '9.9.9.9', 1)).toBe('2.2.2.2');
    expect(clientIp(h, '9.9.9.9', 2)).toBe('1.1.1.1');
    expect(clientIp({}, '9.9.9.9', 1)).toBe('9.9.9.9');
  });
});

describe('origin check', () => {
  it('accepts only the PUBLIC_URL origin', () => {
    expect(isOriginAllowed('https://example.com', 'https://example.com')).toBe(true);
    expect(isOriginAllowed('https://example.com', 'https://example.com/')).toBe(true);
    expect(isOriginAllowed('https://evil.com', 'https://example.com')).toBe(false);
    expect(isOriginAllowed('http://example.com', 'https://example.com')).toBe(false);
    expect(isOriginAllowed('https://example.com.evil.com', 'https://example.com')).toBe(false);
    expect(isOriginAllowed('', 'https://example.com')).toBe(false);
    expect(isOriginAllowed('null', 'https://example.com')).toBe(false);
    // Browsers send no Origin on same-origin GET: rejecting it would lock every player out.
    expect(isOriginAllowed(undefined, 'https://example.com')).toBe(true);
    expect(isOriginAllowed('not a url', 'https://example.com')).toBe(false);
  });
});

describe('startup configuration', () => {
  it('refuses production without PUBLIC_URL', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/PUBLIC_URL is required/);
    expect(() => createApp({ production: true, questions: fakeQuestions(5) })).toThrow(/PUBLIC_URL/);
  });
  it('accepts production with PUBLIC_URL and local runs without it', () => {
    expect(loadConfig({ NODE_ENV: 'production', PUBLIC_URL: 'https://example.com/' })).toMatchObject({
      production: true,
      publicUrl: 'https://example.com',
      trustProxy: 0,
      port: 3000,
    });
    expect(loadConfig({})).toMatchObject({ production: false, publicUrl: undefined });
  });
  it('validates PUBLIC_URL, TRUST_PROXY and PORT', () => {
    expect(() => loadConfig({ PUBLIC_URL: 'nope' })).toThrow(/valid URL/);
    expect(() => loadConfig({ PUBLIC_URL: 'ftp://x.com' })).toThrow(/http/);
    expect(() => loadConfig({ TRUST_PROXY: '-1' })).toThrow(/TRUST_PROXY/);
    expect(loadConfig({ TRUST_PROXY: '1', PORT: '8080' })).toMatchObject({ trustProxy: 1, port: 8080 });
  });
});
