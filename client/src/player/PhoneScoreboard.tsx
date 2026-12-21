import { useState } from 'react';
import type { PlayerState, Standing } from '../../../shared/protocol';
import { errorText } from '../errors';
import { request } from '../socket';
import { Chip } from '../ui';

/** Phone scoreboard and final screen shared by all games. */
export function PhoneScoreboard({
  state,
  phase,
  me,
  standings,
}: {
  state: PlayerState;
  phase: 'scoreboard' | 'final';
  me: { score: number; place: number };
  standings: Standing[];
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="phone-quiz">
      <h2>{phase === 'final' ? 'Игра окончена!' : 'Таблица очков'}</h2>
      <p className="hint">
        Ваше место: {me.place} · {me.score} очков
      </p>
      <ol className="standings phone-standings">
        {standings.map((r) => (
          <li key={r.id} className={r.id === state.you.id ? 'mine' : ''}>
            <span className="place">{r.place}</span>
            <Chip player={r} />
            <span className="s-score">{r.score}</span>
          </li>
        ))}
      </ol>
      {phase === 'final' && state.you.vip ? (
        <button
          className="btn btn-big"
          onClick={() => {
            void request('game:toLobby').then((r) => setError(r.ok ? null : errorText(r.error)));
          }}
        >
          Вернуться в лобби
        </button>
      ) : null}
      {phase === 'final' && !state.you.vip ? <p className="hint">Ждём, пока VIP или экран вернёт всех в лобби.</p> : null}
      {error ? <p className="error">{error}</p> : null}
    </div>
  );
}
