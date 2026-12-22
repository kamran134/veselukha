import fs from 'node:fs';
import { z } from 'zod';
import {
  SPY_MIN_WORDS,
  spyInputSchema,
  type SpyHostView,
  type SpyOutcome,
  type SpyPhase,
  type SpyPlayerView,
  type SpyReveal,
  type Standing,
} from '../../shared/protocol';
import { normalizeGuess } from './draw';
import { PhaseTimer, computeStandings, pickUnused, shuffle } from './shared';
import type { Game, GameContext, InputResult } from './types';

// ---- Content ----

export const spyItemSchema = z.object({
  id: z.string().min(1),
  category: z.string().min(1),
  words: z.array(z.string().min(1)).min(SPY_MIN_WORDS),
});

export type SpyItem = z.infer<typeof spyItemSchema>;

export const spyItemsSchema = z.array(spyItemSchema).superRefine((list, ctx) => {
  const ids = new Set<string>();
  const categories = new Set<string>();
  list.forEach((item, i) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', path: [i], message: `${message} (${item.id})` });
    if (ids.has(item.id)) fail('duplicate id');
    ids.add(item.id);
    const category = item.category.trim().toLowerCase();
    if (categories.has(category)) fail('duplicate category');
    categories.add(category);
    const words = item.words.map(normalizeGuess);
    if (words.some((w) => !w) || new Set(words).size !== words.length) fail('empty or duplicate word');
  });
});

/** Reads and schema-checks the word categories. Throws on invalid content. */
export function loadSpyItems(file: string): SpyItem[] {
  return spyItemsSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
}

// ---- Game ----

export interface SpyOptions {
  items: SpyItem[];
  /** At most this many rounds, and never more than there are players. */
  rounds: number;
  clueMs: number;
  voteMs: number;
  guessMs: number;
  revealMs: number;
  scoreboardMs: number;
}

export const DEFAULT_SPY_TIMING = { rounds: 5, clueMs: 45_000, voteMs: 60_000, guessMs: 25_000, revealMs: 10_000, scoreboardMs: 5_000 };

const VOTE_POINTS = 100;
const CAUGHT_POINTS = 100;
const GUESSED_POINTS = 200;
const ESCAPED_POINTS = 300;
/** Weight of someone who has already been the impostor in this game; never zero, so the last round stays open. */
const REPEAT_WEIGHT = 0.35;
const GUESS_OPTIONS = 8;
/** Shorter words are part of too many innocent hints to be refused. */
const MIN_CHECKED_WORD = 3;

interface Round {
  category: string;
  words: string[];
  word: string;
  impostorId: string;
  /** Player id -> hint, one map per circle. */
  hints: [Map<string, string>, Map<string, string>];
  /** Voter id -> suspected player id. */
  votes: Map<string, string>;
  /** Words offered to a caught impostor, with the right one among them. */
  options: string[];
  picked: string | null;
  reveal: SpyReveal | null;
}

export function createSpyGame(ctx: GameContext, options: SpyOptions): Game<SpyHostView, SpyPlayerView> {
  return new SpyGame(ctx, options);
}

class SpyGame implements Game {
  private phase: SpyPhase | 'idle' = 'idle';
  private items: SpyItem[] = [];
  private round!: Round;
  private index = -1;
  private readonly points = new Map<string, number>();
  private readonly wereImpostor = new Set<string>();
  private readonly timer: PhaseTimer;

  constructor(
    private readonly ctx: GameContext,
    private readonly opts: SpyOptions,
  ) {
    this.timer = new PhaseTimer(ctx, () => this.advance());
  }

  start(): void {
    const players = this.ctx.players();
    for (const p of players) this.points.set(p.id, 0);
    this.items = pickUnused(this.opts.items, Math.min(this.opts.rounds, players.length), this.ctx, 'spyUsed');
    this.index = -1;
    this.nextRound();
  }

  // ---- Phase machine ----

  private nextRound(): void {
    this.index++;
    const item = this.items[this.index] as SpyItem;
    const impostorId = this.pickImpostor();
    this.wereImpostor.add(impostorId);
    this.round = {
      category: item.category,
      words: item.words,
      word: item.words[Math.floor(this.ctx.random() * item.words.length)] as string,
      impostorId,
      hints: [new Map(), new Map()],
      votes: new Map(),
      options: [],
      picked: null,
      reveal: null,
    };
    this.begin('clue1', this.opts.clueMs);
  }

