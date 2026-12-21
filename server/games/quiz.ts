import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  quizAnswerSchema,
  type QuizHostView,
  type QuizPhase,
  type QuizPlayerView,
  type QuizQuestionView,
  type Standing,
} from '../../shared/protocol';
import { PhaseTimer, computeStandings, pickUnused, shuffle } from './shared';
import type { Game, GameContext, InputResult } from './types';

// ---- Content ----

export const questionSchema = z
  .object({
    id: z.string().min(1),
    category: z.string().min(1),
    question: z.string().min(1),
    options: z.tuple([z.string().min(1), z.string().min(1), z.string().min(1), z.string().min(1)]),
    correctIndex: z.number().int().min(0).max(3),
    fact: z.string().min(1).optional(),
  })
  .refine((q) => new Set(q.options.map((o) => o.trim().toLowerCase())).size === 4, {
    message: 'options must be distinct',
  });

export const questionsSchema = z.array(questionSchema).superRefine((list, ctx) => {
  const seen = new Set<string>();
  for (const q of list) {
    if (seen.has(q.id)) ctx.addIssue({ code: 'custom', message: `duplicate question id ${q.id}` });
    seen.add(q.id);
  }
});

export type Question = z.infer<typeof questionSchema>;

const DEFAULT_CONTENT = path.resolve(import.meta.dirname, '../content/quiz.ru.json');

/** Reads and schema-checks the question bank. Throws on invalid content. */
export function loadQuestions(file: string = DEFAULT_CONTENT): Question[] {
  return questionsSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
}

// ---- Game ----

export interface QuizOptions {
  questions: Question[];
  questionsPerGame: number;
  questionMs: number;
  revealMs: number;
  scoreboardMs: number;
}

export const DEFAULT_QUIZ_TIMING = { questionsPerGame: 10, questionMs: 20_000, revealMs: 6_000, scoreboardMs: 5_000 };

interface Round {
  category: string;
  text: string;
  options: string[];
  correctIndex: number;
  fact?: string;
  answers: Map<string, { pick: number; remainingMs: number }>;
}

export function createQuizGame(ctx: GameContext, options: QuizOptions): Game<QuizHostView, QuizPlayerView> {
  return new QuizGame(ctx, options);
}

class QuizGame implements Game {
  private phase: QuizPhase | 'idle' = 'idle';
  private rounds: Round[] = [];
  private index = -1;
  private readonly points = new Map<string, number>();
  private gains = new Map<string, number>();
  private readonly timer: PhaseTimer;

  constructor(
    private readonly ctx: GameContext,
    private readonly opts: QuizOptions,
  ) {
    this.timer = new PhaseTimer(ctx, () => this.advance());
  }

  start(): void {
    for (const p of this.ctx.players()) this.points.set(p.id, 0);
    this.rounds = this.pickRounds();
    this.index = -1;
    this.nextQuestion();
  }

  private pickRounds(): Round[] {
    const picked = pickUnused(this.opts.questions, this.opts.questionsPerGame, this.ctx, 'quizUsed');

    return picked.map((q) => {
      const correct = q.options[q.correctIndex] as string;
      const options = shuffle([...q.options], this.ctx.random);
      return {
        category: q.category,
        text: q.question,
        options,
        correctIndex: options.indexOf(correct),
        fact: q.fact,
        answers: new Map(),
      };
    });
  }

  // ---- Phase machine ----

  private nextQuestion(): void {
    this.index++;
    this.gains = new Map();
    this.phase = 'question';
    this.timer.arm(this.opts.questionMs);
  }

  private beginReveal(): void {
    this.timer.clear();
    const round = this.round();
    for (const [id, a] of round.answers) {
      const gained =
        a.pick === round.correctIndex ? 500 + Math.round((500 * a.remainingMs) / this.opts.questionMs) : 0;
      this.gains.set(id, gained);
      this.points.set(id, (this.points.get(id) ?? 0) + gained);
    }
    this.phase = 'reveal';
    this.timer.arm(this.opts.revealMs);
  }

