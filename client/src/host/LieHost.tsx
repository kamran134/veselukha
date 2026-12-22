import { useState } from 'react';
import { LIE_GAP, type HostState, type LieHostView, type LieRevealOption, type PublicPlayer } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';
import { Chip, TimerBar } from '../ui';
import { Confetti } from './Confetti';
import { useRecordBadges } from './records';
import { Standings } from './Standings';

/** Up to this many options there is room for text that reads well from a sofa. */
const ROOMY = 7;

function Reveal({ players, options }: { players: PublicPlayer[]; options: LieRevealOption[] }) {
  const t = useT();
  const byId = new Map(players.map((p) => [p.id, p]));
  const chips = (ids: string[]) =>
    ids.map((id) => {
      const p = byId.get(id);
      return p ? <Chip key={id} player={{ name: p.name, color: p.color }} /> : null;
    });
  return (
    <div className={`f-rows lie-list${options.length <= ROOMY ? ' lie-roomy' : ''}`}>
      {options.map((o, i) => {
        const dim = o.kind !== 'truth' && o.voterIds.length === 0;
        return (
          <div key={o.id} className={`lie-row lie-${o.kind}${dim ? ' lie-dim' : ''}`} style={{ '--i': i } as React.CSSProperties}>
            <span className="f-points">{o.points > 0 && o.voterIds.length > 0 ? `+${o.points}` : ''}</span>
            <span className="lie-main">
              <span className="f-text">{o.text}</span>
              <span className="f-who lie-by">
                {o.kind === 'truth' ? (
                  <b className="lie-tag">{t.lie.truth}</b>
                ) : o.kind === 'decoy' ? (
                  <b className="lie-tag">{t.lie.decoy}</b>
                ) : (
                  <>
                    <b className="lie-tag">{t.lie.author}</b>
                    {chips(o.authorIds)}
                  </>
                )}
              </span>
            </span>
            <span className="f-who">{chips(o.voterIds)}</span>
          </div>
        );
      })}
    </div>
  );
}

export function LieHost({ state, game }: { state: HostState; game: LieHostView }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const recordIds = useRecordBadges('lie', game.standings, game.phase === 'final');
  const { fraction, ms } = useRemaining(game, false);
  const connected = state.players.filter((p) => p.connected);
  const winners = game.standings.filter((s) => s.place === 1);
  const timed = game.phase === 'write' || game.phase === 'vote';
  const urgent = timed && ms > 0 && ms <= 5000;
  const secs = Math.ceil(ms / 1000);
  const dense = game.phase === 'vote' || game.phase === 'reveal';
  const acted = game.phase === 'write' ? game.submitted : game.voted;

  const toLobby = async () => {
    const r = await request('game:toLobby');
    setError(r.ok ? null : errorText(r.error));
  };

  return (
    <div className={`funny-host${dense ? ' funny-dense' : ''}`}>
      {game.phase !== 'final' ? (
        <header className="q-head">
          <span className="pill">{t.common.round(game.index, game.total)}</span>
          {game.doubled ? <span className="pill pill-alt">{t.common.lastRound}</span> : null}
          {timed ? (
            <span key={urgent ? secs : 'calm'} className={`seconds${urgent ? ' urgent' : ''}`}>
              {secs}
            </span>
          ) : null}
        </header>
      ) : null}
      {timed ? <TimerBar fraction={fraction} urgent={urgent} /> : null}

      {game.prompt ? (
        <h1 key={game.index} className={game.phase === 'write' ? 'f-prompt lie-prompt-big' : 'f-prompt'}>
          {game.prompt.replace(LIE_GAP, '_____')}
        </h1>
      ) : null}

      {game.phase === 'write' ? (
        <>
          <p className="f-lead">{t.lie.writeOnPhones}</p>
          <div className="answered">
            <span className="label">{t.common.answered(acted.length, connected.length)}</span>
            <span className="chips">
              {state.players
                .filter((p) => acted.includes(p.id))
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
            <span className="label">{t.lie.voteOnPhones}</span>
            <span className="label">{t.lie.voted(acted.length, connected.length)}</span>
          </div>
          <div className={`f-cards${game.options.length <= ROOMY ? ' lie-roomy' : ''}`}>
            {game.options.map((o) => (
              <div key={o.id} className="f-card">
                {o.text}
              </div>
            ))}
          </div>
          <span className="chips f-voted">
            {state.players
              .filter((p) => acted.includes(p.id))
              .map((p) => (
                <Chip key={p.id} player={p} />
              ))}
          </span>
        </>
      ) : null}

      {game.phase === 'reveal' && game.reveal ? <Reveal players={state.players} options={game.reveal.options} /> : null}

      {game.phase === 'scoreboard' ? (
        <>
          <h1 className="q-text">{t.common.scoreboard}</h1>
          <Standings rows={game.standings} />
        </>
      ) : null}

      {game.phase === 'final' ? (
        <>
          <Confetti colors={state.players.map((p) => p.color)} />
          <h1 className="q-text bounce-in">{t.common.winners(winners.map((w) => w.name))}</h1>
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
