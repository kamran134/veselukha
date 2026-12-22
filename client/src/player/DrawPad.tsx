import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import {
  DRAW_COLORS,
  DRAW_MAX_POINTS,
  DRAW_MAX_STROKES,
  DRAW_MAX_STROKE_POINTS,
  DRAW_WIDTHS,
  type DrawStroke,
} from '../../../shared/protocol';
import { DrawingSvg } from '../DrawingSvg';
import { useRemaining } from '../hooks';
import { t as dict, useT } from '../i18n';
import { request } from '../socket';
import { TimerBar } from '../ui';

type QueueItem = { kind: 'op'; seq: number; op: object } | { kind: 'done'; done: boolean };

const MIN_STEP = 4;
const WIDTH_DOT = [6, 12, 20];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function countPoints(strokes: DrawStroke[]): number {
  return strokes.reduce((n, s) => n + s.p.length / 2, 0);
}

export interface DrawSheetApi {
  /** Something has been drawn on this sheet. */
  touched: boolean;
  /** The phase is over or paused. */
  blocked: boolean;
  /** Shows a message under the tools. */
  note: (text: string) => void;
}

/**
 * The phone's drawing sheet with its tools and the queue of numbered ops, shared by the games where players
 * draw. What to draw is the `header`, game-specific buttons are `extra`.
 */