  private advance(): void {
    if (this.phase === 'question') this.beginReveal();
    else if (this.phase === 'reveal') {
      if (this.index >= this.rounds.length - 1) this.finish();
      else {
        this.phase = 'scoreboard';
        this.timer.arm(this.opts.scoreboardMs);
      }
    } else if (this.phase === 'scoreboard') this.nextQuestion();
    this.ctx.onChange();
  }

  private finish(): void {
    this.phase = 'final';
    this.timer.stop();
  }

  private round(): Round {
    return this.rounds[this.index] as Round;
  }

  private remainingMs(): number {
    if (this.phase === 'final' || this.phase === 'idle') return 0;
    return this.timer.remaining();
  }

  // ---- Input ----

  handleInput(playerId: string, payload: unknown): InputResult {
    const parsed = quizAnswerSchema.safeParse(payload);
    if (!parsed.success) return { ok: false, error: 'bad_input' };
    if (!this.points.has(playerId)) return { ok: false, error: 'not_allowed' };
    if (this.phase !== 'question') return { ok: false, error: 'wrong_phase' };
    if (this.timer.isPaused) return { ok: false, error: 'paused' };
    const remaining = this.timer.remaining();
    if (remaining <= 0) return { ok: false, error: 'time_up' };
    const round = this.round();
    if (round.answers.has(playerId)) return { ok: false, error: 'already_answered' };

    round.answers.set(playerId, {
      pick: parsed.data.answer,
      remainingMs: Math.min(remaining, this.opts.questionMs),
    });
    if (!this.checkEarlyEnd()) this.ctx.onChange();
    return { ok: true };
  }

  /** Ends the question if every connected player has answered. Returns true if it did. */
  private checkEarlyEnd(): boolean {
    if (this.phase !== 'question' || this.timer.isPaused) return false;
    const connected = this.ctx.players().filter((p) => p.connected);
    if (connected.length === 0) return false;
    const answers = this.round().answers;
    if (!connected.every((p) => answers.has(p.id))) return false;
    this.beginReveal();
    this.ctx.onChange();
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

  private questionView(): QuizQuestionView | null {
    if (this.phase !== 'question' && this.phase !== 'reveal') return null;
    const r = this.round();
    return { category: r.category, text: r.text, options: [...r.options] };
  }

  private base() {
    return {
      game: 'quiz' as const,
      phase: this.phase === 'idle' ? ('question' as const) : this.phase,
      index: Math.max(1, this.index + 1),
      total: this.rounds.length,
      remainingMs: this.remainingMs(),
      durationMs: this.timer.duration,
      question: this.questionView(),
    };
  }

  hostView(): QuizHostView {
    const showAnswers = this.phase === 'question' || this.phase === 'reveal';
    const round = showAnswers ? this.round() : null;
    let reveal: QuizHostView['reveal'] = null;
    if (round && this.phase === 'reveal') {
      const picks: string[][] = round.options.map(() => []);
      for (const [id, a] of round.answers) picks[a.pick]?.push(id);
      reveal = {
        correctIndex: round.correctIndex,
        picks,
        gains: Object.fromEntries(this.gains),
        ...(round.fact ? { fact: round.fact } : {}),
      };
    }
    return {
      ...this.base(),
      answered: round ? [...round.answers.keys()] : [],
      reveal,
      standings: this.standings(),
    };
  }

  playerView(playerId: string): QuizPlayerView {
    const showAnswers = this.phase === 'question' || this.phase === 'reveal';
    const round = showAnswers ? this.round() : null;
    const mine = round?.answers.get(playerId);
    const standings = this.standings();
    const me = standings.find((s) => s.id === playerId);
    let reveal: QuizPlayerView['reveal'] = null;
    if (round && this.phase === 'reveal') {
      reveal = {
        correctIndex: round.correctIndex,
        gained: this.gains.get(playerId) ?? 0,
        ...(round.fact ? { fact: round.fact } : {}),
      };
    }
    return {
      ...this.base(),
      answered: mine !== undefined,
      myPick: mine?.pick ?? null,
      reveal,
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
