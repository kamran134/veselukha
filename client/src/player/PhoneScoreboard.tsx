import { useState, type ReactNode } from 'react';
import type { PlayerState, Standing } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useT } from '../i18n';
import { request } from '../socket';
import { Chip } from '../ui';

/** Phone scoreboard and final screen shared by all games. */
export function PhoneScoreboard({
  state,
  phase,
  me,
  standings,
  children,
}: {
  state: PlayerState;
  phase: 'scoreboard' | 'final';
  me: { score: number; place: number };
  standings: Standing[];
  /** Game-specific summary shown above the table. */
  children?: ReactNode;
}) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="phone-quiz">
      <h2>{phase === 'final' ? t.player.gameOver : t.common.scoreboard}</h2>
      <p className="hint">
        {t.common.yourPlace(me.place, me.score)}
      </p>
      {children}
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
          {t.common.toLobby}
        </button>
      ) : null}
      {phase === 'final' && !state.you.vip ? <p className="hint">{t.player.waitVip}</p> : null}
      {error ? <p className="error">{error}</p> : null}
    </div>
  );
}
