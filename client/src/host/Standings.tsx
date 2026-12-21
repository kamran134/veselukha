import type { Standing } from '../../../shared/protocol';
import { CountUp } from './CountUp';

export function Standings({ rows }: { rows: Standing[] }) {
  const max = Math.max(1, ...rows.map((r) => r.score));
  return (
    <ol className="standings">
      {rows.map((r, i) => (
        <li key={r.id} className={r.connected ? '' : 'chip-off'} style={{ '--i': i } as React.CSSProperties}>
          <span className="place">{r.place}</span>
          <span className="s-name">{r.name}</span>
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
