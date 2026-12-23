import { useRef, useState } from 'react';
import type { PlayerState, TopPlayerView, TopTeamId } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';
import { TimerBar } from '../ui';
import { TopMc } from './TopMc';

const TEAMS: TopTeamId[] = [0, 1];

export function TopScores({ game }: { game: TopPlayerView }) {
  const t = useT();
  return (
    <div className="t-phone-scores">
      {TEAMS.map((team) => (
        <p key={team} className={`t-team-${team}${game.myTeam === team ? ' t-mine' : ''}`}>
          <span>{t.top.team(team)}</span>
          <b>{game.teams[team].score}</b>
        </p>
      ))}
    </div>
  );
}

/** The face-off button. A press is sent once, on pointerdown; keyboards arrive as a click without pointer. */
function Buzzer() {
  const t = useT();
  const sent = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const press = async () => {
    if (sent.current) return;
    sent.current = true;
    navigator.vibrate?.(60);
    const r = await request('game:input', { payload: { type: 'buzz' } });
    // `wrong_phase`: the other player was faster.
    if (!r.ok && r.error !== 'wrong_phase') {
      sent.current = false;
      setError(errorText(r.error));
    }
  };

  return (
    <>
      <button type="button" className="t-buzzer" onPointerDown={() => void press()} onClick={(e) => e.detail === 0 && void press()}>
        {t.top.buzz}
      </button>
      {error ? <p className="error">{error}</p> : null}
    </>
  );
}

function TakeMc() {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const take = async () => {
    const r = await request('game:input', { payload: { type: 'takeMc' } });
    setError(r.ok ? null : errorText(r.error));
    setAsking(false);
  };

  return (
    <div className="t-take">
      {asking ? (
        <>
          <p className="hint">{t.top.becomeConfirm}</p>
          <div className="t-two">
            <button type="button" className="btn btn-alt" onClick={() => void take()}>
              {t.top.yes}
            </button>
            <button type="button" className="btn btn-plain" onClick={() => setAsking(false)}>
              {t.top.cancel}
            </button>
          </div>
        </>
      ) : (
        <button type="button" className="btn" onClick={() => setAsking(true)}>
          {t.top.becomeMc}
        </button>
      )}
      {error ? <p className="error">{error}</p> : null}
    </div>
  );
}

function Final({ state, game }: { state: PlayerState; game: TopPlayerView }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const me = game.standings.find((s) => s.id === state.you.id);
  return (
    <div className="phone-quiz">
      <h2>{t.player.gameOver}</h2>
      <p className="verdict">{game.winner === null ? t.top.tie : t.top.wins(t.top.team(game.winner))}</p>
      <TopScores game={game} />
      {me ? <p className="hint">{t.common.youHave(me.score, me.place)}</p> : null}
      {game.big?.won ? <p className="verdict ok">{t.top.prize}</p> : null}
      {state.you.vip ? (
        <button
          className="btn btn-big"
          onClick={() => {
            void request('game:toLobby').then((r) => setError(r.ok ? null : errorText(r.error)));
          }}
        >
          {t.common.toLobby}
        </button>
      ) : (
        <p className="hint">{t.player.waitVip}</p>
      )}
      {error ? <p className="error">{error}</p> : null}
    </div>
  );
}

export function TopPlayer({ state, game }: { state: PlayerState; game: TopPlayerView }) {
  const t = useT();
  const { fraction, ms } = useRemaining(game, state.paused);
  const nameOf = (id: string) => state.players.find((p) => p.id === id)?.name ?? '';

  if (game.phase === 'final') return <Final state={state} game={game} />;
  if (game.mc) return <TopMc state={state} game={game} mc={game.mc} />;

  const { phase, big } = game;
  const timed = phase === 'confer' || phase === 'run1' || phase === 'run2';
  const away = !!big && big.players[1] === state.you.id && ['bigPick', 'run1', 'check1', 'show1'].includes(phase);
  const myTurn = game.answererId === state.you.id;

  let status: string = t.top.lookAtScreen;
  if (phase === 'setup') status = t.top.waitSetup;
  else if (phase === 'faceoff') {
    if (game.buzzOpen && game.pair) status = t.top.atButton(nameOf(game.pair[0]), nameOf(game.pair[1]));
    else if (game.answererId) status = t.top.answers(nameOf(game.answererId));
    else status = t.top.toBuzzer;
  } else if (game.answererId) status = t.top.answers(nameOf(game.answererId));
  else if (phase === 'steal' && game.active !== null) status = t.top.stealing(t.top.team(game.active));
  else if (phase === 'confer') status = t.top.allConfer;
  else if (phase === 'reverse' && game.active !== null) status = t.top.answers(t.top.team(game.active));
  else if (phase === 'roundEnd' && game.award) status = t.top.takes(t.top.team(game.award.team), game.award.points);

  return (
    <div className="phone-quiz">
      <p className="label">
        {t.common.round(game.index, game.total)} · {t.top.rounds[game.round]}
      </p>
      {game.myTeam !== null ? <p className="phone-q">{t.top.yourTeam(t.top.team(game.myTeam))}</p> : null}
      <TopScores game={game} />
      {timed ? (
        <>
          <p className="verdict">{Math.ceil(ms / 1000)}</p>
          <TimerBar fraction={fraction} />
        </>
      ) : null}
      {away ? (
        <p className="notice t-center">{t.top.stepAway}</p>
      ) : game.canBuzz ? (
        <Buzzer />
      ) : myTurn ? (
        <p className="notice t-center t-your-turn">{t.top.yourTurn}</p>
      ) : (
        <p className="t-status">{status}</p>
      )}
      {game.mcAway ? <p className="hint">{t.top.mcAway}</p> : null}
      {game.canTakeMc ? <TakeMc /> : null}
    </div>
  );
}
