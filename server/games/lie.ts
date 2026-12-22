import fs from 'node:fs';
import { z } from 'zod';
import type { Lang } from '../../shared/i18n';
import {
  LIE_DECOYS,
  LIE_GAP,
  lieInputSchema,
  type LieHostView,
  type LiePhase,
  type LiePlayerView,
  type LieRevealOption,
  type Standing,
} from '../../shared/protocol';
import { levenshtein, normalizeGuess } from './draw';
import { PhaseTimer, computeStandings, pickUnused, shuffle } from './shared';
import type { Game, GameContext, InputResult } from './types';

// ---- Texts ----

const QUOTE_PAIRS = ['""', '«»', '„“', '“”', "''", '‘’'].map((p) => Array.from(p) as [string, string]);

/**
 * Makes every shown answer look alike, so that typing style does not tell the truth from a lie. May return ''.
 */
export function tidyLie(text: string, lang: Lang): string {
  let s = text.replace(/\s+/g, ' ').trim();
  for (;;) {
    let next = s.replace(/[.!…,;]+$/, '').trim();
    for (const [open, close] of QUOTE_PAIRS) {
      const inner = next.slice(1, -1);
      // `«A» и «B»` starts and ends with quotes without being wrapped in them.
      if (next.length >= 2 && next.startsWith(open) && next.endsWith(close) && !inner.includes(open) && !inner.includes(close)) {
        next = inner.trim();
      }
    }
    if (next === s) break;
    s = next;
  }
  const [first, ...rest] = Array.from(s);
  return first === undefined ? '' : first.toLocaleUpperCase(lang) + rest.join('');
}

/**
 * What makes two tidied answers the same one. Answers without any letter or digit would all have an empty key,
 * so they are compared by their text; `:` never occurs in a normalised key.
 */
export function lieKey(tidied: string): string {
  return normalizeGuess(tidied) || `:${tidied}`;
}

/** The same as a truth, or one typo away from a long one without digits. */
function isTruth(key: string, truths: string[]): boolean {
  return truths.some(
    (truth) =>
      key === truth ||
      (!truth.startsWith(':') && !key.startsWith(':') && Array.from(truth).length >= 5 && !/\p{N}/u.test(truth) && levenshtein(key, truth) === 1),
  );
}

// ---- Content ----

export const lieItemSchema = z.object({
  id: z.string().min(1),
  text: z
    .string()
    .min(1)
    .refine((s) => s.split(LIE_GAP).length === 2, 'exactly one gap is required'),
  answer: z.string().min(1),
  aliases: z.array(z.string().min(1)).optional(),
  decoys: z.array(z.string().min(1)).length(LIE_DECOYS),
});

export type LieItem = z.infer<typeof lieItemSchema>;

export const lieItemsSchema = z.array(lieItemSchema).superRefine((list, ctx) => {
  const ids = new Set<string>();
  const texts = new Set<string>();
  list.forEach((item, i) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', path: [i], message: `${message} (${item.id})` });
    if (ids.has(item.id)) fail('duplicate id');
    ids.add(item.id);
    const text = item.text.trim().toLowerCase();
    if (texts.has(text)) fail('duplicate statement');
    texts.add(text);
    // The case of the first letter does not change the key, so any language will do here.
    const key = (s: string) => lieKey(tidyLie(s, 'ru'));
    const truths = [item.answer, ...(item.aliases ?? [])];
    if ([...truths, ...item.decoys].some((s) => !tidyLie(s, 'ru'))) fail('empty answer');
    const truthKeys = truths.map(key);
    const decoyKeys = item.decoys.map(key);
    if (new Set(decoyKeys).size !== decoyKeys.length || decoyKeys.some((d) => truthKeys.includes(d))) fail('decoys must differ from each other and from the truth');
  });
});

/** Reads and schema-checks a list of statements. Throws on invalid content. */
export function loadLieItems(file: string): LieItem[] {
  return lieItemsSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
}

// ---- Game ----

export interface LieOptions {
  items: LieItem[];
  /** Language of the room, for upper-casing the first letter. */
  lang: Lang;
  rounds: number;
  writeMs: number;
  voteMs: number;
  revealMs: number;
  scoreboardMs: number;
}

export const DEFAULT_LIE_TIMING = { rounds: 5, writeMs: 60_000, voteMs: 30_000, revealMs: 14_000, scoreboardMs: 5_000 };

const TRUTH_POINTS = 200;
const FOOLED_POINTS = 100;
const MIN_OPTIONS = 4;

