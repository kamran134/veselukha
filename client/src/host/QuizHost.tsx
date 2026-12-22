import { useState } from 'react';
import type { HostState, QuizHostView } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';
import { Chip, OPTION_STYLES, TimerBar } from '../ui';
import { Confetti } from './Confetti';
import { useRecordBadges } from './records';
import { Standings } from './Standings';

export function QuizHost({ state, game }: { state: HostState; game: QuizHostView }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const recordIds = useRecordBadges('quiz', game.standings, game.phase === 'final');
  const { fraction, ms } = useRemaining(game, false);
  const q = game.question;
  const byId = new Map(state.players.map((p) => [p.id, p]));
  const winners = game.standings.filter((s) => s.place === 1);
  const answeredCount = game.answered.length;
  const urgent = game.phase === 'question' && ms > 0 && ms <= 5000;
  const secs = Math.ceil(ms / 1000);

  const toLobby = async () => {
    const r = await request('game:toLobby');
    setError(r.ok ? null : errorText(r.error));
  };

  return (
    <div className={`quiz-host${q ? ' quiz-round' : ''}`}>
      {game.phase !== 'final' ? <header className="q-head">
        <span className="pill">
          {t.common.question(game.index, game.total)}
        </span>
        {q ? <span className="pill pill-alt">{q.category}</span> : null}
        {game.phase === 'question' ? (
          <span key={urgent ? secs : 'calm'} className={`seconds${urgent ? ' urgent' : ''}`}>
            {secs}
          </span>
        ) : null}
      </header> : null}
      {game.phase === 'question' || game.phase === 'reveal' ? <TimerBar fraction={game.phase === 'question' ? fraction : 0} urgent={urgent} /> : null}

      {q && (game.phase === 'question' || game.phase === 'reveal') ? (
        <>
          <h1 key={game.index} className="q-text">
            {q.text}
          </h1>
          <div className="q-options">
            {q.options.map((text, i) => {
              const st = OPTION_STYLES[i]!;
              const rev = game.reveal;
              const cls = rev ? (i === rev.correctIndex ? ' correct' : ' wrong') : '';
              return (
                <div key={i} className={`q-option ${st.cls}${cls}`}>
                  <span className="shape">
                    {st.shape} {t.common.optionLetters[i]}
                  </span>
                  <span className="o-text">{text}</span>
                  {rev ? (
                    <span className="picks">
                      {(rev.picks[i] ?? []).map((id) => {
                        const p = byId.get(id);
                        return p ? <Chip key={id} player={{ name: p.name, color: p.color }} extra={rev.gains[id] ? `+${rev.gains[id]}` : undefined} /> : null;
                      })}
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
          {game.phase === 'question' ? (
            <div className="answered">
              <span className="label">
                {t.common.answered(answeredCount, state.players.filter((p) => p.connected).length)}
              </span>
              <span className="chips">
                {state.players
                  .filter((p) => game.answered.includes(p.id))
                  .map((p) => (
                    <Chip key={p.id} player={p} />
                  ))}
              </span>
            </div>
          ) : game.reveal?.fact ? (
            <p className="fact">💡 {game.reveal.fact}</p>
          ) : null}
        </>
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
