import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  funnyInputSchema,
  type FunnyHostView,
  type FunnyPhase,
  type FunnyPlayerView,
  type FunnyRevealAnswer,
  type Standing,
} from '../../shared/protocol';
import { PhaseTimer, computeStandings, pickUnused, shuffle } from './shared';
import type { Game, GameContext, InputResult } from './types';

// ---- Content ----

export const promptSchema = z.object({ id: z.string().min(1), text: z.string().min(1) });

export const promptsSchema = z.array(promptSchema).superRefine((list, ctx) => {
  const ids = new Set<string>();
  const texts = new Set<string>();
  for (const p of list) {
    if (ids.has(p.id)) ctx.addIssue({ code: 'custom', message: `duplicate prompt id ${p.id}` });
    const text = p.text.trim().toLowerCase();
    if (texts.has(text)) ctx.addIssue({ code: 'custom', message: `duplicate prompt text for ${p.id}` });
    ids.add(p.id);
    texts.add(text);
  }
});

export type Prompt = z.infer<typeof promptSchema>;

const DEFAULT_CONTENT = path.resolve(import.meta.dirname, '../content/funny.ru.json');

/** Reads and schema-checks the prompt bank. Throws on invalid content. */
export function loadPrompts(file: string = DEFAULT_CONTENT): Prompt[] {
  return promptsSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
}

// ---- Game ----

export interface FunnyOptions {
  prompts: Prompt[];
  rounds: number;
  writeMs: number;
  voteMs: number;
  revealMs: number;
  scoreboardMs: number;
}

export const DEFAULT_FUNNY_TIMING = { rounds: 5, writeMs: 60_000, voteMs: 30_000, revealMs: 10_000, scoreboardMs: 5_000 };

const POINTS_PER_VOTE = 100;
const WINNER_BONUS = 100;
const SINGLE_ANSWER_POINTS = 100;

interface Round {
  prompt: string;
  /** Author id -> text, in the order of submission. */
  answers: Map<string, string>;
  /** Author ids in the shuffled order shown to voters; the index is the public answer id. */
  order: string[];
  /** Voter id -> chosen answer ids. */
  votes: Map<string, number[]>;
  results: FunnyRevealAnswer[];
}

export function createFunnyGame(ctx: GameContext, options: FunnyOptions): Game<FunnyHostView, FunnyPlayerView> {
  return new FunnyGame(ctx, options);
}

class FunnyGame implements Game {
  private phase: FunnyPhase | 'idle' = 'idle';
  private rounds: Round[] = [];
  private index = -1;
  private readonly points = new Map<string, number>();
  private gains = new Map<string, number>();
  private readonly timer: PhaseTimer;

  constructor(
    private readonly ctx: GameContext,
    private readonly opts: FunnyOptions,
  ) {
    this.timer = new PhaseTimer(ctx, () => this.advance());
  }

