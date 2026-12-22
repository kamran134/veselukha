import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

type Listener = (...args: unknown[]) => void;

/** What a Socket.IO request says about itself; both null for any other request. */
export interface SocketQuery {
  room: string | null;
  /** Session id of an already open Engine.IO connection (long polling and the upgrade to WebSocket). */
  sid: string | null;
}

function socketQuery(req: IncomingMessage): SocketQuery {
  const url = req.url ?? '';
  const query = url.indexOf('?');
  if (!url.startsWith('/socket.io/') || query < 0) return { room: null, sid: null };
  const params = new URLSearchParams(url.slice(query + 1));
  return { room: params.get('room'), sid: params.get('sid') };
}

/**
 * Puts one wrapper in front of the server's `request` and `upgrade` listeners (call it after Socket.IO has
 * attached). `refuses` decides on 503, which makes the reverse proxy try another process. Established
 * WebSockets never pass through here again.
 */
export function refuseWhileDraining(server: Server, refuses: (query: SocketQuery) => boolean, draining: () => boolean): void {
  wrap(server, 'request', (next, req, res: ServerResponse) => {
    if (!refuses(socketQuery(req))) return next();
    const health = (req.url ?? '').split('?')[0] === '/healthz';
    const body = health ? JSON.stringify({ draining: draining() }) : 'Server is being updated';
    res.writeHead(503, {
      'Content-Type': health ? 'application/json' : 'text/plain',
      'Content-Length': Buffer.byteLength(body),
      'Retry-After': '1',
      Connection: 'close',
    });
    res.end(body);
  });
  wrap(server, 'upgrade', (next, req, socket: Duplex) => {
    if (!refuses(socketQuery(req))) return next();
    socket.on('error', () => {}); // the client may already be gone
    socket.end('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 1\r\nConnection: close\r\nContent-Length: 0\r\n\r\n', () => socket.destroy());
  });
}

function wrap<T>(server: Server, event: 'request' | 'upgrade', gate: (next: () => void, req: IncomingMessage, target: T) => void): void {
  const listeners = server.listeners(event) as Listener[];
  server.removeAllListeners(event);
  server.on(event, (req: IncomingMessage, ...rest: unknown[]) => {
    const next = () => {
      for (const listener of listeners) listener.call(server, req, ...rest);
    };
    gate(next, req, rest[0] as T);
  });
}
