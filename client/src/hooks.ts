import { useEffect, useMemo, useRef, useState } from 'react';
import type { RoomState } from '../../shared/protocol';
import { socket } from './socket';

/** Tracks the socket and the latest `state`. `onConnect` runs on every (re)connect. */
export function useRoomConnection<S extends RoomState>(onConnect: () => void) {
  const [connected, setConnected] = useState(socket.connected);
  const [closedByServer, setClosedByServer] = useState(false);
  const [state, setState] = useState<S | null>(null);
  const cb = useRef(onConnect);
  cb.current = onConnect;

  useEffect(() => {
    const onC = () => {
      setConnected(true);
      setClosedByServer(false);
      cb.current();
    };
    const onD = (reason: string) => {
      setConnected(false);
      if (reason === 'io server disconnect') setClosedByServer(true);
    };
    const onS = (s: S) => setState(s);
    socket.on('connect', onC);
    socket.on('disconnect', onD);
    socket.on('state', onS);
    if (socket.connected) onC();
    return () => {
      socket.off('connect', onC);
      socket.off('disconnect', onD);
      socket.off('state', onS);
    };
  }, []);

  return { connected, closedByServer, state, setState };
}

/** Remaining time that counts down locally from the value in the last received view. */
export function useRemaining(view: { remainingMs: number; durationMs: number } | null, frozen: boolean) {
  const receivedAt = useMemo(() => performance.now(), [view]);
  const [, tick] = useState(0);
  useEffect(() => {
    if (frozen) return;
    const id = setInterval(() => tick((n) => n + 1), 100);
    return () => clearInterval(id);
  }, [frozen]);
  if (!view) return { ms: 0, fraction: 0 };
  const ms = frozen ? view.remainingMs : Math.max(0, view.remainingMs - (performance.now() - receivedAt));
  return { ms, fraction: view.durationMs > 0 ? Math.min(1, ms / view.durationMs) : 0 };
}
