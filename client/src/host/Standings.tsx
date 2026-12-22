import type { Standing } from '../../../shared/protocol';
import { useT } from '../i18n';
import { CountUp } from './CountUp';

/** `records`: ids of the players whose score entered the game's top list; they get a badge. */
export function Standings({ rows, records }: { rows: Standing[]; records?: Set<string> }) {
  const t = useT();
  const max = Math.max(1, ...rows.map((r) => r.score));
  return (
    <ol className="standings">
      {rows.map((r, i) => (
        <li key={r.id} className={r.connected ? '' : 'chip-off'} style={{ '--i': i } as React.CSSProperties}>
          <span className="place">{r.place}</span>
          <span className="s-name">
            {r.name}
            {records?.has(r.id) ? <b className="rec-badge">{t.host.recordBadge}</b> : null}
          </span>
          <span className="bar">
            <span className="bar-fill" style={{ width: `${(r.score / max) * 100}%`, background: r.color }} />
          </span>
          <span className="s-score">
            <CountUp value={r.score} />
          </span>
        </li>
      ))}
    </ol>
  );
}
