import {
  CHAIN_LIKES,
  chainInputSchema,
  type ChainHostEntry,
  type ChainHostView,
  type ChainPhase,
  type ChainPlayerView,
  type ChainSource,
  type DrawStroke,
  type Standing,
} from '../../shared/protocol';
import { levenshtein, normalizeGuess } from './draw';
import { DrawingPad } from './drawingPad';
import type { Prompt } from './funny';
import { PhaseTimer, computeStandings, pickUnused, shuffle } from './shared';
import type { Game, GameContext, InputResult } from './types';

export interface ChainOptions {
  /** Ready phrases offered in the first step. */
  prompts: Prompt[];
  textMs: number;
  drawMs: number;
  showTextMs: number;
  showDrawingMs: number;
  showMissedMs: number;
  /** The last entry of a chain, whatever it is. */
  showLastMs: number;
  /** The last entry is never cut shorter than this when the likes run out. */
  showMinMs: number;
}

export const DEFAULT_CHAIN_TIMING = {
  textMs: 45_000,
  drawMs: 75_000,
  showTextMs: 4_000,
  showDrawingMs: 6_000,
  showMissedMs: 1_500,
  showLastMs: 9_000,
  showMinMs: 3_000,
};

const MAX_STEPS = 5;
const IDEAS_PER_PLAYER = 3;
const LIKE_POINTS = 100;
const WORKS_POINTS = 100;
/** How far, as a share of the first phrase, the last one may drift and still count as the same. */
const WORKS_DRIFT = 0.2;

interface Entry {
  authorId: string;
  kind: 'text' | 'drawing' | 'missed';
  text: string | null;
  strokes: DrawStroke[];
  auto: boolean;
  /** Ids of the players who liked it. */
  likes: Set<string>;
}

/** What a player is doing in the current step. */
interface Work {
  pad: DrawingPad;
  text: string | null;
}

/** The first and the last written text are the same phrase again, with a drawing somewhere between them. */
function phoneWorks(entries: Entry[]): boolean {
  const texts = entries.flatMap((e, i) => (e.kind === 'text' ? [i] : []));
  const first = texts[0];
  const last = texts[texts.length - 1];
  if (first === undefined || last === undefined || first === last) return false;
  if (!entries.slice(first + 1, last).some((e) => e.kind === 'drawing')) return false;
  const a = normalizeGuess(entries[first]!.text!);
  const b = normalizeGuess(entries[last]!.text!);
  if (!a || !b) return false;
  return a === b || levenshtein(a, b) <= Math.floor(WORKS_DRIFT * Array.from(a).length);
}

const likeable = (e: Entry, playerId: string) => e.kind !== 'missed' && !e.auto && e.authorId !== playerId;

export function createChainGame(ctx: GameContext, options: ChainOptions): Game<ChainHostView, ChainPlayerView> {
  return new ChainGame(ctx, options);
}

class ChainGame implements Game {
  private phase: ChainPhase | 'idle' = 'idle';
  /** Player ids in the order of the circle; chain `c` was started by seat `c`. */
  private seats: string[] = [];
  private steps = 0;
  private step = 0;
  private chains: Entry[][] = [];
  private work = new Map<string, Work>();
  private readonly ideas = new Map<string, string[]>();
  /** Chain on the screen and how many of its entries have appeared. */
  private shown = 0;
  private revealed = 0;
  private works = false;
  /** The stay of the last entry has already been cut short. */
  private closing = false;
  private readonly points = new Map<string, number>();
  private readonly timer: PhaseTimer;

  constructor(
    private readonly ctx: GameContext,
    private readonly opts: ChainOptions,
  ) {
    this.timer = new PhaseTimer(ctx, () => this.advance());
  }

  start(): void {
    const players = this.ctx.players();
    for (const p of players) this.points.set(p.id, 0);
    this.seats = shuffle(
      players.map((p) => p.id),
      this.ctx.random,
    );
    this.steps = Math.min(MAX_STEPS, players.length);
    this.chains = this.seats.map(() => []);
    const picked = pickUnused(this.opts.prompts, players.length * IDEAS_PER_PLAYER, this.ctx, 'chainUsed');
    this.seats.forEach((id, i) => {
      // With a small pool players share ideas, but nobody sees the same one twice.
      const count = Math.min(IDEAS_PER_PLAYER, picked.length);
      this.ideas.set(
        id,
        Array.from({ length: count }, (_, k) => picked[(i * IDEAS_PER_PLAYER + k) % picked.length]!.text),
      );
    });
    this.beginStep(1);
  }

  // ---- Phase machine ----

  /** Odd steps are written, even ones drawn. */
  private drawing(step = this.step): boolean {
    return step % 2 === 0;
  }

  private beginStep(step: number): void {
    this.step = step;
    this.phase = this.drawing() ? 'draw' : 'write';
    this.work = new Map(this.seats.map((id) => [id, { pad: new DrawingPad(), text: null }]));
    this.timer.arm(this.drawing() ? this.opts.drawMs : this.opts.textMs);
  }