  start(): void {
    for (const p of this.ctx.players()) this.points.set(p.id, 0);
    this.rounds = pickUnused(this.opts.prompts, this.opts.rounds, this.ctx, 'funnyUsed').map((p) => ({
      prompt: p.text,
      answers: new Map(),
      order: [],
      votes: new Map(),
      results: [],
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
    round.order = shuffle([...round.answers.keys()], this.ctx.random);
    if (round.order.length < 2) this.beginReveal();
    else {
      this.phase = 'vote';
      this.timer.arm(this.opts.voteMs);
    }
  }

  private beginReveal(): void {
    this.timer.clear();
    const round = this.round();
    const mult = this.isLast() ? 2 : 1;
    const tally = round.order.map(() => [] as string[]);
    for (const [voter, ids] of round.votes) for (const id of ids) tally[id]?.push(voter);
    const best = round.order.length === 1 ? 1 : Math.max(0, ...tally.map((t) => t.length));

    round.results = round.order
      .map((authorId, id): FunnyRevealAnswer => {
        const voterIds = tally[id] ?? [];
        const top = round.order.length === 1 || (voterIds.length > 0 && voterIds.length === best);
        const points =
          mult *
          (round.order.length === 1
            ? SINGLE_ANSWER_POINTS
            : voterIds.length * POINTS_PER_VOTE + (top ? WINNER_BONUS : 0));
        return { id, text: round.answers.get(authorId) as string, authorId, voterIds, points, top };
      })
      .sort((a, b) => b.voterIds.length - a.voterIds.length || a.id - b.id);

    for (const r of round.results) {
      this.gains.set(r.authorId, r.points);
      this.points.set(r.authorId, (this.points.get(r.authorId) ?? 0) + r.points);
    }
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

  private votesAllowed(): number {
    if (this.phase !== 'vote') return 0;
    return this.round().order.length >= 5 ? 2 : 1;
  }

  private remainingMs(): number {
    if (this.phase === 'final' || this.phase === 'idle') return 0;
    return this.timer.remaining();
  }

  // ---- Input ----

  handleInput(playerId: string, payload: unknown): InputResult {
    const parsed = funnyInputSchema.safeParse(payload);
    if (!parsed.success) return { ok: false, error: 'bad_input' };
    if (!this.points.has(playerId)) return { ok: false, error: 'not_allowed' };
    const input = parsed.data;
    if (this.phase !== (input.type === 'answer' ? 'write' : 'vote')) return { ok: false, error: 'wrong_phase' };
    if (this.timer.isPaused) return { ok: false, error: 'paused' };
    if (this.timer.remaining() <= 0) return { ok: false, error: 'time_up' };
    const round = this.round();

    if (input.type === 'answer') {
      if (round.answers.has(playerId)) return { ok: false, error: 'already_answered' };
      round.answers.set(playerId, input.text);
    } else {
      if (round.votes.has(playerId)) return { ok: false, error: 'already_answered' };
      if (input.ids.length > this.votesAllowed()) return { ok: false, error: 'too_many_votes' };
      if (new Set(input.ids).size !== input.ids.length) return { ok: false, error: 'bad_input' };
      if (input.ids.some((id) => id >= round.order.length)) return { ok: false, error: 'bad_input' };
      if (input.ids.some((id) => round.order[id] === playerId)) return { ok: false, error: 'own_answer' };
      round.votes.set(playerId, input.ids);
    }
    if (!this.checkEarlyEnd()) this.ctx.onChange();
    return { ok: true };
  }

  /** Ends the write or vote phase once everyone who can act has acted. Returns true if it did. */
  private checkEarlyEnd(): boolean {
    if (this.timer.isPaused) return false;
    const round = this.round();
    let done: boolean;
    if (this.phase === 'write') {
      const connected = this.ctx.players().filter((p) => p.connected);
      done = connected.length > 0 && connected.every((p) => round.answers.has(p.id));
    } else if (this.phase === 'vote') {
      // Someone with a single-answer round could have nothing to vote for; they never block the phase.
      const voters = this.ctx.players().filter((p) => p.connected && round.order.some((a) => a !== p.id));
      done = voters.length > 0 && voters.every((p) => round.votes.has(p.id));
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

  private base() {
    const showPrompt = this.phase === 'write' || this.phase === 'vote' || this.phase === 'reveal';
    return {
      game: 'funny' as const,
      phase: this.phase === 'idle' ? ('write' as const) : this.phase,
      index: Math.max(1, this.index + 1),
      total: this.rounds.length,
      remainingMs: this.remainingMs(),
      durationMs: this.timer.duration,
      prompt: showPrompt ? this.round().prompt : null,
      doubled: this.rounds.length > 0 && this.isLast(),
      votesAllowed: this.votesAllowed(),
    };
  }

  hostView(): FunnyHostView {
    const round = this.rounds[this.index];
    const writing = this.phase === 'write';
    const voting = this.phase === 'vote';
    const revealing = this.phase === 'reveal';
    const players = this.ctx.players();
    return {
      ...this.base(),
      submitted: round && writing ? players.filter((p) => round.answers.has(p.id)).map((p) => p.id) : [],
      voted: round && voting ? players.filter((p) => round.votes.has(p.id)).map((p) => p.id) : [],
      answers: round && voting ? round.order.map((author, id) => ({ id, text: round.answers.get(author) as string })) : [],
      reveal: round && revealing ? { nobody: round.order.length === 0, answers: round.results.map((r) => ({ ...r, voterIds: [...r.voterIds] })) } : null,
      standings: this.standings(),
    };
  }

  playerView(playerId: string): FunnyPlayerView {
    const round = this.rounds[this.index];
    const standings = this.standings();
    const me = standings.find((s) => s.id === playerId);
    const myAnswer = round?.answers.get(playerId) ?? null;
    const mine = this.phase === 'reveal' ? round?.results.find((r) => r.authorId === playerId) : undefined;
    return {
      ...this.base(),
      myAnswer: this.phase === 'write' || this.phase === 'vote' || this.phase === 'reveal' ? myAnswer : null,
      answers:
        round && this.phase === 'vote'
          ? round.order.map((author, id) => ({ id, text: round.answers.get(author) as string, mine: author === playerId }))
          : [],
      myVotes: round && this.phase === 'vote' ? (round.votes.get(playerId) ?? null) : null,
      reveal:
        round && this.phase === 'reveal'
          ? {
              nobody: round.order.length === 0,
              gained: this.gains.get(playerId) ?? 0,
              mine: mine ? { text: mine.text, votes: mine.voterIds.length, points: mine.points, top: mine.top } : null,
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
