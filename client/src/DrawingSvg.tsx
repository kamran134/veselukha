import { memo } from 'react';
import { DRAW_COLORS, DRAW_WIDTHS, type DrawStroke } from '../../shared/protocol';
import { useT } from './i18n';

function StrokeShape({ stroke }: { stroke: DrawStroke }) {
  const color = DRAW_COLORS[stroke.c] ?? DRAW_COLORS[0];
  const width = DRAW_WIDTHS[stroke.w] ?? DRAW_WIDTHS[0];
  const p = stroke.p;
  if (p.length <= 2) return <circle cx={p[0]} cy={p[1]} r={width / 2} fill={color} />;
  const points: string[] = [];
  for (let i = 0; i + 1 < p.length; i += 2) points.push(`${p[i]},${p[i + 1]}`);
  return <polyline points={points.join(' ')} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />;
}

/** Renders a drawing on a white square (viewBox 1000 x 1000). Shared by the host screen and the phone. */
export const DrawingSvg = memo(function DrawingSvg({ strokes, live }: { strokes: DrawStroke[]; live?: DrawStroke | null }) {
  return (
    <>
      <rect width="1000" height="1000" fill="#ffffff" />
      {strokes.map((s, i) => (
        <StrokeShape key={i} stroke={s} />
      ))}
      {live ? <StrokeShape stroke={live} /> : null}
    </>
  );
});

/** A read-only drawing board. */
export function DrawingBoard({ strokes }: { strokes: DrawStroke[] }) {
  const t = useT();
  return (
    <svg className="d-board" viewBox="0 0 1000 1000" role="img" aria-label={t.common.drawing}>
      <DrawingSvg strokes={strokes} />
    </svg>
  );
}
