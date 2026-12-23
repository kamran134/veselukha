import { useEffect, useRef, useState } from 'react';
import type { HostState, PublicPlayer, TopHostView, TopTeamId } from '../../../shared/protocol';
import { TOP_BIG_QUESTIONS, TOP_STRIKES } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';
import { TimerBar } from '../ui';
import { Confetti } from './Confetti';
import { CountUp } from './CountUp';
import { useRecordBadges } from './records';

const TEAMS: TopTeamId[] = [0, 1];
const MISS_MS = 1100;

type ById = Map<string, PublicPlayer>;

/** The big red cross over the screen for every new miss. Decorative: the board tells the same. */
function Miss({ fx }: { fx: TopHostView['fx'] }) {
  const seen = useRef(fx.n);
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (fx.n <= seen.current) return;
    seen.current = fx.n;
    if (fx.kinds.includes('miss')) setShown(fx.n);
  }, [fx.n]);
  useEffect(() => {
    if (!shown) return;
    const id = window.setTimeout(() => setShown(0), MISS_MS);
    return () => window.clearTimeout(id);
  }, [shown]);
  return shown ? (
    <div key={shown} className="t-miss" aria-hidden="true">
      <span>✕</span>
    </div>
  ) : null;
}

function TeamColumn({ team, game, byId, records }: { team: TopTeamId; game: TopHostView; byId: ById; records: Set<string> }) {
  const t = useT();
  const { players, score } = game.teams[team];
  // The strikes belong to the team that played; while the other team steals, they stay where they were made.
  const striking = game.phase === 'play' ? game.active === team : game.phase === 'steal' && game.active !== team;
  const pair = game.pair;
  return (
    <section className={`t-team t-team-${team}${game.active === team || game.winner === team ? ' t-active' : ''}`}>
      <h2 className="t-team-name">{t.top.team(team)}</h2>
      <div className="t-score">
        <CountUp value={score} />
      </div>
      {striking ? (
        <div className="t-strikes" role="img" aria-label={t.top.strikes(game.strikes)}>
          {Array.from({ length: TOP_STRIKES }, (_, i) => (
            <span key={i} className={i < game.strikes ? 't-strike t-struck' : 't-strike'}>
              ✕
            </span>
          ))}
        </div>
      ) : null}
      <ul className="t-members">
        {players.map((id) => {
          const p = byId.get(id);
          if (!p) return null;
          const turn = game.answererId === id;
          const atButton = game.answererId === null && pair?.[team] === id;
          return (
            <li key={id} className={`${turn ? 't-turn' : ''}${atButton ? ' t-pair' : ''}${p.connected ? '' : ' chip-off'}`}>
              <i className="dot" style={{ background: p.color }} />
              <span>{p.name}</span>
              {records.has(id) ? <b className="rec-badge">{t.host.recordBadge}</b> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Board({ game }: { game: TopHostView }) {
  const t = useT();
  return (
    <ol className="t-board">
      {game.lines.map((line, i) => {
        const open = line.text !== null;
        return (
          <li key={`${game.index}.${i}.${open}`} className={`t-line${open ? ' t-open' : ''}${line.late ? ' t-late' : ''}`}>
            <span className="t-n">{i + 1}</span>
            <span className="t-answer">{line.text}</span>
            {line.team !== null ? <b className={`t-mark t-team-${line.team}`}>{t.top.letter(line.team)}</b> : null}
            <span className="t-points">{line.points}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** The result of the big game: one block per question, shown one after another. */
function BigTable({ game }: { game: TopHostView }) {
  const t = useT();
  const big = game.big!;
  return (
    <>
      <ol className="t-table">
        {game.bigRows!.map((row, i) => (
          <li key={i} className="t-row stagger" style={{ '--i': i * 4 } as React.CSSProperties}>
            <span className="t-row-q">{row.question}</span>
            {[row.first, row.second].map((cell, k) =>
              cell ? (
                <span key={k} className="t-cell">
                  <span>{cell.text ?? t.top.noAnswer}</span>
                  <b>{cell.points}</b>
                </span>
              ) : null,
            )}
          </li>
        ))}
      </ol>
      <p className="t-lead">{t.top.sum(big.sum, big.target)}</p>
      {big.won ? <p className="t-prize bounce-in">{t.top.prize}</p> : null}
      {big.won === false ? <p className="t-note">{t.top.noPrize(big.target - big.sum)}</p> : null}
    </>
  );
}

function Stage({ state, game, byId, seconds }: { state: HostState; game: TopHostView; byId: ById; seconds: number }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const nameOf = (id: string) => byId.get(id)?.name ?? '';
  const { phase, big } = game;

  const toLobby = async () => {
    const r = await request('game:toLobby');
    setError(r.ok ? null : errorText(r.error));
  };

  if (phase === 'setup') {
    return (
      <>
        <h1 className="q-text">{t.top.setupTitle}</h1>
        <p className="t-lead">
          {t.top.mc}: {nameOf(game.mcId)}
        </p>
        <p className="t-note">{t.top.setupNote}</p>
      </>
    );
  }

  if (phase === 'final') {
    return (
      <>
        <Confetti colors={state.players.map((p) => p.color)} />
        <h1 className="q-text bounce-in">{game.winner === null ? t.top.tie : t.top.wins(t.top.team(game.winner))}</h1>
        {big && big.won !== null ? (
          <>
            <p className="t-lead">
              {t.top.rounds.big}: {t.top.team(big.team)}
            </p>
            <p className="t-lead">{t.top.sum(big.sum, big.target)}</p>
            {big.won ? <p className="t-prize">{t.top.prize}</p> : null}
          </>
        ) : null}
        <div className="t-actions">
          <button className="btn btn-big" onClick={() => void toLobby()}>
            {t.common.toLobby}
          </button>
          {error ? <p className="hint">{error}</p> : null}
        </div>
      </>
    );
  }

  if (big && phase === 'bigPick') {
    return (
      <>
        <h1 className="q-text">{t.top.bigPlays(t.top.team(big.team))}</h1>
        {big.byLot ? <p className="t-note">{t.top.byLot}</p> : null}
        <p className="t-lead">{t.top.target(big.target)}</p>
        <p className="t-duel">
          <span>
            <small>{t.top.first}</small>
            {nameOf(big.players[0])}
          </span>
          <span>
            <small>{t.top.second}</small>
            {nameOf(big.players[1])}
          </span>
        </p>
        <p className="t-note">{t.top.earshot(nameOf(big.players[1]))}</p>
      </>
    );
  }

  if (big && (phase === 'run1' || phase === 'run2')) {
    return (
      <>
        <div className="t-huge">{seconds}</div>
        <h1 className="q-text">{nameOf(big.players[phase === 'run1' ? 0 : 1])}</h1>
        <div className="t-slots">
          {Array.from({ length: TOP_BIG_QUESTIONS }, (_, i) => (
            <span key={i} className={i < game.answered ? 't-slot t-filled' : 't-slot'} />
          ))}
        </div>
        {phase === 'run2' ? <p className="t-lead">{t.top.sumSoFar(big.sum, big.target)}</p> : null}
      </>
    );
  }

  if (big && (phase === 'check1' || phase === 'check2')) {
    return (
      <>
        <h1 className="q-text">{t.top.checking}</h1>
        {phase === 'check2' ? <p className="t-lead">{t.top.sumSoFar(big.sum, big.target)}</p> : null}
      </>
    );
  }

  if (big && game.bigRows) return <BigTable game={game} />;

  if (phase === 'faceoff' && game.question === null && game.pair) {
    return (
      <>
        <h1 className="q-text bounce-in">{t.top.toBuzzer}</h1>
        <p className="t-duel">
          {game.pair.map((id, team) => (
            <span key={team} className={`t-team-${team}`}>
              <small>{t.top.team(team)}</small>
              {nameOf(id)}
            </span>
          ))}
        </p>
      </>
    );
  }

  if (phase === 'ready') {
    return (
      <>
        <h1 className="q-text">{t.top.rounds.reverse}</h1>
        <ul className="t-rules">
          {t.top.rules.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ul>
      </>
    );
  }

  const lead =
    phase === 'faceoff'
      ? game.buzzOpen
        ? t.top.whoFirst
        : t.top.answers(nameOf(game.answererId ?? ''))
      : phase === 'play'
        ? t.top.answers(nameOf(game.answererId ?? ''))
        : phase === 'steal' && game.active !== null
          ? t.top.stealing(t.top.team(game.active))
          : phase === 'confer'
            ? t.top.allConfer
            : phase === 'reverse' && game.active !== null
              ? t.top.answers(t.top.team(game.active))
              : phase === 'roundEnd' && game.award
                ? t.top.takes(t.top.team(game.award.team), game.award.points)
                : null;

  return (
    <>
      {game.question ? <h1 className="t-question">{game.question}</h1> : null}
      {lead ? <p className="t-lead">{lead}</p> : null}
      <Board game={game} />
      {game.round === 'reverse' ? (
        <p className="t-bank">
          {TEAMS.map((team) => (game.reverse[team] === null ? null : <span key={team}>{t.top.gain(t.top.team(team), game.reverse[team])}</span>))}
        </p>
      ) : phase !== 'roundEnd' ? (
        <p className="t-bank">
          <span>
            {t.top.bank}: <CountUp value={game.bank} />
          </span>
          {game.multiplier > 1 ? <span>×{game.multiplier}</span> : null}
        </p>
      ) : null}
    </>
  );
}

export function TopHost({ state, game }: { state: HostState; game: TopHostView }) {
  const t = useT();
  const byId: ById = new Map(state.players.map((p) => [p.id, p]));
  const records = useRecordBadges('top', game.standings, game.phase === 'final');
  const { fraction, ms } = useRemaining(game, state.paused);
  const timed = game.phase === 'confer' || game.phase === 'run1' || game.phase === 'run2';
  const urgent = timed && ms > 0 && ms <= 5000;
  const secs = Math.ceil(ms / 1000);

  return (
    <div className={`t-host${game.bigRows && game.phase !== 'final' ? ' t-wide' : ''}`}>
      <header className="q-head t-head">
        <span className="pill">{t.common.round(game.index, game.total)}</span>
        <span className="pill pill-alt">{t.top.rounds[game.round]}</span>
        {timed ? (
          <span key={urgent ? secs : 'calm'} className={`seconds${urgent ? ' urgent' : ''}`}>
            {secs}
          </span>
        ) : null}
      </header>
      {timed ? <TimerBar fraction={fraction} urgent={urgent} /> : null}
      {game.mcAway && game.phase !== 'final' ? <p className="notice t-away">{t.top.mcAway}</p> : null}
      <div className="t-stage">
        <TeamColumn team={0} game={game} byId={byId} records={records} />
        <div className="t-centre">
          <Stage state={state} game={game} byId={byId} seconds={secs} />
        </div>
        <TeamColumn team={1} game={game} byId={byId} records={records} />
      </div>
      <Miss fx={game.fx} />
    </div>
  );
}
