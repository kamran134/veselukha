import { io } from 'socket.io-client';
import { CODE_ALPHABET, CODE_LENGTH, type Ack } from '../../shared/protocol';
import { initialRoom, normCode } from './storage';

const CONNECT_WAIT_MS = 8000;

/** The normalised code, or null for anything that cannot be a room code. */
function roomCode(code: string | null): string | null {
  const c = normCode(code ?? '');
  return c.length === CODE_LENGTH && [...c].every((ch) => CODE_ALPHABET.includes(ch)) ? c : null;
}

const query = (code: string | null): Record<string, string> => (code ? { room: code } : {});

// The `room` query lets the reverse proxy send the connection to the process that holds the room.
let current = roomCode(initialRoom());

// Same-origin on purpose: works behind https (wss) without any per-domain build.
export const socket = io({ query: query(current) });

/** Drops the connection and opens a new one with the current query. */
export function reconnect(): void {
  socket.disconnect().connect();
}

/** After the server removed the room: forget it and connect again, to whichever process takes new rooms. */
export function leaveRoom(): void {
  current = null;
  socket.io.opts.query = query(null);
  // Not at once: this is called from the `closed` handler, and the server's disconnect packet may already be
  // queued behind it. A reconnect in the same tick would deliver that packet to the new connection.
  setTimeout(reconnect, 0);
}

/**
 * Makes the connection carry `code` (null: no room), reconnecting when that changes it. Resolves once
 * connected, or after a while without a connection (`request` then reports `offline`).
 */
export function switchRoom(code: string | null): Promise<void> {
  const room = roomCode(code);
  if (room === current) return Promise.resolve();
  current = room;
  socket.io.opts.query = query(room);
  reconnect();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      socket.off('connect', done);
      resolve();
    };
    const timer = setTimeout(done, CONNECT_WAIT_MS);
    socket.on('connect', done);
  });
}

/** Emits an event and resolves with the server ack; never rejects. */
export function request<T extends object = object>(event: string, payload: unknown = {}): Promise<Ack<T> | { ok: false; error: 'offline' | 'timeout' }> {
  return new Promise((resolve) => {
    if (!socket.connected) return resolve({ ok: false, error: 'offline' });
    socket.timeout(8000).emit(event, payload, (err: Error | null, res: Ack<T>) => {
      resolve(err ? { ok: false, error: 'timeout' } : res);
    });
  });
}