interface Option {
  text: string;
  kind: LieRevealOption['kind'];
  authorIds: string[];
}

interface Round {
  item: LieItem;
  /** Player id -> own tidied lie, in the order of submission. */
  lies: Map<string, string>;
  /** Shuffled; the index is the public option id. Filled when the vote starts. */
  options: Option[];
  /** Voter id -> option id. */
  votes: Map<string, number>;
  reveal: LieRevealOption[];
}

export function createLieGame(ctx: GameContext, options: LieOptions): Game<LieHostView, LiePlayerView> {
  return new LieGame(ctx, options);
}

class LieGame implements Game {
  private phase: LiePhase | 'idle' = 'idle';
  private rounds: Round[] = [];
  private index = -1;
  private readonly points = new Map<string, number>();
  private gains = new Map<string, number>();
  private readonly timer: PhaseTimer;

  constructor(
    private readonly ctx: GameContext,
    private readonly opts: LieOptions,
  ) {
    this.timer = new PhaseTimer(ctx, () => this.advance());
  }

  start(): void {
    for (const p of this.ctx.players()) this.points.set(p.id, 0);
    this.rounds = pickUnused(this.opts.items, this.opts.rounds, this.ctx, 'lieUsed').map((item) => ({
      item,
      lies: new Map(),
      options: [],
      votes: new Map(),
      reveal: [],
    }));
    this.index = -1;
    this.nextRound();
  }

  // ---- Phase machine ----

  private nextRound(): void {
    this.index++;
    this.gains = new Map();
    this.phase = 'write';
    this.timer.arm(this.opts.writeMs);
  }

  private beginVote(): void {
    this.timer.clear();
    const round = this.round();
    const { item } = round;
    const tidy = (s: string) => tidyLie(s, this.opts.lang);
    const truth: Option = { text: tidy(item.answer), kind: 'truth', authorIds: [] };

    const lies = new Map<string, Option>();
    for (const [author, text] of round.lies) {
      const key = lieKey(text);
      const same = lies.get(key);
      if (same) same.authorIds.push(author);
      else lies.set(key, { text, kind: 'lie', authorIds: [author] });
    }
    const list = [truth, ...lies.values()];
    const taken = new Set([lieKey(truth.text), ...lies.keys()]);
    for (const decoy of shuffle(item.decoys, this.ctx.random)) {
      if (list.length >= MIN_OPTIONS) break;
      const text = tidy(decoy);
      if (taken.has(lieKey(text))) continue;
      taken.add(lieKey(text));
      list.push({ text, kind: 'decoy', authorIds: [] });
    }
    round.options = shuffle(list, this.ctx.random);
    this.phase = 'vote';
    this.timer.arm(this.opts.voteMs);
  }

  private beginReveal(): void {
    this.timer.clear();
    const round = this.round();
    const mult = this.isLast() ? 2 : 1;
    const seats = this.ctx.players().map((p) => p.id);
    const gain = (id: string, points: number) => {
      this.gains.set(id, (this.gains.get(id) ?? 0) + points);
      this.points.set(id, (this.points.get(id) ?? 0) + points);
    };

    const rows = round.options.map((o, id): LieRevealOption => {
      const voterIds = seats.filter((p) => round.votes.get(p) === id);
      let points = 0;
      if (o.kind === 'truth') {
        points = mult * TRUTH_POINTS;
        for (const voter of voterIds) gain(voter, points);
      } else if (o.kind === 'lie') {
        points = mult * FOOLED_POINTS * voterIds.length;
        for (const author of o.authorIds) gain(author, points);
      }
      return { id, text: o.text, kind: o.kind, authorIds: seats.filter((p) => o.authorIds.includes(p)), voterIds, points };
    });
    // Lies and decoys first, fewest votes first; the truth is revealed last.
    round.reveal = rows.sort(
      (a, b) => Number(a.kind === 'truth') - Number(b.kind === 'truth') || a.voterIds.length - b.voterIds.length || a.id - b.id,
    );
    this.phase = 'reveal';
    this.timer.arm(this.opts.revealMs);
  }

  private advance(): void {
    if (this.phase === 'write') this.beginVote();
    else if (this.phase === 'vote') this.beginReveal();
    else if (this.phase === 'reveal') {
      if (this.isLast()) this.finish();
      else {
        this.phase = 'scoreboard';
        this.timer.arm(this.opts.scoreboardMs);
      }
    } else if (this.phase === 'scoreboard') this.nextRound();
    this.ctx.onChange();
  }

  private finish(): void {
    this.phase = 'final';
    this.timer.stop();
  }

