import { useCallback, useEffect, useRef, useState, type FormEvent, type PointerEvent } from 'react';
import {
  DRAW_COLORS,
  DRAW_GUESS_MAX,
  DRAW_MAX_POINTS,
  DRAW_MAX_STROKES,
  DRAW_MAX_STROKE_POINTS,
  DRAW_WIDTHS,
  type DrawPlayerView,
  type DrawStroke,
  type PlayerState,
} from '../../../shared/protocol';
import { DrawingSvg } from '../DrawingSvg';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { t as dict, useT } from '../i18n';
import { request } from '../socket';
import { TimerBar, letterCount } from '../ui';
import { PhoneScoreboard } from './PhoneScoreboard';

type QueueItem = { kind: 'op'; seq: number; op: object } | { kind: 'done'; done: boolean };

const MIN_STEP = 4;
const WIDTH_DOT = [6, 12, 20];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function countPoints(strokes: DrawStroke[]): number {
  return strokes.reduce((n, s) => n + s.p.length / 2, 0);
}

function DrawSheet({ state, game }: { state: PlayerState; game: DrawPlayerView }) {
  const t = useT();
  const { ms } = useRemaining(game, state.paused);
  const timeUp = ms <= 0;
  const [strokes, setStrokes] = useState<DrawStroke[]>(() => game.strokes);
  const [live, setLive] = useState<DrawStroke | null>(null);
  const [color, setColor] = useState(0);
  const [width, setWidth] = useState(1);
  const [done, setDone] = useState(game.done);
  const [touched, setTouched] = useState(() => game.strokes.length > 0 || !game.canSwap);
  const [note, setNote] = useState<string | null>(null);

  const strokesRef = useRef<DrawStroke[]>(game.strokes);
  const liveRef = useRef<DrawStroke | null>(null);
  const activeId = useRef<number | null>(null);
  const seq = useRef(game.lastSeq);
  const queue = useRef<QueueItem[]>([]);
  const pumping = useRef(false);
  const alive = useRef(true);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const tool = useRef({ color, width });
  tool.current = { color, width };

  const pump = useCallback(async () => {
    if (pumping.current) return;
    pumping.current = true;
    try {
      while (queue.current.length > 0) {
        const item = queue.current[0] as QueueItem;
        const payload = item.kind === 'op' ? { type: 'op', seq: item.seq, op: item.op } : { type: 'done', done: item.done };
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
      finishStroke(false);
    };
  }, [finishStroke]);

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

  const blocked = timeUp || state.paused;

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

  const swap = async () => {
    const r = await request('game:input', { payload: { type: 'swap' } });
    if (!r.ok) setNote(errorText(r.error));
  };

  const showSwap = game.canSwap && !touched && !blocked;

  return (
    <div className="draw-phone">
      <div className="d-top">
        <div className="d-myword">
          <span className="d-hint">{t.draw.drawThis}</span>
          <strong>{game.myWord}</strong>
        </div>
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
        {showSwap ? (
          <button type="button" className="btn btn-alt d-swap" onClick={() => void swap()}>
            {t.draw.otherWord}
          </button>
        ) : null}
      </div>
      {note ? <p className="error d-note">{note}</p> : null}
    </div>
  );
}

function GuessForm({ game }: { game: DrawPlayerView }) {
  const t = useT();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const { ms } = useRemaining(game, false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value) return;
    input.current?.focus();
    const r = await request('game:input', { payload: { type: 'guess', text: value } });
    if (r.ok) {
      setText('');
      setError(null);
    } else setError(errorText(r.error));
    input.current?.focus();
  };

  const result = game.lastResult;

  return (
    <div className="phone-quiz">
      <div className="d-top">
        <div className="d-pattern d-pattern-phone" aria-label={t.draw.word}>
          {game.pattern}
          <span className="d-hint"> {t.draw.lettersShort(letterCount(game.pattern))}</span>
        </div>
        <span className="seconds d-seconds">{Math.ceil(ms / 1000)}</span>
      </div>
      <TimerBar fraction={game.durationMs > 0 ? Math.min(1, ms / game.durationMs) : 0} />
      {game.solved ? (
        <>
          <p className="verdict ok">{t.draw.youGuessed(result?.points ?? 0)}</p>
          <p className="hint">{t.common.waitOthers}</p>
        </>
      ) : (
        <form className="d-guess" onSubmit={(e) => void submit(e)}>
          <input
            ref={input}
            className="input"
            value={text}
            onChange={(e) => setText(e.target.value.slice(0, DRAW_GUESS_MAX))}
            maxLength={DRAW_GUESS_MAX}
            autoFocus
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="send"
            placeholder={t.draw.guessPlaceholder}
          />
          <button className="btn btn-big" type="submit" disabled={text.trim().length === 0}>
            {t.common.send}
          </button>
        </form>
      )}
      {!game.solved && result ? (
        <p key={result.n} className={`verdict ${result.kind === 'close' ? 'd-almost' : 'bad'}`}>
          {result.kind === 'close' ? t.draw.close : t.draw.wrong}
        </p>
      ) : null}
      {error ? <p className="error">{error}</p> : null}
    </div>
  );
}

export function DrawPlayer({ state, game }: { state: PlayerState; game: DrawPlayerView }) {
  const t = useT();
  if (game.phase === 'draw') return <DrawSheet state={state} game={game} />;

  if (game.phase === 'guess') {
    if (game.isArtist)
      return (
        <div className="phone-quiz">
          <p className="label">{t.draw.yours}</p>
          <h2 className="d-word-phone">{game.myWord}</h2>
          <p className="verdict">{t.draw.keepQuiet}</p>
        </div>
      );
    return <GuessForm key={game.index} game={game} />;
  }

  if (game.phase === 'reveal' && game.reveal) {
    const r = game.reveal;
    return (
      <div className="phone-quiz">
        <p className="label">{t.draw.itWas}</p>
        <h2 className="d-word-phone">{r.word}</h2>
        {r.gained > 0 ? <p className="big-gain">+{r.gained}</p> : <p className="verdict bad">{game.isArtist ? t.draw.nobodyGuessed : t.draw.notGuessed}</p>}
        <p className="hint">
          {t.common.yourPlace(game.me.place, game.me.score)}
        </p>
      </div>
    );
  }

  if (game.phase === 'final')
    return (
      <>
        {game.noDrawings ? <p className="notice">{t.draw.noDrawingsPhone}</p> : null}
        <PhoneScoreboard state={state} phase="final" me={game.me} standings={game.standings} />
      </>
    );

  return null;
}