  private pickImpostor(): string {
    const players = this.ctx.players();
    const connected = players.filter((p) => p.connected);
    const pool = (connected.length > 0 ? connected : players).map((p) => ({ id: p.id, weight: this.wereImpostor.has(p.id) ? REPEAT_WEIGHT : 1 }));
    let at = this.ctx.random() * pool.reduce((sum, p) => sum + p.weight, 0);
    for (const p of pool) {
      at -= p.weight;
      if (at < 0) return p.id;
    }
    return (pool[pool.length - 1] as { id: string }).id;
  }

  private begin(phase: SpyPhase, ms: number): void {
    this.timer.clear();
    this.phase = phase;
    this.timer.arm(ms);
  }

  private endVote(): void {
    const round = this.round;
    const count = new Map<string, number>();
    for (const target of round.votes.values()) count.set(target, (count.get(target) ?? 0) + 1);
    const own = count.get(round.impostorId) ?? 0;
    const caught = own > 0 && [...count].every(([id, n]) => id === round.impostorId || n < own);
    if (!caught) return this.beginReveal('escaped');
    const others = shuffle(
      round.words.filter((w) => w !== round.word),
      this.ctx.random,
    ).slice(0, GUESS_OPTIONS - 1);
    round.options = shuffle([round.word, ...others], this.ctx.random);
    this.begin('guess', this.opts.guessMs);
  }

  private beginReveal(outcome: SpyOutcome): void {
    const round = this.round;
    const seats = this.ctx.players().map((p) => p.id);
    const gains: Record<string, number> = {};
    const gain = (id: string, points: number) => {
      gains[id] = (gains[id] ?? 0) + points;
      this.points.set(id, (this.points.get(id) ?? 0) + points);
    };

    for (const id of seats) {
      if (round.votes.get(id) === round.impostorId) gain(id, VOTE_POINTS);
      if (outcome === 'caught' && id !== round.impostorId) gain(id, CAUGHT_POINTS);
    }
    if (outcome === 'guessed') gain(round.impostorId, GUESSED_POINTS);
    if (outcome === 'escaped') gain(round.impostorId, ESCAPED_POINTS);

    round.reveal = {
      word: round.word,
      impostorId: round.impostorId,
      outcome,
      picked: round.picked,
      results: seats
        .map((playerId) => ({ playerId, voterIds: seats.filter((v) => round.votes.get(v) === playerId) }))
        .filter((r) => r.voterIds.length > 0)
        .sort((a, b) => b.voterIds.length - a.voterIds.length),
      gains,
    };
    this.begin('reveal', this.opts.revealMs);
  }

  private advance(): void {
    if (this.phase === 'clue1') this.begin('clue2', this.opts.clueMs);
    else if (this.phase === 'clue2') this.begin('vote', this.opts.voteMs);
    else if (this.phase === 'vote') this.endVote();
    else if (this.phase === 'guess') this.beginReveal(this.round.picked === this.round.word ? 'guessed' : 'caught');
    else if (this.phase === 'reveal') {
      if (this.index >= this.items.length - 1) this.finish();
      else this.begin('scoreboard', this.opts.scoreboardMs);
    } else if (this.phase === 'scoreboard') this.nextRound();
    this.ctx.onChange();
  }

  private finish(): void {
    this.phase = 'final';
    this.timer.stop();
  }

  // ---- Input ----

  handleInput(playerId: string, payload: unknown): InputResult {
    const parsed = spyInputSchema.safeParse(payload);
    if (!parsed.success) return { ok: false, error: 'bad_input' };
    if (!this.points.has(playerId)) return { ok: false, error: 'not_allowed' };
    const input = parsed.data;
    // The phase is checked before anything that depends on the role, so errors tell nobody who the impostor is.
    const right =
      input.type === 'hint' ? this.phase === 'clue1' || this.phase === 'clue2' : this.phase === input.type;
    if (!right) return { ok: false, error: 'wrong_phase' };
    if (this.timer.isPaused) return { ok: false, error: 'paused' };
    if (this.timer.remaining() <= 0) return { ok: false, error: 'time_up' };
    const round = this.round;

    if (input.type === 'hint') {
      const hints = this.circle();
      if (hints.has(playerId)) return { ok: false, error: 'already_answered' };
      const word = normalizeGuess(round.word);
      // Only for those who know the word: refusing it to the impostor would give the word away.
      if (playerId !== round.impostorId && Array.from(word).length >= MIN_CHECKED_WORD && normalizeGuess(input.text).includes(word)) {
        return { ok: false, error: 'clue_is_word' };
      }
      hints.set(playerId, input.text);
    } else if (input.type === 'vote') {
      if (round.votes.has(playerId)) return { ok: false, error: 'already_answered' };
      if (input.playerId === playerId) return { ok: false, error: 'not_yourself' };
      if (!this.points.has(input.playerId)) return { ok: false, error: 'bad_input' };
      round.votes.set(playerId, input.playerId);
    } else {
      if (playerId !== round.impostorId) return { ok: false, error: 'not_allowed' };
      const picked = round.options[input.index];
      if (picked === undefined) return { ok: false, error: 'bad_input' };
      round.picked = picked;
      this.advance();
      return { ok: true };
    }
    if (!this.checkEarlyEnd()) this.ctx.onChange();
    return { ok: true };
  }

