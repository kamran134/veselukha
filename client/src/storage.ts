/** Browser storage keys and readers, shared by the apps and by the socket's first connection. */

export const HOST_KEY = 'veselukha.host';
export const LAST_CODE_KEY = 'veselukha.lastCode';
export const playerTokenKey = (code: string) => `veselukha.player.${code}`;

export interface HostSession {
  code: string;
  hostToken: string;
}

export function readHostSession(): HostSession | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(HOST_KEY) ?? 'null');
    return v && typeof v.code === 'string' && typeof v.hostToken === 'string' ? v : null;
  } catch {
    return null;
  }
}

export function normCode(s: string): string {
  return s.trim().toUpperCase();
}

/** The room this page belongs to when it loads: the host's stored one, or the phone's `?code=` / last code. */
export function initialRoom(): string | null {
  const path = location.pathname.replace(/\/+$/, '');
  if (path === '/admin') return null;
  try {
    if (path === '/host') return readHostSession()?.code ?? null;
    return normCode(new URLSearchParams(location.search).get('code') ?? '') || localStorage.getItem(LAST_CODE_KEY);
  } catch {
    return null; // storage is blocked
  }
}
