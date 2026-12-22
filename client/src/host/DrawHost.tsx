import { useState } from 'react';
import type { DrawHostView, HostState } from '../../../shared/protocol';
import { DrawingBoard } from '../DrawingSvg';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';
import { Chip, TimerBar, letterCount } from '../ui';
import { Confetti } from './Confetti';
import { useRecordBadges } from './records';
import { Standings } from './Standings';

export function DrawHost({ state, game }: { state: HostState; game: DrawHostView }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const recordIds = useRecordBadges('draw', game.standings, game.phase === 'final' && !game.noDrawings);
  const { fraction, ms } = useRemaining(game, false);
  const byId = new Map(state.players.map((p) => [p.id, p]));
  const connected = state.players.filter((p) => p.connected);
  const winners = game.standings.filter((s) => s.place === 1);
  const timed = game.phase === 'draw' || game.phase === 'guess';
  const urgent = timed && ms > 0 && ms <= 5000;
  const secs = Math.ceil(ms / 1000);
  const artist = game.artistId ? byId.get(game.artistId) : undefined;

  const toLobby = async () => {
    const r = await request('game:toLobby');
    setError(r.ok ? null : errorText(r.error));
  };

  return (
    <div className="draw-host">
      {game.phase !== 'final' ? (
        <header className="q-head">
          <span className="pill">{game.phase === 'draw' ? t.draw.drawing : t.draw.drawingOf(game.index, game.total)}</span>
          {timed ? (
            <span key={urgent ? secs : 'calm'} className={`seconds${urgent ? ' urgent' : ''}`}>
              {secs}
            </span>
          ) : null}
        </header>
      ) : null}
      {timed ? <TimerBar fraction={fraction} urgent={urgent} /> : null}

      {game.phase === 'draw' ? (
        <>
          <h1 className="f-prompt f-prompt-big">{t.draw.drawOnPhones}</h1>
          <p className="f-lead">{t.draw.lead}</p>
          <div className="answered">
            <span className="label">
              {t.draw.ready(game.finished.length, connected.length)}
            </span>
            <span className="chips">
              {state.players
                .filter((p) => game.finished.includes(p.id))
                .map((p) => (
                  <Chip key={p.id} player={p} />
                ))}
            </span>
          </div>
        </>
      ) : null}

      {game.phase === 'guess' ? (
        <div className="d-stage">
          <DrawingBoard strokes={game.strokes} />
          <div className="d-side">
            <div className="d-artist">
              <span className="label">{t.draw.draws}</span>
              {artist ? <Chip player={artist} /> : null}
            </div>
            <div key={game.index} className="d-pattern" aria-label={t.draw.word}>
              {game.pattern}
            </div>
            <span className="label">{t.draw.letters(letterCount(game.pattern))}</span>
            <div className="d-guessed">
              <span className="label">
                {t.draw.guessed(game.guessed.length, Math.max(0, connected.length - (artist?.connected ? 1 : 0)))}
              </span>
              <span className="chips">
                {state.players
                  .filter((p) => game.guessed.includes(p.id))
                  .map((p) => (
                    <Chip key={p.id} player={p} />
                  ))}
              </span>
            </div>
            <ul className="d-feed">
              {game.feed.slice(-6).map((f, i) => {
                const p = byId.get(f.playerId);
                return (
                  <li key={i} className={f.close ? 'd-close' : ''}>
                    <i className="dot" style={{ background: p?.color }} />
                    <b>{p?.name}</b>
                    <span className="d-feed-text">{f.close ? t.draw.closeFeed : f.text}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      ) : null}

      {game.phase === 'reveal' && game.reveal ? (
        <div className="d-stage">
          <DrawingBoard strokes={game.strokes} />
          <div className="d-side">
            <span className="label">{t.draw.itWas}</span>
            <div key={game.index} className="d-word">
              {game.reveal.word}
            </div>
            {artist ? (
              <div className="d-artist">
                <span className="label">{t.draw.artist}</span>
                <Chip player={artist} extra={game.reveal.artistPoints > 0 ? `+${game.reveal.artistPoints}` : undefined} />
              </div>
            ) : null}
            {game.reveal.guessers.length === 0 ? (
              <p className="f-lead f-nobody">{t.draw.nobodyGuessed}</p>
            ) : (
              <ul className="d-feed d-gains">
                {game.reveal.guessers.map((g, i) => {
                  const p = byId.get(g.id);
                  return (
                    <li key={g.id} className="stagger" style={{ '--i': i } as React.CSSProperties}>
                      <i className="dot" style={{ background: p?.color }} />
                      <b>{p?.name}</b>
                      <span className="d-feed-text">+{g.points}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      ) : null}

      {game.phase === 'final' ? (
        <>
          {game.noDrawings ? null : <Confetti colors={state.players.map((p) => p.color)} />}
          {game.noDrawings ? (
            <h1 className="q-text">{t.draw.noDrawings}</h1>
          ) : (
            <h1 className="q-text bounce-in">
              {t.common.winners(winners.map((w) => w.name))}
            </h1>
          )}
          <Standings rows={game.standings} records={recordIds} />
          <div className="final-actions">
            <button className="btn btn-big" onClick={() => void toLobby()}>
              {t.common.toLobby}
            </button>
            {error ? <p className="hint">{error}</p> : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