  private circle(): Map<string, string> {
    return this.round.hints[this.phase === 'clue2' ? 1 : 0];
  }

  /** Ends a clue or vote phase once every connected player has acted. Returns true if it did. */
  private checkEarlyEnd(): boolean {
    if (this.timer.isPaused) return false;
    let done: Map<string, unknown>;
    if (this.phase === 'clue1' || this.phase === 'clue2') done = this.circle();
    else if (this.phase === 'vote') done = this.round.votes;
    else return false;
    const connected = this.ctx.players().filter((p) => p.connected);
    if (connected.length === 0 || !connected.every((p) => done.has(p.id))) return false;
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
    if (this.timer.resume()) this.ctx.onChange();
  }

  // ---- Views ----

  private standings(): Standing[] {
    return computeStandings(this.ctx.players(), this.points);
  }

  private inRound(): boolean {
    return this.phase !== 'idle' && this.phase !== 'scoreboard' && this.phase !== 'final';
  }

  /** Hints of the circles that are over. */
  private shownHints(): SpyHostView['hints'] {
    if (!this.inRound() || this.phase === 'clue1') return [];
    const circles = this.phase === 'clue2' ? this.round.hints.slice(0, 1) : this.round.hints;
    return this.ctx.players().map((p) => ({ playerId: p.id, texts: circles.map((c) => c.get(p.id) ?? null) }));
  }

  private base() {
    return {
      game: 'spy' as const,
      phase: this.phase === 'idle' ? ('clue1' as const) : this.phase,
      index: Math.max(1, this.index + 1),
      total: this.items.length,
      remainingMs: this.phase === 'final' || this.phase === 'idle' ? 0 : this.timer.remaining(),
      durationMs: this.timer.duration,
      category: this.inRound() ? this.round.category : null,
      hints: this.shownHints(),
    };
  }

  private reveal(): SpyReveal | null {
    const r = this.phase === 'reveal' ? this.round.reveal : null;
    return r ? { ...r, results: r.results.map((x) => ({ playerId: x.playerId, voterIds: [...x.voterIds] })), gains: { ...r.gains } } : null;
  }

  hostView(): SpyHostView {
    const players = this.ctx.players();
    const acted = (map: Map<string, unknown>) => players.filter((p) => map.has(p.id)).map((p) => p.id);
    return {
      ...this.base(),
      submitted: this.phase === 'clue1' || this.phase === 'clue2' ? acted(this.circle()) : [],
      voted: this.phase === 'vote' ? acted(this.round.votes) : [],
      guess: this.phase === 'guess' ? { impostorId: this.round.impostorId, options: [...this.round.options] } : null,
      reveal: this.reveal(),
      standings: this.standings(),
    };
  }

  playerView(playerId: string): SpyPlayerView {
    const standings = this.standings();
    const me = standings.find((s) => s.id === playerId);
    const inRound = this.inRound();
    const impostor = inRound && this.round.impostorId === playerId;
    const reveal = this.reveal();
    return {
      ...this.base(),
      impostor,
      word: inRound && !impostor && this.points.has(playerId) ? this.round.word : null,
      myHint: this.phase === 'clue1' || this.phase === 'clue2' ? (this.circle().get(playerId) ?? null) : null,
      myVote: inRound ? (this.round.votes.get(playerId) ?? null) : null,
      guess:
        this.phase === 'guess'
          ? { impostorId: this.round.impostorId, options: impostor ? [...this.round.options] : null }
          : null,
      reveal: reveal ? { ...reveal, gained: reveal.gains[playerId] ?? 0 } : null,
      me: { score: me?.score ?? 0, place: me?.place ?? standings.length },
      standings: this.phase === 'scoreboard' || this.phase === 'final' ? standings : [],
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
