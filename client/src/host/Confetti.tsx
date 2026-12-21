import { useEffect, useState } from 'react';
import { reducedMotion } from './motion';

const PALETTE = ['#ff6b57', '#1fb5a6', '#f5b82e', '#7b5ce0'];
const PIECES = 80;
const LIFETIME_MS = 4200;

interface Piece {
  left: number;
  delay: number;
  duration: number;
  size: number;
  drift: number;
  spin: number;
  color: string;
}

function makePieces(colors: string[]): Piece[] {
  const all = [...colors, ...PALETTE];
  return Array.from({ length: PIECES }, (_, i) => ({
    left: Math.random() * 100,
    delay: Math.random() * 0.8,
    duration: 2.4 + Math.random() * 0.9,
    size: 8 + Math.random() * 8,
    drift: (Math.random() - 0.5) * 20,
    spin: 360 + Math.random() * 720,
    color: all[i % all.length]!,
  }));
}

/** Falling confetti for ~3.5 s, then removed from the DOM. Nothing under reduced motion. */
export function Confetti({ colors }: { colors: string[] }) {
  const [pieces, setPieces] = useState<Piece[] | null>(() => (reducedMotion() ? null : makePieces(colors)));
  useEffect(() => {
    const t = window.setTimeout(() => setPieces(null), LIFETIME_MS);
    return () => window.clearTimeout(t);
  }, []);
  if (!pieces) return null;
  return (
    <div className="confetti" aria-hidden="true">
      {pieces.map((p, i) => (
        <i
          key={i}
          style={
            {
              left: `${p.left}%`,
              width: p.size,
              height: p.size * 0.5,
              background: p.color,
              animationDelay: `${p.delay}s`,
              animationDuration: `${p.duration}s`,
              '--drift': `${p.drift}vw`,
              '--spin': `${p.spin}deg`,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  );
}
