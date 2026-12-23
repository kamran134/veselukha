import { useCallback, useEffect, useRef, useState } from 'react';
import type { GameHostView, HostState } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRoomConnection } from '../hooks';
import { getLang, useT } from '../i18n';
import { leaveRoom, reconnect, request, switchRoom } from '../socket';
import { HOST_KEY, readHostSession } from '../storage';
import { Reconnecting, ReloadNotice } from '../ui';
import { ChainHost } from './ChainHost';
import { DrawHost } from './DrawHost';
import { useHostFx } from './fx';
import { SoundButton } from './SoundButton';
import { Lobby } from './Lobby';
import { FunnyHost } from './FunnyHost';
import { LieHost } from './LieHost';
import { SpyHost } from './SpyHost';
import { TopHost } from './TopHost';
import { QuizHost } from './QuizHost';
import { WhoHost } from './WhoHost';

const BANNER_MS = 15_000;

function GameScreen({ state, game }: { state: HostState; game: GameHostView }) {
  switch (game.game) {
    case 'quiz':
      return <QuizHost state={state} game={game} />;
    case 'funny':
      return <FunnyHost state={state} game={game} />;
    case 'draw':
      return <DrawHost state={state} game={game} />;
    case 'who':
      return <WhoHost state={state} game={game} />;
    case 'lie':
      return <LieHost state={state} game={game} />;
    case 'spy':
      return <SpyHost state={state} game={game} />;
    case 'top':
      return <TopHost state={state} game={game} />;
    case 'chain':
      return <ChainHost state={state} game={game} />;
    default:
      return <ReloadNotice />;
  }
}

export function HostApp() {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  /** Set when the server closed the room for an update: the next new room is announced. */
  const updated = useRef(false);
  const [banner, setBanner] = useState<string | null>(null);

  useEffect(() => {
    if (!banner) return;
    const id = setTimeout(() => setBanner(null), BANNER_MS);
    return () => clearTimeout(id);
  }, [banner]);

  const connect = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const saved = readHostSession();
      if (saved) {
        await switchRoom(saved.code);
        const r = await request('host:resume', saved);
        if (r.ok) return setError(null);
        // Only a dead room justifies a new one; on a transient failure keep the players' room.
        if (r.error !== 'bad_token' && r.error !== 'room_not_found') return setError(errorText(r.error));
        sessionStorage.removeItem(HOST_KEY);
      }
      await switchRoom(null); // no room yet: any process may create it
      const r = await request<{ code: string; hostToken: string }>('host:create', { lang: getLang() });
      if (!r.ok) return setError(errorText(r.error));
      const session = { code: r.code, hostToken: r.hostToken };
      sessionStorage.setItem(HOST_KEY, JSON.stringify(session));
      setError(null);
      if (updated.current) {
        updated.current = false;
        setBanner(r.code);
      }
      // Reconnect under the new code, so that the connection is routed like the players' ones. The
      // `connect` it causes is ignored while busy, hence the resume here.
      await switchRoom(r.code);
      const back = await request('host:resume', session);
      if (!back.ok) setError(errorText(back.error));
    } finally {
      busy.current = false;
    }
  }, []);

  const onClosed = () => {
    sessionStorage.removeItem(HOST_KEY);
    updated.current = true;
    setState(null);
    leaveRoom(); // without a room; `connect` then creates a new one
  };
  const { connected, closedByServer, state, setState } = useRoomConnection<HostState>(() => void connect(), onClosed);
  useHostFx(state);

  const bg = state?.backgrounds.find((b) => b.id === state.background);
  const theme = bg?.url ? 'image' : (bg?.id.replace(/^theme:/, '') ?? 'default');

  return (
    <main className={`host theme-${theme}`}>
      {bg?.url ? <div className="host-bg" style={{ backgroundImage: `url("${bg.url}")` }} aria-hidden="true" /> : null}
      {state?.game ? (
        <GameScreen state={state} game={state.game} />
      ) : state ? (
        <Lobby state={state} />
      ) : (
        <div className="center">
          <h1 className="logo">{t.brand}</h1>
          <p className="muted">{error ?? t.host.creating}</p>
          {error ? (
            <button className="btn" onClick={() => reconnect()}>
              {t.common.retry}
            </button>
          ) : null}
        </div>
      )}
      {banner ? (
        <p className="notice host-banner" role="status">
          {t.host.updated(banner)}
        </p>
      ) : null}
      <SoundButton />
      {!connected || closedByServer ? <Reconnecting closedByServer={closedByServer} /> : null}
    </main>
  );
}
