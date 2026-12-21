import { io } from 'socket.io-client';
import type { Ack } from '../../shared/protocol';

// Same-origin on purpose: works behind https (wss) without any per-domain build.
export const socket = io();

/** Emits an event and resolves with the server ack; never rejects. */
export function request<T extends object = object>(event: string, payload: unknown = {}): Promise<Ack<T> | { ok: false; error: 'offline' | 'timeout' }> {
  return new Promise((resolve) => {
    if (!socket.connected) return resolve({ ok: false, error: 'offline' });
    socket.timeout(8000).emit(event, payload, (err: Error | null, res: Ack<T>) => {
      resolve(err ? { ok: false, error: 'timeout' } : res);
    });
  });
}
