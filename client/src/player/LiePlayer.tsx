import { useState } from 'react';
import { LIE_ANSWER_MAX, LIE_GAP, type LiePlayerView, type PlayerState } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';
import { TimerBar } from '../ui';
import { PhoneScoreboard } from './PhoneScoreboard';
import { TextForm } from './TextForm';

function VoteForm({ state, game, timeUp }: { state: PlayerState; game: LiePlayerView; timeUp: boolean }) {
  const t = useT();
  const [picked, setPicked] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const voted = game.myVote !== null;
  const chosen = voted ? game.myVote : picked;
  const locked = voted || sending || timeUp || state.paused;

  const submit = async () => {
    if (locked || picked === null) return;
    setSending(true);
    setError(null);
    const r = await request('game:input', { payload: { type: 'vote', id: picked } });
    if (!r.ok) {
      setError(errorText(r.error));
      setSending(false);
    }
  };

  return (
    <div className="f-vote">
      <div className="f-choices">
        {game.options.map((o) => {
          const on = chosen === o.id;
          return (
            <button
              key={o.id}
              type="button"
              className={`f-choice${on ? ' chosen' : ''}${o.mine ? ' mine' : ''}`}
              disabled={o.mine || locked}
              aria-pressed={on}
              onClick={() => setPicked(o.id)}
            >
              <span className="f-choice-text">{o.text}</span>
              {o.mine ? <b className="f-tag">{t.lie.yours}</b> : null}
            </button>
          );
        })}
      </div>
      <div className="f-sticky">
        {voted ? (
          <p className="hint">{t.lie.voteAccepted}</p>
        ) : (
          <>
            {error ? <p className="error">{error}</p> : null}
            {timeUp ? <p className="verdict bad">{t.lie.tooLate}</p> : null}
            <button className="btn btn-big" disabled={picked === null || locked} onClick={() => void submit()}>
              {t.lie.vote}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function LiePlayer({ state, game }: { state: PlayerState; game: LiePlayerView }) {
  const t = useT();
  const { fraction, ms } = useRemaining(game, state.paused);

  if (game.phase === 'scoreboard' || game.phase === 'final') {
    return <PhoneScoreboard state={state} phase={game.phase} me={game.me} standings={game.standings} />;
  }

  const head = (
    <>
      <p className="label">{t.common.round(game.index, game.total)}</p>
      {game.doubled ? <p className="notice">{t.common.lastRound}</p> : null}
    </>
  );
  const prompt = <p className="phone-q f-wrap">{game.prompt?.replace(LIE_GAP, '_____')}</p>;

  if (game.phase === 'write') {
    return (
      <div className="phone-quiz">
        {head}
        <TimerBar fraction={fraction} />
        {prompt}
        {game.myLie !== null ? (
          <>
            <p className="label">{t.lie.youSent}</p>
            <p className="f-sent f-wrap">{game.myLie}</p>
            <p className="hint">{t.common.waitOthers}</p>
          </>
        ) : (
          <>
            {ms <= 0 ? <p className="verdict bad">{t.lie.tooLate}</p> : null}
            <TextForm
              key={game.index}
              storageKey={`veselukha.draft.${state.code}.lie.${game.index}`}
              max={LIE_ANSWER_MAX}
              placeholder={t.lie.yourLie}
              timeUp={ms <= 0}
              paused={state.paused}
              onSubmit={(text) => request('game:input', { payload: { type: 'lie', text } })}
              sticky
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
        {prompt}
        <p className="label">{t.lie.pick}</p>
        <VoteForm key={game.index} state={state} game={game} timeUp={ms <= 0} />
      </div>
    );
  }

  const rev = game.reveal;
  return (
    <div className="phone-quiz">
      {head}
      {prompt}
      <p className={`verdict ${rev?.foundTruth ? 'ok' : 'bad'}`}>{rev?.foundTruth ? t.lie.foundTruth : t.lie.missedTruth}</p>
      {game.myLie !== null ? (
        <>
          <p className="f-sent f-wrap">{game.myLie}</p>
          <p className="hint">{t.lie.fooled(rev?.fooled ?? 0)}</p>
        </>
      ) : null}
      <p className="big-gain">+{rev?.gained ?? 0}</p>
      <p className="hint">{t.common.youHave(game.me.score, game.me.place)}</p>
    </div>
  );
}
