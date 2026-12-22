import { useState } from 'react';
import type { HostState, PublicPlayer, WhoHostView } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';
import { Chip, TimerBar } from '../ui';
import { Confetti } from './Confetti';
import { useRecordBadges } from './records';
import { Standings } from './Standings';

function Reveal({ players, reveal }: { players: PublicPlayer[]; reveal: NonNullable<WhoHostView['reveal']> }) {
  const t = useT();
  const byId = new Map(players.map((p) => [p.id, p]));
  if (reveal.outcome === 'nobody') return <p className="f-lead f-nobody w-outcome">{t.who.nobody}</p>;

  const chosen = reveal.results.filter((r) => reveal.chosen.includes(r.playerId));
  const others = reveal.results.filter((r) => !reveal.chosen.includes(r.playerId));
  const card = (r: (typeof reveal.results)[number], big: boolean, i: number) => {
    const player = byId.get(r.playerId);
    if (!player) return null;
    return (
      <div key={r.playerId} className={`w-card${big ? ' w-big' : ''}`} style={{ '--i': i, borderColor: big ? undefined : player.color } as React.CSSProperties}>
        <span className="w-name">
          <i className="dot" style={{ background: player.color }} /> {player.name}
        </span>
        <span className="w-count">{t.who.votes(r.voterIds.length)}</span>
        <span className="chips">
          {r.voterIds.map((id) => {
            const voter = byId.get(id);
            return voter ? <Chip key={id} player={{ name: voter.name, color: voter.color }} /> : null;
          })}
        </span>
      </div>
    );
  };

  return (
    <div className={`w-reveal${reveal.results.length <= 5 ? ' w-roomy' : ''}`}>
      {reveal.outcome === 'split' ? (
        <>
          <p className="f-lead w-outcome">{t.who.split}</p>
          <p className="label w-outcome">{t.who.splitNote}</p>
        </>
      ) : (
        <p className="f-lead w-outcome">{reveal.points === 200 ? t.who.unanimous : t.who.chosen}</p>
      )}
      {chosen.length > 0 ? (
        <div className="w-chosen" style={{ '--cols': chosen.length } as React.CSSProperties}>
          {chosen.map((r, i) => card(r, true, i))}
        </div>
      ) : null}
      {others.length > 0 ? <div className="w-others">{others.map((r, i) => card(r, false, chosen.length + i))}</div> : null}
    </div>
  );
}

export function WhoHost({ state, game }: { state: HostState; game: WhoHostView }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const recordIds = useRecordBadges('who', game.standings, game.phase === 'final');
  const { fraction, ms } = useRemaining(game, false);
  const byId = new Map(state.players.map((p) => [p.id, p]));
  const connected = state.players.filter((p) => p.connected);
  const winners = game.standings.filter((s) => s.place === 1);
  const timed = game.phase === 'vote';
  const urgent = timed && ms > 0 && ms <= 5000;
  const secs = Math.ceil(ms / 1000);

  const toLobby = async () => {
    const r = await request('game:toLobby');
    setError(r.ok ? null : errorText(r.error));
  };

  return (
    <div className={`funny-host${game.phase === 'reveal' || game.phase === 'final' ? ' funny-dense' : ''}`}>
      {game.phase !== 'final' ? (
        <header className="q-head">
          <span className="pill">{t.common.round(game.index, game.total)}</span>
          {timed ? (
            <span key={urgent ? secs : 'calm'} className={`seconds${urgent ? ' urgent' : ''}`}>
              {secs}
            </span>
          ) : null}
        </header>
      ) : null}
      {timed ? <TimerBar fraction={fraction} urgent={urgent} /> : null}

      {game.prompt ? <h1 key={game.index} className={game.phase === 'vote' ? 'f-prompt f-prompt-big' : 'f-prompt'}>{game.prompt}</h1> : null}

      {game.phase === 'vote' ? (
        <>
          <p className="f-lead">{t.who.voteOnPhones}</p>
          <div className="answered">
            <span className="label">{t.who.voted(game.voted.length, connected.length)}</span>
            <span className="chips">
              {state.players
                .filter((p) => game.voted.includes(p.id))
                .map((p) => (
                  <Chip key={p.id} player={p} />
                ))}
            </span>
          </div>
        </>
      ) : null}

      {game.phase === 'reveal' && game.reveal ? <Reveal players={state.players} reveal={game.reveal} /> : null}

      {game.phase === 'scoreboard' ? (
        <>
          <h1 className="q-text">{t.common.scoreboard}</h1>
          <Standings rows={game.standings} />
        </>
      ) : null}

      {game.phase === 'final' ? (
        <>
          <Confetti colors={state.players.map((p) => p.color)} />
          <h1 className="q-text w-winners bounce-in">{t.common.winners(winners.map((w) => w.name))}</h1>
          <div className={game.titles.length > 0 ? 'w-final' : undefined}>
            <Standings rows={game.standings} records={recordIds} />
            {game.titles.length > 0 ? (
              <section>
                <p className="label">{t.who.titles}</p>
                <ul className="w-titles">
                  {game.titles.map((title, i) => {
                    const p = byId.get(title.playerId);
                    return p ? (
                      <li key={title.playerId} className="stagger" style={{ '--i': i } as React.CSSProperties}>
                        <Chip player={{ name: p.name, color: p.color }} />
                        <span className="w-title-prompt">{title.prompt}</span>
                        <b>{title.votes}</b>
                      </li>
                    ) : null;
                  })}
                </ul>
              </section>
            ) : null}
          </div>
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