  /** The chain that the player in this seat continues at the current step. */
  private chainOfSeat(seat: number): Entry[] {
    const n = this.seats.length;
    return this.chains[(seat - (this.step - 1) + n) % n]!;
  }

  private endStep(): void {
    this.seats.forEach((id, seat) => {
      const work = this.work.get(id)!;
      const entry: Entry = { authorId: id, kind: 'missed', text: null, strokes: [], auto: false, likes: new Set() };
      if (this.drawing()) {
        if (work.pad.strokes.length > 0) Object.assign(entry, { kind: 'drawing', strokes: work.pad.strokes });
      } else if (work.text !== null) Object.assign(entry, { kind: 'text', text: work.text });
      // A chain must start with something.
      else if (this.step === 1) Object.assign(entry, { kind: 'text', text: this.ideas.get(id)![0], auto: true });
      this.chainOfSeat(seat).push(entry);
    });
    if (this.step < this.steps) this.beginStep(this.step + 1);
    else this.showChain(0);
  }

  private showChain(index: number): void {
    if (index >= this.chains.length) {
      this.phase = 'final';
      this.timer.stop();
      return;
    }
    this.phase = 'show';
    this.shown = index;
    this.revealed = 0;
    this.works = false;
    this.closing = false;
    this.showEntry();
  }

  private showEntry(): void {
    const chain = this.chains[this.shown]!;
    const entry = chain[this.revealed]!;
    this.revealed++;
    if (this.revealed < chain.length) {
      const ms = { text: this.opts.showTextMs, drawing: this.opts.showDrawingMs, missed: this.opts.showMissedMs }[entry.kind];
      this.timer.arm(ms);
      return;
    }
    this.works = phoneWorks(chain);
    if (this.works) {
      for (const e of chain) if (e.kind !== 'missed' && !e.auto) this.gain(e.authorId, WORKS_POINTS);
    }
    this.timer.arm(this.opts.showLastMs);
    this.checkEarlyEnd();
  }

  private gain(id: string, points: number): void {
    this.points.set(id, (this.points.get(id) ?? 0) + points);
  }

  private advance(): void {
    this.timer.clear();
    if (this.phase === 'write' || this.phase === 'draw') this.endStep();
    else if (this.phase === 'show') {
      if (this.revealed < this.chains[this.shown]!.length) this.showEntry();
      else this.showChain(this.shown + 1);
    }
    this.ctx.onChange();
  }

  // ---- Input ----

  handleInput(playerId: string, payload: unknown): InputResult {
    const parsed = chainInputSchema.safeParse(payload);
    if (!parsed.success) return { ok: false, error: 'bad_input' };
    if (!this.points.has(playerId)) return { ok: false, error: 'not_allowed' };
    const input = parsed.data;
    const rightPhase =
      input.type === 'like' ? this.phase === 'show' : input.type === 'text' ? this.phase === 'write' : this.phase === 'draw';
    if (!rightPhase || (input.type !== 'like' && input.step !== this.step)) return { ok: false, error: 'wrong_phase' };
    if (this.timer.isPaused) return { ok: false, error: 'paused' };
    if (this.timer.remaining() <= 0) return { ok: false, error: 'time_up' };

    if (input.type === 'like') return this.like(playerId, input.entry);

    const work = this.work.get(playerId)!;
    if (input.type === 'op') {
      const { result, reopened } = work.pad.apply(input.seq, input.op);
      // Ops are not rebroadcast; only drawing again after "done" changes what the host shows.
      if (reopened) this.ctx.onChange();
      return result;
    }
    if (input.type === 'done') {
      if (!work.pad.setDone(input.done)) return { ok: true };
    } else {
      if (work.text !== null) return { ok: false, error: 'already_answered' };
      work.text = input.text;
    }
    if (!this.checkEarlyEnd()) this.ctx.onChange();
    return { ok: true };
  }

  private like(playerId: string, index: number): InputResult {
    const chain = this.chains[this.shown]!;
    const entry = index < this.revealed ? chain[index] : undefined;
    if (!entry) return { ok: false, error: 'bad_input' };
    if (entry.kind === 'missed' || entry.auto) return { ok: false, error: 'not_allowed' };
    if (entry.authorId === playerId) return { ok: false, error: 'own_answer' };
    if (entry.likes.has(playerId)) return { ok: false, error: 'already_answered' };
    if (this.likesUsed(playerId) >= CHAIN_LIKES) return { ok: false, error: 'no_likes_left' };
    entry.likes.add(playerId);
    this.gain(entry.authorId, LIKE_POINTS);
    if (!this.checkEarlyEnd()) this.ctx.onChange();
    return { ok: true };
  }

  private likesUsed(playerId: string): number {
    return this.chains[this.shown]!.filter((e) => e.likes.has(playerId)).length;
  }

