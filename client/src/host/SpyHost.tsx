import { useState } from 'react';
import type { HostState, PublicPlayer, SpyHostView, SpyReveal } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';
import { Chip, TimerBar } from '../ui';
import { Confetti } from './Confetti';
import { useRecordBadges } from './records';
import { Standings } from './Standings';

/** Up to this many players there is room for text that reads well from a sofa. */
const ROOMY = 6;

/** Who said what: one row per player, one column per finished circle. */
function Hints({ players, hints }: { players: PublicPlayer[]; hints: SpyHostView['hints'] }) {
  const t = useT();
  const byId = new Map(players.map((p) => [p.id, p]));
  const circles = hints[0]?.texts.length ?? 0;
  if (circles === 0) return null;
  return (
    <div className={`spy-grid${hints.length <= ROOMY ? ' spy-roomy' : ''}`} style={{ '--circles': circles } as React.CSSProperties}>
      <div className="spy-row spy-head">
        <span className="label">{t.spy.player}</span>
        {Array.from({ length: circles }, (_, i) => (
          <span key={i} className="label">
            {t.spy.circle(i + 1)}
          </span>
        ))}
      </div>
      {hints.map((h, i) => {
        const p = byId.get(h.playerId);
        return p ? (
          <div key={h.playerId} className="spy-row stagger" style={{ '--i': i, borderColor: p.color } as React.CSSProperties}>
            <span className="spy-player">
              <i className="dot" style={{ background: p.color }} /> {p.name}
            </span>
            {h.texts.map((text, k) => (
              <span key={k} className={text === null ? 'spy-hint spy-silent' : 'spy-hint'}>
                {text ?? `— ${t.spy.silent}`}
              </span>
            ))}
          </div>
        ) : null;
      })}
    </div>
  );
}

function Reveal({ players, reveal }: { players: PublicPlayer[]; reveal: SpyReveal }) {
  const t = useT();
  const byId = new Map(players.map((p) => [p.id, p]));
  return (
    <div className="w-reveal">
      <h1 className="d-word spy-word bounce-in">{reveal.word}</h1>
      <p className="f-lead w-outcome">
        {t.spy.outcome[reveal.outcome]}
        {reveal.outcome !== 'escaped' ? ` · ${reveal.picked === null ? t.spy.noPick : t.spy.picked(reveal.picked)}` : ''}
      </p>
      <div className={`w-others spy-cards${players.length <= ROOMY ? ' spy-roomy' : ''}`}>
        {players.map((p, i) => {
          const impostor = p.id === reveal.impostorId;
          const voters = reveal.results.find((r) => r.playerId === p.id)?.voterIds ?? [];
          const gain = reveal.gains[p.id] ?? 0;
          return (
            <div
              key={p.id}
              className={`w-card${impostor ? ' spy-impostor' : ''}`}
              style={{ '--i': i, borderColor: impostor ? undefined : p.color } as React.CSSProperties}
            >
              <span className="w-name">
                <i className="dot" style={{ background: p.color }} /> {p.name}
              </span>
              {impostor ? <b className="spy-mark">{t.spy.impostor}</b> : null}
              <span className="w-count">
                {t.spy.votes(voters.length)}
                {gain > 0 ? <b className="spy-gain"> +{gain}</b> : null}
              </span>
              <span className="chips">
                {voters.map((id) => {
                  const voter = byId.get(id);
                  return voter ? <Chip key={id} player={{ name: voter.name, color: voter.color }} /> : null;
                })}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function SpyHost({ state, game }: { state: HostState; game: SpyHostView }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const recordIds = useRecordBadges('spy', game.standings, game.phase === 'final');
  const { fraction, ms } = useRemaining(game, false);
  const connected = state.players.filter((p) => p.connected);
  const winners = game.standings.filter((s) => s.place === 1);
  const clue = game.phase === 'clue1' || game.phase === 'clue2';
  const timed = clue || game.phase === 'vote' || game.phase === 'guess';
  const urgent = timed && ms > 0 && ms <= 5000;
  const secs = Math.ceil(ms / 1000);
  const acted = clue ? game.submitted : game.voted;
  const suspect = game.guess ? state.players.find((p) => p.id === game.guess!.impostorId) : undefined;

  const toLobby = async () => {
    const r = await request('game:toLobby');
    setError(r.ok ? null : errorText(r.error));
  };

  return (
    <div className={`funny-host${game.phase !== 'scoreboard' && game.phase !== 'final' ? ' funny-dense' : ''}`}>
      {game.phase !== 'final' ? (
        <header className="q-head">
          <span className="pill">{t.common.round(game.index, game.total)}</span>
          {game.category && game.phase !== 'clue1' ? <span className="pill pill-alt">{t.spy.category(game.category)}</span> : null}
          {timed ? (
            <span key={urgent ? secs : 'calm'} className={`seconds${urgent ? ' urgent' : ''}`}>
              {secs}
            </span>
          ) : null}
        </header>
      ) : null}
      {timed ? <TimerBar fraction={fraction} urgent={urgent} /> : null}

      {game.phase === 'clue1' && game.category ? (
        <h1 key={game.index} className="f-prompt lie-prompt-big">
          {t.spy.category(game.category)}
        </h1>
      ) : null}

      {clue ? <p className="f-lead">{t.spy.hintOnPhones(game.phase === 'clue1' ? 1 : 2)}</p> : null}
      {game.phase === 'vote' ? <p className="f-lead">{t.spy.discuss}</p> : null}
      {game.phase === 'clue2' || game.phase === 'vote' ? <Hints players={state.players} hints={game.hints} /> : null}

      {clue || game.phase === 'vote' ? (
        <div className="answered spy-acted">
          <span className="label">
            {clue ? t.spy.sent(acted.length, connected.length) : t.spy.voted(acted.length, connected.length)}
          </span>
          <span className="chips">
            {state.players
              .filter((p) => acted.includes(p.id))
              .map((p) => (
                <Chip key={p.id} player={p} />
              ))}
          </span>
        </div>
      ) : null}

      {game.phase === 'guess' && game.guess ? (
        <>
          <p className="f-lead bounce-in">{t.spy.caughtTitle(suspect?.name ?? '')}</p>
          <div className="spy-words">
            {game.guess.options.map((word, i) => (
              <div key={i} className="f-card">
                {word}
              </div>
            ))}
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
