import { useEffect, useState } from 'react';
import type { PlayerState, QuizPlayerView } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';
import { OPTION_STYLES, TimerBar } from '../ui';
import { PhoneScoreboard } from './PhoneScoreboard';

export function QuizPlayer({ state, game }: { state: PlayerState; game: QuizPlayerView }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const { fraction } = useRemaining(game, state.paused);

  useEffect(() => {
    setError(null);
    setSending(false);
  }, [game.index, game.phase]);

  const answer = async (i: number) => {
    if (sending || game.answered) return;
    setSending(true);
    const r = await request('game:input', { payload: { answer: i } });
    if (!r.ok) {
      setError(errorText(r.error));
      setSending(false);
    }
  };

  const q = game.question;

  if (game.phase === 'question' && q) {
    return (
      <div className="phone-quiz">
        <p className="label">
          {t.common.question(game.index, game.total)}
        </p>
        <TimerBar fraction={fraction} />
        <p className="phone-q">{q.text}</p>
        <div className="phone-options">
          {q.options.map((text, i) => {
            const st = OPTION_STYLES[i]!;
            const chosen = game.myPick === i;
            return (
              <button
                key={i}
                className={`p-option ${st.cls}${chosen ? ' chosen' : ''}`}
                disabled={game.answered || sending || state.paused}
                onClick={() => void answer(i)}
              >
                <span className="shape">
                  {st.shape} {t.common.optionLetters[i]}
                </span>
                <span>{text}</span>
              </button>
            );
          })}
        </div>
        <p className="hint">{game.answered ? t.quiz.accepted : (error ?? t.quiz.pick)}</p>
      </div>
    );
  }

  if (game.phase === 'reveal' && q && game.reveal) {
    const { correctIndex, gained, fact } = game.reveal;
    const right = game.myPick === correctIndex;
    return (
      <div className="phone-quiz">
        <p className={`verdict ${right ? 'ok' : 'bad'}`}>{game.myPick === null ? t.quiz.tooLate : right ? t.quiz.right : t.quiz.wrong}</p>
        <p className="big-gain">{gained > 0 ? `+${gained}` : '0'}</p>
        <p className="label">{t.quiz.correctAnswer}</p>
        <div className={`p-option ${OPTION_STYLES[correctIndex]!.cls} chosen`}>
          <span className="shape">
            {OPTION_STYLES[correctIndex]!.shape} {t.common.optionLetters[correctIndex]}
          </span>
          <span>{q.options[correctIndex]}</span>
        </div>
        {fact ? <p className="fact">💡 {fact}</p> : null}
        <p className="hint">
          {t.common.youHave(game.me.score, game.me.place)}
        </p>
      </div>
    );
  }

  if (game.phase === 'scoreboard' || game.phase === 'final') {
    return <PhoneScoreboard state={state} phase={game.phase} me={game.me} standings={game.standings} />;
  }

  return null;
}