export function DrawPad({
  paused,
  game,
  header,
  extra,
  stamp,
  className,
  dropOnUnmount = false,
}: {
  paused: boolean;
  /** The timer and the sheet as the server has it. */
  game: { remainingMs: number; durationMs: number; strokes: DrawStroke[]; lastSeq: number; done: boolean };
  header: ReactNode;
  extra?: (api: DrawSheetApi) => ReactNode;
  /** Fields added to every input, e.g. the step it belongs to. */
  stamp?: object;
  className?: string;
  /** Forget unsent ops instead of sending them when the sheet goes away. */
  dropOnUnmount?: boolean;
}) {
  const t = useT();
  const { ms } = useRemaining(game, paused);
  const timeUp = ms <= 0;
  const [strokes, setStrokes] = useState<DrawStroke[]>(() => game.strokes);
  const [live, setLive] = useState<DrawStroke | null>(null);
  const [color, setColor] = useState(0);
  const [width, setWidth] = useState(1);
  const [done, setDone] = useState(game.done);
  const [touched, setTouched] = useState(() => game.strokes.length > 0);
  const [note, setNote] = useState<string | null>(null);

  const strokesRef = useRef<DrawStroke[]>(game.strokes);
  const liveRef = useRef<DrawStroke | null>(null);
  const activeId = useRef<number | null>(null);
  const seq = useRef(game.lastSeq);
  const queue = useRef<QueueItem[]>([]);
  const pumping = useRef(false);
  const alive = useRef(true);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const stampRef = useRef(stamp);
  const tool = useRef({ color, width });
  tool.current = { color, width };

  const pump = useCallback(async () => {
    if (pumping.current) return;
    pumping.current = true;
    try {
      while (queue.current.length > 0) {
        const item = queue.current[0] as QueueItem;
        const payload = item.kind === 'op' ? { type: 'op', seq: item.seq, op: item.op, ...stampRef.current } : { type: 'done', done: item.done, ...stampRef.current };
        const r = await request('game:input', { payload });
        if (r.ok) queue.current.shift();
        else if (r.error === 'offline' || r.error === 'timeout' || r.error === 'paused') {
          if (!alive.current) queue.current.length = 0;
          else await sleep(700);
        } else if (r.error === 'wrong_phase' || r.error === 'time_up') queue.current.length = 0;
        else queue.current.shift();
      }
    } finally {
      pumping.current = false;
    }
  }, []);

  const enqueue = useCallback(
    (item: QueueItem) => {
      queue.current.push(item);
      void pump();
    },
    [pump],
  );

  const sendOp = useCallback(
    (op: object) => {
      seq.current += 1;
      enqueue({ kind: 'op', seq: seq.current, op });
    },
    [enqueue],
  );

  /** Commits the stroke in progress; `ui` is false while unmounting. */
  const finishStroke = useCallback(
    (ui: boolean) => {
      const s = liveRef.current;
      liveRef.current = null;
      activeId.current = null;
      if (ui) setLive(null);
      if (!s) return;
      const all = strokesRef.current;
      if (all.length >= DRAW_MAX_STROKES || countPoints(all) + s.p.length / 2 > DRAW_MAX_POINTS) {
        if (ui) setNote(dict().draw.sheetFull);
        return;
      }
      strokesRef.current = [...all, s];
      sendOp({ kind: 'stroke', stroke: s });
      if (ui) setStrokes(strokesRef.current);
    },
    [sendOp],
  );

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (dropOnUnmount) queue.current.length = 0;
      else finishStroke(false);
    };
  }, [finishStroke, dropOnUnmount]);

  // Commit the stroke in progress just before the phase ends.
  const closing = ms <= 300;
  useEffect(() => {
    if (closing) finishStroke(true);
  }, [closing, finishStroke]);

  const toPoint = (e: { clientX: number; clientY: number }): [number, number] => {
    const rect = (svgRef.current as SVGSVGElement).getBoundingClientRect();
    const clamp = (v: number) => Math.max(0, Math.min(1000, Math.round(v)));
    return [clamp(((e.clientX - rect.left) / rect.width) * 1000), clamp(((e.clientY - rect.top) / rect.height) * 1000)];
  };

  const blocked = timeUp || paused;

  const onDown = (e: PointerEvent<SVGSVGElement>) => {
    if (activeId.current !== null || blocked) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (strokesRef.current.length >= DRAW_MAX_STROKES) return setNote(dict().draw.sheetFull);
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    activeId.current = e.pointerId;
    const [x, y] = toPoint(e);
    liveRef.current = { c: tool.current.color, w: tool.current.width, p: [x, y] };
    setLive(liveRef.current);
    setTouched(true);
    setNote(null);
    if (done) setDone(false);
  };

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const cur = liveRef.current;
    if (e.pointerId !== activeId.current || !cur) return;
    e.preventDefault();
    const events = typeof e.nativeEvent.getCoalescedEvents === 'function' ? e.nativeEvent.getCoalescedEvents() : [];
    let p = cur.p;
    for (const ev of events.length > 0 ? events : [e.nativeEvent]) {
      const [x, y] = toPoint(ev);
      const lx = p[p.length - 2] as number;
      const ly = p[p.length - 1] as number;
      if (Math.hypot(x - lx, y - ly) < MIN_STEP) continue;
      if (p.length / 2 >= DRAW_MAX_STROKE_POINTS) {
        // Split a long stroke; the next piece starts where this one ended.
        liveRef.current = { ...cur, p };
        finishStroke(false);
        activeId.current = e.pointerId;
        setStrokes(strokesRef.current);
        p = [lx, ly];
      }
      p = [...p, x, y];
    }
    liveRef.current = { ...cur, p };
    setLive(liveRef.current);
  };

  const onUp = (e: PointerEvent<SVGSVGElement>) => {
    if (e.pointerId !== activeId.current) return;
    finishStroke(true);
  };

  const undo = () => {
    if (activeId.current !== null || strokesRef.current.length === 0 || blocked) return;
    strokesRef.current = strokesRef.current.slice(0, -1);
    setStrokes(strokesRef.current);
    sendOp({ kind: 'undo' });
    setNote(null);
    setDone(false);
  };

  const clear = () => {
    if (activeId.current !== null || strokesRef.current.length === 0 || blocked) return;
    strokesRef.current = [];
    setStrokes([]);
    sendOp({ kind: 'clear' });
    setNote(null);
    setDone(false);
  };

  const toggleDone = () => {
    if (blocked) return;
    finishStroke(true);
    const next = !done;
    setDone(next);
    enqueue({ kind: 'done', done: next });
  };

  return (
    <div className={className ? `draw-phone ${className}` : 'draw-phone'}>
      <div className="d-top">
        {header}
        <span className="seconds d-seconds">{Math.ceil(ms / 1000)}</span>
      </div>
      <TimerBar fraction={game.durationMs > 0 ? Math.min(1, ms / game.durationMs) : 0} />
      <div className="d-canvas">
        <svg
          ref={svgRef}
          viewBox="0 0 1000 1000"
          className="d-svg"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onLostPointerCapture={onUp}
          onContextMenu={(e) => e.preventDefault()}
        >
          <DrawingSvg strokes={strokes} live={live} />
        </svg>
        {timeUp ? <div className="d-over">{t.common.timeUp}</div> : null}
      </div>
      <div className="d-tools" role="group" aria-label={t.draw.color}>
        {DRAW_COLORS.map((c, i) => (
          <button
            key={c}
            type="button"
            className={`d-color${color === i ? ' on' : ''}${i === 6 ? ' d-eraser' : ''}`}
            style={{ background: c }}
            aria-label={t.draw.colors[i]}
            aria-pressed={color === i}
            onClick={() => setColor(i)}
          >
            {i === 6 ? '⌫' : ''}
          </button>
        ))}
      </div>
      <div className="d-tools" role="group" aria-label={t.draw.tools}>
        {DRAW_WIDTHS.map((_, i) => (
          <button key={i} type="button" className={`d-btn${width === i ? ' on' : ''}`} aria-label={t.draw.width(i + 1)} aria-pressed={width === i} onClick={() => setWidth(i)}>
            <i className="d-wdot" style={{ width: WIDTH_DOT[i], height: WIDTH_DOT[i] }} />
          </button>
        ))}
        <button type="button" className="d-btn" aria-label={t.draw.undo} onClick={undo} disabled={strokes.length === 0}>
          ↶
        </button>
        <button type="button" className="d-btn" aria-label={t.draw.clear} onClick={clear} disabled={strokes.length === 0}>
          🗑
        </button>
      </div>
      <div className="d-bottom">
        <button type="button" className={`btn d-done${done ? ' on' : ''}`} onClick={toggleDone} disabled={blocked}>
          {done ? t.draw.doneOn : t.draw.done}
        </button>
        {extra?.({ touched, blocked, note: setNote })}
      </div>
      {note ? <p className="error d-note">{note}</p> : null}
    </div>
  );
}
