import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  DRAW_MAX_POINTS,
  DRAW_MAX_STROKES,
  drawInputSchema,
  type DrawFeedEntry,
  type DrawHostView,
  type DrawPhase,
  type DrawPlayerView,
  type DrawReveal,
  type DrawStroke,
  type Standing,
} from '../../shared/protocol';
import { PhaseTimer, computeStandings, pickUnused, shuffle } from './shared';
import type { Game, GameContext, InputResult } from './types';

// ---- Matching ----

/** Azerbaijani letters as people type them without the right keyboard; `w` is the usual chat spelling of `ş`. */
const PLAIN_LETTERS: Record<string, string> = { ё: 'е', ə: 'e', ı: 'i', ğ: 'g', ş: 's', ç: 'c', ö: 'o', ü: 'u', w: 's' };

/**
 * Lower case, letters folded to their plain form, everything except letters and digits dropped. The same for
 * every language. `İ` lower-cases to `i` plus a combining dot, which the last step removes.
 */
export function normalizeGuess(s: string): string {
  return s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[ёəığşçöüw]/g, (ch) => PLAIN_LETTERS[ch] as string)
    .replace(/[^\p{L}\p{N}]/gu, '');
}

export function levenshtein(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min((prev[j] as number) + 1, (cur[j - 1] as number) + 1, (prev[j - 1] as number) + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[y.length] as number;
}

export type GuessKind = 'right' | 'close' | 'wrong';

/** Normalised word and alias -> ids of the bank entries that own it. */
export type BankIndex = Map<string, Set<string>>;

export function buildBankIndex(words: DrawWord[]): BankIndex {
  const index: BankIndex = new Map();
  for (const w of words) {
    for (const key of [w.word, ...(w.aliases ?? [])].map(normalizeGuess)) {
      if (!key) continue;
      const owners = index.get(key) ?? new Set<string>();
      owners.add(w.id);
      index.set(key, owners);
    }
  }
  return index;
}

/** Classifies a guess that is already normalised and not empty. */
export function classifyGuess(guess: string, target: DrawWord, bank: BankIndex): GuessKind {
  const word = normalizeGuess(target.word);
  const aliases = (target.aliases ?? []).map(normalizeGuess).filter(Boolean);
  if (guess === word || aliases.includes(guess)) return 'right';
  const owners = bank.get(guess);
  const otherWord = owners !== undefined && [...owners].some((id) => id !== target.id);
  const long = Array.from(word).length >= 5;
  if (long && !otherWord && levenshtein(guess, word) === 1) return 'right';
  const guessLen = Array.from(guess).length;
  if (long && levenshtein(guess, word) === 2) return 'close';
  for (const key of [word, ...aliases]) {
    const shorter = Math.min(guessLen, Array.from(key).length);
    if (shorter >= 4 && (guess.includes(key) || key.includes(guess))) return 'close';
  }
  return 'wrong';
}

/** Letters and digits as "_", everything else (spaces, hyphens) kept. */
export function wordPattern(word: string): string {
  return word.replace(/[\p{L}\p{N}]/gu, '_');
}

// ---- Content ----

export const drawWordSchema = z.object({
  id: z.string().min(1),
  word: z.string().min(1),
  aliases: z.array(z.string().min(1)).optional(),
});

export const drawWordsSchema = z.array(drawWordSchema).superRefine((list, ctx) => {
  const ids = new Set<string>();
  const words = new Set<string>();
  for (const w of list) {
    if (ids.has(w.id)) ctx.addIssue({ code: 'custom', message: `duplicate word id ${w.id}` });
    const key = normalizeGuess(w.word);
    if (!key) ctx.addIssue({ code: 'custom', message: `empty word for ${w.id}` });
    else if (words.has(key)) ctx.addIssue({ code: 'custom', message: `duplicate word for ${w.id}` });
    ids.add(w.id);
    words.add(key);
  }
});

export type DrawWord = z.infer<typeof drawWordSchema>;

const DEFAULT_CONTENT = path.resolve(import.meta.dirname, '../content/draw.ru.json');

/** Reads and schema-checks the word bank. Throws on invalid content. */
export function loadDrawWords(file: string = DEFAULT_CONTENT): DrawWord[] {
  return drawWordsSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
}

// ---- Game ----

export interface DrawOptions {
  words: DrawWord[];
  drawMs: number;
  guessMs: number;
  revealMs: number;
}

export const DEFAULT_DRAW_TIMING = { drawMs: 75_000, guessMs: 30_000, revealMs: 6_000 };

const BASE_GUESS_POINTS = 200;
const SPEED_GUESS_POINTS = 300;
const ARTIST_POINTS_PER_GUESSER = 100;
const MIN_GUESS_GAP_MS = 400;
const MAX_GUESSES = 30;
const FEED_SIZE = 8;

interface Sheet {
  word: DrawWord;
  spare: DrawWord | null;
  swapped: boolean;
  /** Any op was accepted, so the word can no longer be swapped. */
  touched: boolean;
  strokes: DrawStroke[];
  points: number;
  lastSeq: number;
  done: boolean;
}

interface Attempt {
  count: number;
  lastAt: number;
  solved: boolean;
  last: { kind: GuessKind; points: number; n: number } | null;
}

interface Session {
  artistId: string;
  attempts: Map<string, Attempt>;
  /** Players who guessed it, in order, with the points they got. */
  guessers: { id: string; points: number }[];
  feed: DrawFeedEntry[];
  artistPoints: number;
}

export function createDrawGame(ctx: GameContext, options: DrawOptions): Game<DrawHostView, DrawPlayerView> {
  return new DrawGame(ctx, options);
}

class DrawGame implements Game {
  private phase: DrawPhase | 'idle' = 'idle';
  private readonly sheets = new Map<string, Sheet>();
  private readonly points = new Map<string, number>();
  private queue: string[] = [];
  private index = -1;
  private session: Session | null = null;
  private readonly bank: BankIndex;
  private readonly timer: PhaseTimer;

  constructor(
    private readonly ctx: GameContext,
    private readonly opts: DrawOptions,
  ) {
    this.bank = buildBankIndex(opts.words);
    this.timer = new PhaseTimer(ctx, () => this.advance());
  }

  start(): void {
    const players = this.ctx.players();
    for (const p of players) this.points.set(p.id, 0);
    // One word and one spare for the swap per player.
    const picked = pickUnused(this.opts.words, players.length * 2, this.ctx, 'drawUsed');
    players.forEach((p, i) => {
      const word = picked[i] as DrawWord;
      this.sheets.set(p.id, {
        word,
        spare: picked[players.length + i] ?? null,
        swapped: false,
        touched: false,
        strokes: [],
        points: 0,
        lastSeq: 0,
        done: false,
      });
    });
    this.phase = 'draw';
    this.timer.arm(this.opts.drawMs);
  }

  // ---- Phase machine ----

  private advance(): void {
    this.timer.clear();
    if (this.phase === 'draw') {
      this.queue = shuffle(
        this.ctx
          .players()
          .map((p) => p.id)
          .filter((id) => (this.sheets.get(id)?.strokes.length ?? 0) > 0),
        this.ctx.random,
      );
      this.index = -1;
      this.nextDrawing();
    } else if (this.phase === 'guess') this.beginReveal();
    else if (this.phase === 'reveal') this.nextDrawing();
    this.ctx.onChange();
  }

  private nextDrawing(): void {
    this.index++;
    const artistId = this.queue[this.index];
    if (artistId === undefined) {
      this.phase = 'final';
      this.session = null;
      this.timer.stop();
      return;
    }
    this.session = { artistId, attempts: new Map(), guessers: [], feed: [], artistPoints: 0 };
    this.phase = 'guess';
    this.timer.arm(this.opts.guessMs);
  }

  private beginReveal(): void {
    const s = this.session as Session;
    s.artistPoints = s.guessers.length * ARTIST_POINTS_PER_GUESSER;
    this.points.set(s.artistId, (this.points.get(s.artistId) ?? 0) + s.artistPoints);
    this.phase = 'reveal';
    this.timer.arm(this.opts.revealMs);
  }

  private remainingMs(): number {
    if (this.phase === 'final' || this.phase === 'idle') return 0;
    return this.timer.remaining();
  }

  // ---- Input ----

  handleInput(playerId: string, payload: unknown): InputResult {
    const parsed = drawInputSchema.safeParse(payload);
    if (!parsed.success) return { ok: false, error: 'bad_input' };
    const sheet = this.sheets.get(playerId);
    if (!sheet) return { ok: false, error: 'not_allowed' };
    const input = parsed.data;
    const expected: DrawPhase = input.type === 'guess' ? 'guess' : 'draw';
    if (this.phase !== expected) return { ok: false, error: 'wrong_phase' };
    if (this.timer.isPaused) return { ok: false, error: 'paused' };
    if (this.timer.remaining() <= 0) return { ok: false, error: 'time_up' };

    if (input.type === 'guess') return this.handleGuess(playerId, input.text);

    if (input.type === 'swap') {
      if (sheet.swapped || sheet.touched || !sheet.spare) return { ok: false, error: 'not_allowed' };
      sheet.word = sheet.spare;
      sheet.spare = null;
      sheet.swapped = true;
      this.ctx.onChange();
      return { ok: true };
    }

    if (input.type === 'done') {
      if (sheet.done === input.done) return { ok: true };
      sheet.done = input.done;
      if (!this.checkEarlyEnd()) this.ctx.onChange();
      return { ok: true };
    }

    // Drawing op: a retry is acknowledged, a gap is an error.
    if (input.seq <= sheet.lastSeq) return { ok: true };
    if (input.seq > sheet.lastSeq + 1) return { ok: false, error: 'bad_input' };
    const op = input.op;
    if (op.kind === 'stroke') {
      const n = op.stroke.p.length / 2;
      if (sheet.strokes.length >= DRAW_MAX_STROKES || sheet.points + n > DRAW_MAX_POINTS) {
        // The op is consumed so the client's queue does not stall on it.
        sheet.lastSeq = input.seq;
        return { ok: false, error: 'drawing_too_big' };
      }
      sheet.strokes.push(op.stroke);
      sheet.points += n;
    } else if (op.kind === 'undo') {
      const last = sheet.strokes.pop();
      if (last) sheet.points -= last.p.length / 2;
    } else {
      sheet.strokes = [];
      sheet.points = 0;
    }
    sheet.lastSeq = input.seq;
    sheet.touched = true;
    // Ops are not rebroadcast; only drawing again after "done" changes what the host shows.
    if (sheet.done) {
      sheet.done = false;
      this.ctx.onChange();
    }
    return { ok: true };
  }

  private handleGuess(playerId: string, raw: string): InputResult {
    const s = this.session as Session;
    if (playerId === s.artistId) return { ok: false, error: 'not_allowed' };
    const attempt = s.attempts.get(playerId) ?? { count: 0, lastAt: -Infinity, solved: false, last: null };
    if (attempt.solved) return { ok: false, error: 'already_answered' };
    const guess = normalizeGuess(raw);
    if (!guess) return { ok: false, error: 'bad_input' };
    const now = this.ctx.now();
    if (now - attempt.lastAt < MIN_GUESS_GAP_MS || attempt.count >= MAX_GUESSES) return { ok: false, error: 'too_fast' };
    s.attempts.set(playerId, attempt);
    attempt.lastAt = now;
    attempt.count++;

    const target = (this.sheets.get(s.artistId) as Sheet).word;
    const kind = classifyGuess(guess, target, this.bank);
    let gained = 0;
    if (kind === 'right') {
      const duration = this.timer.duration;
      gained = BASE_GUESS_POINTS + Math.round((SPEED_GUESS_POINTS * this.timer.remaining()) / duration);
      attempt.solved = true;
      s.guessers.push({ id: playerId, points: gained });
      this.points.set(playerId, (this.points.get(playerId) ?? 0) + gained);
    } else {
      const text = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
      s.feed.push({ playerId, text: kind === 'close' ? null : text, close: kind === 'close' });
      if (s.feed.length > FEED_SIZE) s.feed.shift();
    }
    attempt.last = { kind, points: gained, n: attempt.count };
    if (!this.checkEarlyEnd()) this.ctx.onChange();
    return { ok: true };
  }

  /** Ends the draw or guess phase once everyone who can act has acted. Returns true if it did. */
  private checkEarlyEnd(): boolean {
    if (this.timer.isPaused) return false;
    const connected = this.ctx.players().filter((p) => p.connected);
    let done: boolean;
    if (this.phase === 'draw') {
      done = connected.length > 0 && connected.every((p) => this.sheets.get(p.id)?.done);
    } else if (this.phase === 'guess') {
      const s = this.session as Session;
      const guessers = connected.filter((p) => p.id !== s.artistId);
      done = guessers.length > 0 && guessers.every((p) => s.attempts.get(p.id)?.solved);
    } else return false;
    if (!done) return false;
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

  private artistSheet(): Sheet | null {
    return this.session && (this.phase === 'guess' || this.phase === 'reveal') ? (this.sheets.get(this.session.artistId) ?? null) : null;
  }

  private base() {
    const inRound = this.phase === 'guess' || this.phase === 'reveal';
    const sheet = this.artistSheet();
    return {
      game: 'draw' as const,
      phase: this.phase === 'idle' ? ('draw' as const) : this.phase,
      index: inRound ? this.index + 1 : 0,
      total: inRound ? this.queue.length : 0,
      remainingMs: this.remainingMs(),
      durationMs: this.timer.duration,
      noDrawings: this.phase === 'final' && this.queue.length === 0,
      pattern: this.phase === 'guess' && sheet ? wordPattern(sheet.word.word) : null,
      artistId: inRound && this.session ? this.session.artistId : null,
    };
  }

  private revealInfo(): DrawReveal | null {
    const sheet = this.artistSheet();
    if (this.phase !== 'reveal' || !sheet || !this.session) return null;
    return {
      word: sheet.word.word,
      guessers: this.session.guessers.map((g) => ({ ...g })),
      artistPoints: this.session.artistPoints,
    };
  }

  hostView(): DrawHostView {
    const s = this.session;
    return {
      ...this.base(),
      finished: this.phase === 'draw' ? this.ctx.players().filter((p) => this.sheets.get(p.id)?.done).map((p) => p.id) : [],
      strokes: this.artistSheet()?.strokes ?? [],
      guessed: this.phase === 'guess' && s ? s.guessers.map((g) => g.id) : [],
      feed: this.phase === 'guess' && s ? s.feed.map((f) => ({ ...f })) : [],
      reveal: this.revealInfo(),
      standings: this.standings(),
    };
  }

  playerView(playerId: string): DrawPlayerView {
    const sheet = this.sheets.get(playerId);
    const s = this.session;
    const standings = this.standings();
    const me = standings.find((r) => r.id === playerId);
    const drawing = this.phase === 'draw';
    const guessing = this.phase === 'guess';
    const isArtist = (guessing || this.phase === 'reveal') && s?.artistId === playerId;
    const attempt = s?.attempts.get(playerId);
    const reveal = this.revealInfo();
    return {
      ...this.base(),
      myWord: sheet && (drawing || (guessing && isArtist)) ? sheet.word.word : null,
      canSwap: drawing && !!sheet && !sheet.swapped && !sheet.touched && sheet.spare !== null,
      strokes: drawing && sheet ? sheet.strokes : [],
      lastSeq: drawing && sheet ? sheet.lastSeq : 0,
      done: drawing && !!sheet?.done,
      isArtist,
      solved: guessing && !!attempt?.solved,
      lastResult: guessing && attempt?.last ? { ...attempt.last } : null,
      reveal: reveal ? { ...reveal, gained: isArtist ? reveal.artistPoints : (reveal.guessers.find((g) => g.id === playerId)?.points ?? 0) } : null,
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
