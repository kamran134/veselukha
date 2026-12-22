import {
  whoInputSchema,
  type Standing,
  type WhoHostView,
  type WhoOutcome,
  type WhoPhase,
  type WhoPlayerView,
  type WhoTitle,
} from '../../shared/protocol';
import type { Prompt } from './funny';
import { PhaseTimer, computeStandings, pickUnused } from './shared';
import type { Game, GameContext, InputResult } from './types';

export interface WhoOptions {
  prompts: Prompt[];
  rounds: number;
  /** A scoreboard is shown after this round (unless it is the last one). */
  scoreboardAfter: number;
  voteMs: number;
  revealMs: number;
  scoreboardMs: number;
}

export const DEFAULT_WHO_TIMING = { rounds: 10, scoreboardAfter: 5, voteMs: 20_000, revealMs: 7_000, scoreboardMs: 5_000 };

const POINTS = 100;
const UNANIMOUS_POINTS = 200;
/** A player is chosen only with at least this many votes. */
const MIN_CHOSEN_VOTES = 2;
const MIN_UNANIMOUS_VOTES = 3;

interface Result {
  outcome: WhoOutcome;
  chosen: string[];
  results: { playerId: string; voterIds: string[] }[];
  points: number;
}

interface Round {
  prompt: string;
  /** Voter id -> chosen player id. */
  votes: Map<string, string>;
  result: Result | null;
}

export function createWhoGame(ctx: GameContext, options: WhoOptions): Game<WhoHostView, WhoPlayerView> {
  return new WhoGame(ctx, options);
}

class WhoGame implements Game {
  private phase: WhoPhase | 'idle' = 'idle';
  private rounds: Round[] = [];
  private index = -1;
  private readonly points = new Map<string, number>();
  /** Player id -> the most votes they got in one round, with that prompt. */
  private readonly best = new Map<string, WhoTitle>();
  private readonly everChosen = new Set<string>();
  private readonly timer: PhaseTimer;

  constructor(
    private readonly ctx: GameContext,
    private readonly opts: WhoOptions,
  ) {
    this.timer = new PhaseTimer(ctx, () => this.advance());
  }

  start(): void {
    for (const p of this.ctx.players()) this.points.set(p.id, 0);
    this.rounds = pickUnused(this.opts.prompts, this.opts.rounds, this.ctx, 'whoUsed').map((p) => ({
      prompt: p.text,
      votes: new Map(),
      result: null,
    }));
    this.index = -1;
    this.nextRound();
  }

  // ---- Phase machine ----

  private nextRound(): void {
    this.index++;
    this.phase = 'vote';
    this.timer.arm(this.opts.voteMs);
  }

  private beginReveal(): void {
    this.timer.clear();
    const round = this.round();
    const results = this.ctx
      .players()
      .map((p) => ({ playerId: p.id, voterIds: [...round.votes].filter(([, target]) => target === p.id).map(([voter]) => voter) }))
      .filter((r) => r.voterIds.length > 0)
      .sort((a, b) => b.voterIds.length - a.voterIds.length);

    const max = results[0]?.voterIds.length ?? 0;
    const chosen = max >= MIN_CHOSEN_VOTES ? results.filter((r) => r.voterIds.length === max) : [];
    const unanimous = max === round.votes.size && max >= MIN_UNANIMOUS_VOTES;
    const points = chosen.length === 0 ? 0 : unanimous ? UNANIMOUS_POINTS : POINTS;

    for (const c of chosen) {
      this.everChosen.add(c.playerId);
      for (const voter of c.voterIds) this.points.set(voter, (this.points.get(voter) ?? 0) + points);
    }
    for (const r of results) {
      const votes = r.voterIds.length;
      if (votes > (this.best.get(r.playerId)?.votes ?? 0)) this.best.set(r.playerId, { playerId: r.playerId, prompt: round.prompt, votes });
    }
    round.result = {
      outcome: chosen.length > 0 ? 'chosen' : round.votes.size > 0 ? 'split' : 'nobody',
      chosen: chosen.map((c) => c.playerId),
      results,
      points,
    };
    this.phase = 'reveal';
    this.timer.arm(this.opts.revealMs);
  }

