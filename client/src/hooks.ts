import { useEffect, useMemo, useRef, useState } from 'react';
import type { RoomClosed, RoomState } from '../../shared/protocol';
import { setLang } from './i18n';
import { socket } from './socket';

/**
 * Tracks the socket and the latest `state`. `onConnect` runs on every (re)connect, `onClosed` when the
 * server removes the room (it disconnects the socket right after).
 */
export function useRoomConnection<S extends RoomState>(onConnect: () => void, onClosed: (notice: RoomClosed) => void) {
  const [connected, setConnected] = useState(socket.connected);
  const [closedByServer, setClosedByServer] = useState(false);
  const [state, setState] = useState<S | null>(null);
  const cb = useRef(onConnect);
  cb.current = onConnect;
  const closedCb = useRef(onClosed);
  closedCb.current = onClosed;
  /** The room is gone and the app is reconnecting: the disconnect that follows is expected. */
  const leaving = useRef(false);

  useEffect(() => {
    const onC = () => {
      leaving.current = false;
      setConnected(true);
      setClosedByServer(false);
      cb.current();
    };
    const onD = (reason: string) => {
      // Only our own reconnect (changing the room) does this: no overlay for it.
      if (reason === 'io client disconnect' || leaving.current) return;
      setConnected(false);
      if (reason === 'io server disconnect') setClosedByServer(true);
    };
    const onS = (s: S) => {
      setLang(s.lang ?? 'ru');
      setState(s);
    };
    const onError = () => setConnected(false);
    const onClosedRoom = (notice: RoomClosed) => {
      leaving.current = true;
      closedCb.current(notice);
    };
    socket.on('connect', onC);
    socket.on('disconnect', onD);
    socket.on('state', onS);
    socket.on('connect_error', onError);
    socket.on('closed', onClosedRoom);
    if (socket.connected) onC();
    return () => {
      socket.off('connect', onC);
      socket.off('disconnect', onD);
      socket.off('state', onS);
      socket.off('connect_error', onError);
      socket.off('closed', onClosedRoom);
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
