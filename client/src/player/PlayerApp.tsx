import { useCallback, useRef, useState, type FormEvent } from 'react';
import { MAX_PLAYERS, NAME_MAX, type GamePlayerView, type PlayerState } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRoomConnection } from '../hooks';
import { chooseLang, t as dict, useT } from '../i18n';
import { LangSwitch } from '../LangSwitch';
import { leaveRoom, request, switchRoom } from '../socket';
import { LAST_CODE_KEY, normCode, playerTokenKey } from '../storage';
import { Chip, Reconnecting, ReloadNotice } from '../ui';
import { ChainPlayer } from './ChainPlayer';
import { DrawPlayer } from './DrawPlayer';
import { FunnyPlayer } from './FunnyPlayer';
import { LiePlayer } from './LiePlayer';
import { QuizPlayer } from './QuizPlayer';
import { SpyPlayer } from './SpyPlayer';
import { TopPlayer } from './TopPlayer';
import { WhoPlayer } from './WhoPlayer';

export function PlayerApp() {
  const t = useT();
  const [booting, setBooting] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState(() => normCode(new URLSearchParams(location.search).get('code') ?? ''));
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const stateCode = useRef<string | null>(null);
  const resuming = useRef(false);
  /** A join is switching rooms: the reconnect it causes must not resume the previous room. */
  const joining = useRef(false);
  const lastName = useRef('');

  const resume = useCallback(async () => {
    if (resuming.current || joining.current) return;
    resuming.current = true;
    try {
      const wanted = stateCode.current ?? normCode(new URLSearchParams(location.search).get('code') ?? '');
      const candidate = wanted || localStorage.getItem(LAST_CODE_KEY) || '';
      const token = candidate ? localStorage.getItem(playerTokenKey(candidate)) : null;
      if (!candidate || !token) return;
      await switchRoom(candidate);
      const r = await request('player:resume', { code: candidate, playerToken: token });
      if (!r.ok) {
        if (r.error === 'bad_token' || r.error === 'room_not_found') {
          localStorage.removeItem(playerTokenKey(candidate));
          stateCode.current = null;
          setState(null);
          setError(dict().player.roomGone);
        } else setError(errorText(r.error));
      }
    } finally {
      resuming.current = false;
      setBooting(false);
    }
  }, []);

  const onClosed = () => {
    const gone = stateCode.current;
    if (gone) localStorage.removeItem(playerTokenKey(gone));
    localStorage.removeItem(LAST_CODE_KEY);
    history.replaceState(null, '', '/');
    stateCode.current = null;
    setState(null);
    setCode('');
    setName((n) => n || lastName.current);
    setError(dict().player.updated);
    leaveRoom(); // the server is about to drop this connection; come back without a room
  };

  const { connected, closedByServer, state, setState } = useRoomConnection<PlayerState>(() => void resume(), onClosed);
  stateCode.current = state?.code ?? stateCode.current;
  lastName.current = state?.you.name ?? lastName.current;

  const join = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    joining.current = true;
    await switchRoom(code);
    const r = await request<{ code: string; playerToken: string }>('player:join', { code: normCode(code), name });
    joining.current = false;
    setBusy(false);
    if (r.ok) {
      localStorage.setItem(playerTokenKey(r.code), r.playerToken);
      localStorage.setItem(LAST_CODE_KEY, r.code);
      history.replaceState(null, '', '/');
    } else setError(errorText(r.error));
  };

  const drawing = (state?.game?.game === 'draw' || state?.game?.game === 'chain') && state.game.phase === 'draw';
  let body;
  if (state) body = <Room state={state} />;
  else if (booting && connected) body = <div className="center"><div className="spinner" /><p>{t.connection.connecting}</p></div>;
  else
    body = (
      <form className="landing" onSubmit={(e) => void join(e)}>
        <LangSwitch onPick={chooseLang} />
        <h1 className="logo">{t.brand}</h1>
        <label className="field">
          <span>{t.player.code}</span>
          <input
            className="input code-input"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            maxLength={4}
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="ABCD"
          />
        </label>
        <label className="field">
          <span>{t.player.name}</span>
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={NAME_MAX}
            autoComplete="off"
            placeholder={t.player.namePlaceholder}
          />
        </label>
        {error ? <p className="error">{error}</p> : null}
        <button className="btn btn-big" disabled={busy || code.trim().length < 4 || name.trim().length < 1}>
          {t.player.join}
        </button>
        <p className="or">{t.player.or}</p>
        <a className="btn btn-alt" href="/host">
          {t.player.create}
        </a>
      </form>
    );

  return (
    <main className={`player${drawing ? ' player-draw' : ''}`}>
      {body}
      {!connected || closedByServer ? <Reconnecting closedByServer={closedByServer} /> : null}
    </main>
  );
}

function GameScreen({ state, game }: { state: PlayerState; game: GamePlayerView }) {
  switch (game.game) {
    case 'quiz':
      return <QuizPlayer state={state} game={game} />;
    case 'funny':
      return <FunnyPlayer state={state} game={game} />;
    case 'draw':
      return <DrawPlayer state={state} game={game} />;
    case 'who':
      return <WhoPlayer state={state} game={game} />;
    case 'lie':
      return <LiePlayer state={state} game={game} />;
    case 'spy':
      return <SpyPlayer state={state} game={game} />;
    case 'top':
      return <TopPlayer state={state} game={game} />;
    case 'chain':
      return <ChainPlayer state={state} game={game} />;
    default:
      return <ReloadNotice />;
  }
}

function Room({ state }: { state: PlayerState }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const connectedCount = state.players.filter((p) => p.connected).length;

  const start = async (gameId: string) => {
    const r = await request('game:start', { gameId });
    setError(r.ok ? null : errorText(r.error));
  };

  return (
    <div className="room">
      <header className="me-bar">
        <span className="me-dot" style={{ background: state.you.color }} />
        <strong>{state.you.name}</strong>
        <span className="muted">{t.player.room(state.code)}</span>
      </header>
      {state.paused ? <p className="notice">{t.player.paused}</p> : null}
      {state.game ? (
        <GameScreen state={state} game={state.game} />
      ) : (
        <div className="lobby-phone">
          <h2>{t.player.waitingStart}</h2>
          <p className="label">
            {t.common.players(state.players.length, MAX_PLAYERS)}
          </p>
          <div className="chips">
            {state.players.map((p) => (
              <Chip key={p.id} player={p} />
            ))}
          </div>
          {state.you.vip ? (
            <div className="vip-box">
              <p>{t.player.vip}</p>
              {state.games.map((g) => (
                <div key={g.id} className="vip-game">
                  <button className="btn btn-big" disabled={!g.canStart} onClick={() => void start(g.id)}>
                    {g.title}
                    {g.enabled ? '' : ` — ${t.common.soon}`}
                  </button>
                  <p className="hint">{g.description}</p>
                  {g.enabled && connectedCount < g.minPlayers ? (
                    <p className="hint need">
                      {t.common.needPlayers(g.minPlayers)}
                    </p>
                  ) : null}
                </div>
              ))}
              {error ? <p className="error">{error}</p> : null}
            </div>
          ) : (
            <p className="hint">{t.player.notVip}</p>
          )}
        </div>
      )}
    </div>
  );
}
