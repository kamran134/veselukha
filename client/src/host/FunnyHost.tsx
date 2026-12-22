import { useState } from 'react';
import type { FunnyHostView, HostState } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';
import { Chip, TimerBar } from '../ui';
import { Confetti } from './Confetti';
import { useRecordBadges } from './records';
import { Standings } from './Standings';

export function FunnyHost({ state, game }: { state: HostState; game: FunnyHostView }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const recordIds = useRecordBadges('funny', game.standings, game.phase === 'final');
  const { fraction, ms } = useRemaining(game, false);
  const byId = new Map(state.players.map((p) => [p.id, p]));
  const connected = state.players.filter((p) => p.connected);
  const winners = game.standings.filter((s) => s.place === 1);
  const timed = game.phase === 'write' || game.phase === 'vote';
  const urgent = timed && ms > 0 && ms <= 5000;
  const secs = Math.ceil(ms / 1000);
  const dense = game.phase === 'vote' || game.phase === 'reveal';

  const toLobby = async () => {
    const r = await request('game:toLobby');
    setError(r.ok ? null : errorText(r.error));
  };

  return (
    <div className={`funny-host${dense ? ' funny-dense' : ''}`}>
      {game.phase !== 'final' ? (
        <header className="q-head">
          <span className="pill">
            {t.common.round(game.index, game.total)}
          </span>
          {game.doubled ? <span className="pill pill-alt">{t.common.lastRound}</span> : null}
          {timed ? (
            <span key={urgent ? secs : 'calm'} className={`seconds${urgent ? ' urgent' : ''}`}>
              {secs}
            </span>
          ) : null}
        </header>
      ) : null}
      {timed ? <TimerBar fraction={fraction} urgent={urgent} /> : null}

      {game.prompt ? <h1 key={game.index} className={game.phase === 'write' ? 'f-prompt f-prompt-big' : 'f-prompt'}>{game.prompt}</h1> : null}

      {game.phase === 'write' ? (
        <>
          <p className="f-lead">{t.funny.writeOnPhones}</p>
          <div className="answered">
            <span className="label">
              {t.common.answered(game.submitted.length, connected.length)}
            </span>
            <span className="chips">
              {state.players
                .filter((p) => game.submitted.includes(p.id))
                .map((p) => (
                  <Chip key={p.id} player={p} />
                ))}
            </span>
          </div>
        </>
      ) : null}

      {game.phase === 'vote' ? (
        <>
          <div className="f-vote-info">
            <span className="label">
              {t.funny.voteOnPhones(game.votesAllowed)}
            </span>
            <span className="label">
              {t.funny.voted(game.voted.length, connected.length)}
            </span>
          </div>
          <div className="f-cards">
            {game.answers.map((a) => (
              <div key={a.id} className="f-card">
                {a.text}
              </div>
            ))}
          </div>
          <span className="chips f-voted">
            {state.players
              .filter((p) => game.voted.includes(p.id))
              .map((p) => (
                <Chip key={p.id} player={p} />
              ))}
          </span>
        </>
      ) : null}

      {game.phase === 'reveal' && game.reveal ? (
        game.reveal.nobody ? (
          <p className="f-lead f-nobody">{t.funny.nobody}</p>
        ) : (
          <div className="f-rows">
            {game.reveal.answers.map((a, i) => {
              const author = byId.get(a.authorId);
              return (
                <div key={a.id} className={`f-row${a.top ? ' f-top' : ''}`} style={{ '--i': i } as React.CSSProperties}>
                  <span className="f-points">+{a.points}</span>
                  <span className="f-text">
                    {a.top ? <span className="crown">👑</span> : null}
                    {a.top ? ' ' : ''}
                    {a.text}
                  </span>
                  <span className="f-who">
                    {author ? <Chip player={{ name: author.name, color: author.color }} extra={t.funny.author} /> : null}
                    {a.voterIds.map((id) => {
                      const p = byId.get(id);
                      return p ? <Chip key={id} player={{ name: p.name, color: p.color }} /> : null;
                    })}
                  </span>
                </div>
              );
            })}
          </div>
        )
      ) : null}

      {game.phase === 'scoreboard' ? (
        <>
          <h1 className="q-text">{t.common.scoreboard}</h1>
          <Standings rows={game.standings} />
        </>
      ) : null}

      {game.phase === 'final' ? (
        <>
          <Confetti colors={state.players.map((p) => p.color)} />
          <h1 className="q-text bounce-in">
            {t.common.winners(winners.map((w) => w.name))}
          </h1>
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
