import { useState } from 'react';
import type { PlayerState, WhoPlayerView } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';
import { TimerBar } from '../ui';
import { PhoneScoreboard } from './PhoneScoreboard';

function VoteForm({ state, game, timeUp }: { state: PlayerState; game: WhoPlayerView; timeUp: boolean }) {
  const t = useT();
  const [picked, setPicked] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const voted = game.myVote !== null;
  const chosen = voted ? game.myVote : picked;
  const locked = voted || sending || timeUp || state.paused;

  const submit = async () => {
    if (locked || picked === null) return;
    setSending(true);
    setError(null);
    const r = await request('game:input', { payload: { type: 'vote', playerId: picked } });
    if (!r.ok) {
      setError(errorText(r.error));
      setSending(false);
    }
  };

  return (
    <div className="f-vote">
      <div className="w-choices">
        {state.players.map((p) => {
          const on = chosen === p.id;
          return (
            <button key={p.id} type="button" className={`f-choice${on ? ' chosen' : ''}`} disabled={locked} aria-pressed={on} onClick={() => setPicked(p.id)}>
              <i className="dot" style={{ background: p.color }} />
              <span className="f-choice-text">{p.name}</span>
              {p.id === state.you.id ? <b className="f-tag">{t.who.you}</b> : null}
            </button>
          );
        })}
      </div>
      <div className="f-sticky">
        {voted ? (
          <p className="hint">{t.who.voteAccepted}</p>
        ) : (
          <>
            {error ? <p className="error">{error}</p> : null}
            {timeUp ? <p className="verdict bad">{t.who.tooLate}</p> : null}
            <button className="btn btn-big" disabled={picked === null || locked} onClick={() => void submit()}>
              {t.who.vote}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function WhoPlayer({ state, game }: { state: PlayerState; game: WhoPlayerView }) {
  const t = useT();
  const { fraction, ms } = useRemaining(game, state.paused);
  const nameOf = (id: string) => state.players.find((p) => p.id === id)?.name ?? '';

  if (game.phase === 'scoreboard' || game.phase === 'final') {
    return (
      <PhoneScoreboard state={state} phase={game.phase} me={game.me} standings={game.standings}>
        {game.title ? (
          <div className="fact f-wrap">
            <p className="label">{t.who.yourTitle}</p>
            <p>
              <b>{game.title.prompt}</b>
            </p>
            <p className="hint">{t.who.votes(game.title.votes)}</p>
          </div>
        ) : null}
      </PhoneScoreboard>
    );
  }

  const head = (
    <>
      <p className="label">{t.common.round(game.index, game.total)}</p>
    </>
  );

  if (game.phase === 'vote') {
    return (
      <div className="phone-quiz">
        {head}
        <TimerBar fraction={fraction} />
        <p className="phone-q f-wrap">{game.prompt}</p>
        <p className="label">{t.who.pick}</p>
        <VoteForm key={game.index} state={state} game={game} timeUp={ms <= 0} />
      </div>
    );
  }

  const rev = game.reveal;
  const mine = rev?.chosen.includes(state.you.id) ?? false;
  return (
    <div className="phone-quiz">
      {head}
      <p className="phone-q f-wrap">{game.prompt}</p>
      {rev?.outcome === 'chosen' ? (
        <p className={`verdict f-wrap${mine ? ' ok' : ''}`}>{mine ? t.who.youChosen : t.who.choice(rev.chosen.map(nameOf).join(', '))}</p>
      ) : (
        <p className="verdict">{rev?.outcome === 'split' ? t.who.split : t.who.nobody}</p>
      )}
      {rev && rev.outcome !== 'nobody' ? <p className="hint">{t.who.votes(rev.votes)}</p> : null}
      {game.myVote !== null ? <p className="hint f-wrap">{t.who.yourVote(nameOf(game.myVote))}</p> : null}
      <p className="big-gain">+{rev?.gained ?? 0}</p>
      <p className="hint">{t.common.youHave(game.me.score, game.me.place)}</p>
    </div>
  );
}