  /** Ends a step, or the stay of a chain, once every connected player is through. Returns true if it did. */
  private checkEarlyEnd(): boolean {
    if (this.timer.isPaused) return false;
    const connected = this.ctx.players().filter((p) => p.connected);
    if (connected.length === 0) return false;
    if (this.phase === 'write' || this.phase === 'draw') {
      const drawing = this.phase === 'draw';
      const done = (id: string) => (drawing ? this.work.get(id)!.pad.done : this.work.get(id)!.text !== null);
      if (!connected.every((p) => done(p.id))) return false;
    } else if (this.phase === 'show') {
      const chain = this.chains[this.shown]!;
      if (this.closing || this.revealed < chain.length) return false;
      const spent = (id: string) => this.likesUsed(id) >= CHAIN_LIKES || chain.every((e) => !likeable(e, id) || e.likes.has(id));
      if (!connected.every((p) => spent(p.id))) return false;
      const floor = Math.min(this.opts.showMinMs, this.opts.showLastMs);
      const elapsed = this.timer.duration - this.timer.remaining();
      if (elapsed < floor) {
        this.closing = true;
        this.timer.clear();
        this.timer.arm(floor - elapsed);
        return false;
      }
    } else return false;
    this.advance();
    return true;
  }

  onPlayerConnectionChange(): void {
    this.checkEarlyEnd();
  }

  // ---- Pause ----

  pause(): void {
    this.timer.pause();
  }

  resume(): void {
    // Someone may have left during the pause.
    if (this.timer.resume() && !this.checkEarlyEnd()) this.ctx.onChange();
  }

  // ---- Views ----

  private standings(): Standing[] {
    return computeStandings(this.ctx.players(), this.points);
  }

  private base() {
    const show = this.phase === 'show';
    const making = this.phase === 'write' || this.phase === 'draw';
    return {
      game: 'chain' as const,
      phase: this.phase === 'idle' ? ('write' as const) : this.phase,
      index: making ? this.step : show ? this.shown + 1 : 0,
      total: making ? this.steps : show ? this.chains.length : 0,
      remainingMs: this.phase === 'final' || this.phase === 'idle' ? 0 : this.timer.remaining(),
      durationMs: this.timer.duration,
      nothing: this.phase === 'final' && this.chains.every((c) => c.every((e) => e.kind === 'missed' || e.auto)),
    };
  }

  private revealedEntries(): Entry[] {
    return this.phase === 'show' ? this.chains[this.shown]!.slice(0, this.revealed) : [];
  }

  hostView(): ChainHostView {
    const ready = this.ctx
      .players()
      .map((p) => p.id)
      .filter((id) => {
        const work = this.work.get(id);
        if (!work) return false;
        return this.phase === 'write' ? work.text !== null : this.phase === 'draw' && work.pad.done;
      });
    const entries: ChainHostEntry[] = this.revealedEntries().map((e) => ({
      authorId: e.authorId,
      kind: e.kind,
      text: e.text,
      strokes: e.strokes,
      auto: e.auto,
      likes: e.likes.size,
    }));
    return {
      ...this.base(),
      ready,
      chain: this.phase === 'show' ? { entries, length: this.chains[this.shown]!.length, works: this.works } : null,
      standings: this.standings(),
    };
  }

  /** The latest entry of the player's chain that is not missed; never says who made it. */
  private sourceFor(playerId: string): ChainSource | null {
    const seat = this.seats.indexOf(playerId);
    if (seat < 0 || this.step <= 1 || (this.phase !== 'write' && this.phase !== 'draw')) return null;
    const entry = this.chainOfSeat(seat).findLast((e) => e.kind !== 'missed');
    if (!entry) return null;
    return entry.kind === 'drawing' ? { kind: 'drawing', strokes: entry.strokes } : { kind: 'text', text: entry.text! };
  }

  playerView(playerId: string): ChainPlayerView {
    const standings = this.standings();
    const me = standings.find((s) => s.id === playerId);
    const work = this.work.get(playerId);
    const writing = this.phase === 'write';
    const drawing = this.phase === 'draw';
    const chain =
      this.phase === 'show'
        ? {
            entries: this.revealedEntries().map((e) => ({
              authorId: e.authorId,
              kind: e.kind,
              text: e.text,
              auto: e.auto,
              mine: e.authorId === playerId,
              liked: e.likes.has(playerId),
            })),
            length: this.chains[this.shown]!.length,
            works: this.works,
          }
        : null;
    return {
      ...this.base(),
      source: this.sourceFor(playerId),
      ideas: writing && this.step === 1 ? [...(this.ideas.get(playerId) ?? [])] : [],
      myText: writing ? (work?.text ?? null) : null,
      strokes: drawing && work ? work.pad.strokes : [],
      lastSeq: drawing && work ? work.pad.lastSeq : 0,
      done: drawing && !!work?.pad.done,
      chain,
      likesLeft: chain && work ? CHAIN_LIKES - this.likesUsed(playerId) : 0,
      me: { score: me?.score ?? 0, place: me?.place ?? standings.length },
      standings: this.phase === 'final' ? standings : [],
    };
  }

  isFinished(): boolean {
    return this.phase === 'final';
  }

  scores(): Record<string, number> {
    return Object.fromEntries(this.points);
  }

  dispose(): void {
    this.timer.clear();
    this.phase = 'final';
  }
}
