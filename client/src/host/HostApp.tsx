import { useCallback, useRef, useState } from 'react';
import type { HostState } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRoomConnection } from '../hooks';
import { request } from '../socket';
import { Reconnecting } from '../ui';
import { DrawHost } from './DrawHost';
import { useHostFx } from './fx';
import { SoundButton } from './SoundButton';
import { Lobby } from './Lobby';
import { FunnyHost } from './FunnyHost';
import { QuizHost } from './QuizHost';

const KEY = 'veselukha.host';

interface Saved {
  code: string;
  hostToken: string;
}

function readSaved(): Saved | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
    return v && typeof v.code === 'string' && typeof v.hostToken === 'string' ? v : null;
  } catch {
    return null;
  }
}

export function HostApp() {
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  const connect = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const saved = readSaved();
      if (saved) {
        const r = await request('host:resume', saved);
        if (r.ok) return setError(null);
        // Only a dead room justifies a new one; on a transient failure keep the players' room.
        if (r.error !== 'bad_token' && r.error !== 'room_not_found') return setError(errorText(r.error));
        sessionStorage.removeItem(KEY);
      }
      const r = await request<{ code: string; hostToken: string }>('host:create');
      if (r.ok) {
        sessionStorage.setItem(KEY, JSON.stringify({ code: r.code, hostToken: r.hostToken }));
        setError(null);
      } else setError(errorText(r.error));
    } finally {
      busy.current = false;
    }
  }, []);

  const { connected, closedByServer, state } = useRoomConnection<HostState>(() => void connect());
  useHostFx(state);

  const bg = state?.backgrounds.find((b) => b.id === state.background);
  const theme = bg?.url ? 'image' : (bg?.id.replace(/^theme:/, '') ?? 'default');

  return (
    <main className={`host theme-${theme}`}>
      {bg?.url ? <div className="host-bg" style={{ backgroundImage: `url("${bg.url}")` }} aria-hidden="true" /> : null}
      {state?.game?.game === 'quiz' ? (
        <QuizHost state={state} game={state.game} />
      ) : state?.game?.game === 'funny' ? (
        <FunnyHost state={state} game={state.game} />
      ) : state?.game?.game === 'draw' ? (
        <DrawHost state={state} game={state.game} />
      ) : state ? (
        <Lobby state={state} />
      ) : (
        <div className="center">
          <h1 className="logo">Веселуха</h1>
          <p className="muted">{error ?? 'Создаём комнату…'}</p>
          {error ? (
            <button className="btn" onClick={() => void connect()}>
              Повторить
            </button>
          ) : null}
        </div>
      )}
      <SoundButton />
      {!connected || closedByServer ? <Reconnecting closedByServer={closedByServer} /> : null}
    </main>
  );
}