  private advance(): void {
    if (this.phase === 'vote') this.beginReveal();
    else if (this.phase === 'reveal') {
      if (this.index >= this.rounds.length - 1) this.finish();
      else if (this.index + 1 === this.opts.scoreboardAfter) {
        this.phase = 'scoreboard';
        this.timer.arm(this.opts.scoreboardMs);
      } else this.nextRound();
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

  // ---- Input ----

  handleInput(playerId: string, payload: unknown): InputResult {
    const parsed = whoInputSchema.safeParse(payload);
    if (!parsed.success) return { ok: false, error: 'bad_input' };
    if (!this.points.has(playerId)) return { ok: false, error: 'not_allowed' };
    if (this.phase !== 'vote') return { ok: false, error: 'wrong_phase' };
    if (this.timer.isPaused) return { ok: false, error: 'paused' };
    if (this.timer.remaining() <= 0) return { ok: false, error: 'time_up' };
    const round = this.round();
    if (round.votes.has(playerId)) return { ok: false, error: 'already_answered' };
    if (!this.points.has(parsed.data.playerId)) return { ok: false, error: 'bad_input' };
    round.votes.set(playerId, parsed.data.playerId);
    if (!this.checkEarlyEnd()) this.ctx.onChange();
    return { ok: true };
  }

  /** Ends the vote once every connected player has voted. Returns true if it did. */
  private checkEarlyEnd(): boolean {
    if (this.phase !== 'vote' || this.timer.isPaused) return false;
    const round = this.round();
    const connected = this.ctx.players().filter((p) => p.connected);
    if (connected.length === 0 || !connected.every((p) => round.votes.has(p.id))) return false;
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
    const showPrompt = this.phase === 'vote' || this.phase === 'reveal';
    return {
      game: 'who' as const,
      phase: this.phase === 'idle' ? ('vote' as const) : this.phase,
      index: Math.max(1, this.index + 1),
      total: this.rounds.length,
      remainingMs: this.phase === 'final' || this.phase === 'idle' ? 0 : this.timer.remaining(),
      durationMs: this.timer.duration,
      prompt: showPrompt ? this.round().prompt : null,
    };
  }

  private titles(): WhoTitle[] {
    return this.ctx
      .players()
      .filter((p) => this.everChosen.has(p.id))
      .map((p) => ({ ...this.best.get(p.id)! }));
  }

  hostView(): WhoHostView {
    const round = this.rounds[this.index];
    const result = this.phase === 'reveal' ? round?.result : null;
    return {
      ...this.base(),
      voted: round && this.phase === 'vote' ? this.ctx.players().filter((p) => round.votes.has(p.id)).map((p) => p.id) : [],
      reveal: result
        ? { ...result, chosen: [...result.chosen], results: result.results.map((r) => ({ playerId: r.playerId, voterIds: [...r.voterIds] })) }
        : null,
      standings: this.standings(),
      titles: this.phase === 'final' ? this.titles() : [],
    };
  }

  playerView(playerId: string): WhoPlayerView {
    const round = this.rounds[this.index];
    const standings = this.standings();
    const me = standings.find((s) => s.id === playerId);
    const myVote = round && (this.phase === 'vote' || this.phase === 'reveal') ? (round.votes.get(playerId) ?? null) : null;
    const result = this.phase === 'reveal' ? round?.result : null;
    return {
      ...this.base(),
      myVote,
      reveal: result
        ? {
            outcome: result.outcome,
            chosen: [...result.chosen],
            votes: result.results.find((r) => r.playerId === playerId)?.voterIds.length ?? 0,
            gained: myVote !== null && result.chosen.includes(myVote) ? result.points : 0,
          }
        : null,
      title: this.phase === 'final' ? (this.titles().find((x) => x.playerId === playerId) ?? null) : null,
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
