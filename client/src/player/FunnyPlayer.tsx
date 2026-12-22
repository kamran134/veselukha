import { useState } from 'react';
import { FUNNY_ANSWER_MAX, type FunnyPlayerView, type PlayerState } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';
import { TimerBar } from '../ui';
import { PhoneScoreboard } from './PhoneScoreboard';
import { TextForm } from './TextForm';

function VoteForm({ state, game }: { state: PlayerState; game: FunnyPlayerView }) {
  const t = useT();
  const allowed = game.votesAllowed;
  const [picked, setPicked] = useState<number[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const voted = game.myVotes !== null;
  const chosen = voted ? (game.myVotes as number[]) : picked;

  const toggle = (id: number) => {
    if (voted || sending) return;
    setPicked((cur) => {
      if (allowed === 1) return [id];
      if (cur.includes(id)) return cur.filter((x) => x !== id);
      return cur.length < allowed ? [...cur, id] : cur;
    });
  };

  const submit = async () => {
    if (voted || sending || picked.length === 0) return;
    setSending(true);
    setError(null);
    const r = await request('game:input', { payload: { type: 'vote', ids: picked } });
    if (!r.ok) {
      setError(errorText(r.error));
      setSending(false);
    }
  };

  return (
    <div className="f-vote">
      <div className="f-choices">
        {game.answers.map((a) => {
          const on = chosen.includes(a.id);
          return (
            <button
              key={a.id}
              className={`f-choice${on ? ' chosen' : ''}${a.mine ? ' mine' : ''}`}
              disabled={a.mine || voted || sending || state.paused}
              aria-pressed={on}
              onClick={() => toggle(a.id)}
            >
              <span className="f-choice-text">{a.text}</span>
              {a.mine ? <b className="f-tag">{t.funny.yourAnswer}</b> : null}
            </button>
          );
        })}
      </div>
      <div className="f-sticky">
        {voted ? (
          <p className="hint">{t.funny.voteAccepted}</p>
        ) : (
          <>
            {error ? <p className="error">{error}</p> : null}
            <p className="f-counter">
              {t.funny.picked(picked.length, allowed)}
            </p>
            <button className="btn btn-big" disabled={picked.length === 0 || sending || state.paused} onClick={() => void submit()}>
              {t.funny.vote}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function FunnyPlayer({ state, game }: { state: PlayerState; game: FunnyPlayerView }) {
  const t = useT();
  const { fraction, ms } = useRemaining(game, state.paused);

  if (game.phase === 'scoreboard' || game.phase === 'final') {
    return <PhoneScoreboard state={state} phase={game.phase} me={game.me} standings={game.standings} />;
  }

  const head = (
    <>
      <p className="label">
        {t.common.round(game.index, game.total)}
      </p>
      {game.doubled ? <p className="notice">{t.common.lastRound}</p> : null}
    </>
  );

  if (game.phase === 'write') {
    return (
      <div className="phone-quiz">
        {head}
        <TimerBar fraction={fraction} />
        <p className="phone-q f-wrap">{game.prompt}</p>
        {game.myAnswer !== null ? (
          <>
            <p className="label">{t.funny.youSent}</p>
            <p className="f-sent f-wrap">{game.myAnswer}</p>
            <p className="hint">{t.common.waitOthers}</p>
          </>
        ) : (
          <>
            {ms <= 0 ? <p className="verdict bad">{t.funny.tooLate}</p> : null}
            <TextForm
              key={game.index}
              storageKey={`veselukha.draft.${state.code}.${game.index}`}
              max={FUNNY_ANSWER_MAX}
              placeholder={t.funny.yourAnswer}
              timeUp={ms <= 0}
              paused={state.paused}
              onSubmit={(text) => request('game:input', { payload: { type: 'answer', text } })}
            />
          </>
        )}
      </div>
    );
  }

  if (game.phase === 'vote') {
    return (
      <div className="phone-quiz">
        {head}
        <TimerBar fraction={fraction} />
        <p className="phone-q f-wrap">{game.prompt}</p>
        {game.myAnswer === null ? <p className="hint">{t.funny.missedButVote}</p> : null}
        <p className="label">{t.funny.pickFunniest}</p>
        <VoteForm key={game.index} state={state} game={game} />
      </div>
    );
  }

  const rev = game.reveal;
  return (
    <div className="phone-quiz">
      {head}
      <p className="phone-q f-wrap">{game.prompt}</p>
      {rev?.nobody ? (
        <p className="verdict">{t.funny.nobody}</p>
      ) : rev?.mine ? (
        <>
          <p className={`verdict ${rev.mine.top ? 'ok' : ''}`}>{rev.mine.top ? t.funny.best : t.funny.yourAnswer}</p>
          <p className="f-sent f-wrap">{rev.mine.text}</p>
          <p className="hint">{t.funny.votes(rev.mine.votes)}</p>
          <p className="big-gain">+{rev.gained}</p>
        </>
      ) : (
        <>
          <p className="verdict bad">{t.funny.tooLate}</p>
          <p className="big-gain">+0</p>
        </>
      )}
      <p className="hint">
        {t.common.youHave(game.me.score, game.me.place)}
      </p>
    </div>
  );
}