  private round(): Round {
    return this.rounds[this.index] as Round;
  }

  private isLast(): boolean {
    return this.index >= this.rounds.length - 1;
  }

  // ---- Input ----

  handleInput(playerId: string, payload: unknown): InputResult {
    const parsed = lieInputSchema.safeParse(payload);
    if (!parsed.success) return { ok: false, error: 'bad_input' };
    if (!this.points.has(playerId)) return { ok: false, error: 'not_allowed' };
    const input = parsed.data;
    if (this.phase !== (input.type === 'lie' ? 'write' : 'vote')) return { ok: false, error: 'wrong_phase' };
    if (this.timer.isPaused) return { ok: false, error: 'paused' };
    if (this.timer.remaining() <= 0) return { ok: false, error: 'time_up' };
    const round = this.round();

    if (input.type === 'lie') {
      if (round.lies.has(playerId)) return { ok: false, error: 'already_answered' };
      const text = tidyLie(input.text, this.opts.lang);
      if (!text) return { ok: false, error: 'bad_input' };
      const truths = [round.item.answer, ...(round.item.aliases ?? [])].map((s) => lieKey(tidyLie(s, this.opts.lang)));
      if (isTruth(lieKey(text), truths)) return { ok: false, error: 'is_truth' };
      round.lies.set(playerId, text);
    } else {
      if (round.votes.has(playerId)) return { ok: false, error: 'already_answered' };
      const option = round.options[input.id];
      if (!option) return { ok: false, error: 'bad_input' };
      if (option.authorIds.includes(playerId)) return { ok: false, error: 'own_answer' };
      round.votes.set(playerId, input.id);
    }
    if (!this.checkEarlyEnd()) this.ctx.onChange();
    return { ok: true };
  }

  /** Ends the write or vote phase once every connected player has acted. Returns true if it did. */
  private checkEarlyEnd(): boolean {
    if (this.timer.isPaused || (this.phase !== 'write' && this.phase !== 'vote')) return false;
    const round = this.round();
    const done: Map<string, unknown> = this.phase === 'write' ? round.lies : round.votes;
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

  private base() {
    const showPrompt = this.phase === 'write' || this.phase === 'vote' || this.phase === 'reveal';
    return {
      game: 'lie' as const,
      phase: this.phase === 'idle' ? ('write' as const) : this.phase,
      index: Math.max(1, this.index + 1),
      total: this.rounds.length,
      remainingMs: this.phase === 'final' || this.phase === 'idle' ? 0 : this.timer.remaining(),
      durationMs: this.timer.duration,
      prompt: showPrompt ? this.round().item.text : null,
      doubled: this.rounds.length > 0 && this.isLast(),
    };
  }

  hostView(): LieHostView {
    const round = this.rounds[this.index];
    const players = this.ctx.players();
    const acted = (map: Map<string, unknown>) => players.filter((p) => map.has(p.id)).map((p) => p.id);
    return {
      ...this.base(),
      submitted: round && this.phase === 'write' ? acted(round.lies) : [],
      voted: round && this.phase === 'vote' ? acted(round.votes) : [],
      options: round && this.phase === 'vote' ? round.options.map((o, id) => ({ id, text: o.text })) : [],
      reveal:
        round && this.phase === 'reveal'
          ? { options: round.reveal.map((o) => ({ ...o, authorIds: [...o.authorIds], voterIds: [...o.voterIds] })) }
          : null,
      standings: this.standings(),
    };
  }

  playerView(playerId: string): LiePlayerView {
    const round = this.rounds[this.index];
    const standings = this.standings();
    const me = standings.find((s) => s.id === playerId);
    const inRound = this.phase === 'write' || this.phase === 'vote' || this.phase === 'reveal';
    const myVote = round && (this.phase === 'vote' || this.phase === 'reveal') ? (round.votes.get(playerId) ?? null) : null;
    return {
      ...this.base(),
      myLie: inRound ? (round?.lies.get(playerId) ?? null) : null,
      options:
        round && this.phase === 'vote'
          ? round.options.map((o, id) => ({ id, text: o.text, mine: o.authorIds.includes(playerId) }))
          : [],
      myVote,
      reveal:
        round && this.phase === 'reveal'
          ? {
              foundTruth: round.reveal.some((o) => o.kind === 'truth' && o.voterIds.includes(playerId)),
              fooled: round.reveal.find((o) => o.authorIds.includes(playerId))?.voterIds.length ?? 0,
              gained: this.gains.get(playerId) ?? 0,
            }
          : null,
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
