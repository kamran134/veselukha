import { DRAW_MAX_POINTS, DRAW_MAX_STROKES, type DrawOp, type DrawStroke } from '../../shared/protocol';
import type { InputResult } from './types';

/** One player's drawing sheet, built from numbered ops; shared by the games where players draw on phones. */
export class DrawingPad {
  strokes: DrawStroke[] = [];
  lastSeq = 0;
  done = false;
  /** Any op was accepted. */
  touched = false;
  private points = 0;

  /**
   * Applies one op. A retry is acknowledged and a gap is an error. `reopened` is true when the op took the
   * player's "done" back, which is the only change of an op that others can see.
   */
  apply(seq: number, op: DrawOp): { result: InputResult; reopened: boolean } {
    const result = (r: InputResult, reopened = false) => ({ result: r, reopened });
    if (seq <= this.lastSeq) return result({ ok: true });
    if (seq > this.lastSeq + 1) return result({ ok: false, error: 'bad_input' });
    if (op.kind === 'stroke') {
      const n = op.stroke.p.length / 2;
      if (this.strokes.length >= DRAW_MAX_STROKES || this.points + n > DRAW_MAX_POINTS) {
        // The op is consumed so the client's queue does not stall on it.
        this.lastSeq = seq;
        return result({ ok: false, error: 'drawing_too_big' });
      }
      this.strokes.push(op.stroke);
      this.points += n;
    } else if (op.kind === 'undo') {
      const last = this.strokes.pop();
      if (last) this.points -= last.p.length / 2;
    } else {
      this.strokes = [];
      this.points = 0;
    }
    this.lastSeq = seq;
    this.touched = true;
    const reopened = this.done;
    this.done = false;
    return result({ ok: true }, reopened);
  }

  /** Returns true if the flag changed. */
  setDone(done: boolean): boolean {
    if (this.done === done) return false;
    this.done = done;
    return true;
  }
}
