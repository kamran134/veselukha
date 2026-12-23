import fs from 'node:fs';
import { z } from 'zod';
import {
  TOP_ANSWER_MAX,
  TOP_BIG_QUESTIONS,
  TOP_BIG_TARGET,
  TOP_LINES,
  TOP_QUESTION_MAX,
  TOP_STRIKES,
  answerLength,
  topInputSchema,
  type Standing,
  type TopBigCell,
  type TopFxKind,
  type TopHostView,
  type TopInput,
  type TopMcView,
  type TopPhase,
  type TopPlayerView,
  type TopRound,
  type TopTeamId,
} from '../../shared/protocol';
import { PhaseTimer, computeStandings, pickUnused, shuffle } from './shared';
import type { Game, GameContext, InputResult } from './types';

// ---- Content ----

export const topItemSchema = z.object({
  id: z.string().min(1),
  question: z.string().min(1).refine((s) => answerLength(s) <= TOP_QUESTION_MAX),
  /** From the most popular answer to the least popular one. */
  answers: z
    .array(
      z.object({
        text: z.string().min(1).refine((s) => answerLength(s) <= TOP_ANSWER_MAX),
        points: z.number().int().min(1).max(99),
      }),
    )
    .length(TOP_LINES),
});

export type TopItem = z.infer<typeof topItemSchema>;

export const topItemsSchema = z.array(topItemSchema).superRefine((list, ctx) => {
  const ids = new Set<string>();
  const questions = new Set<string>();
  list.forEach((item, i) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', path: [i], message: `${message} (${item.id})` });
    if (ids.has(item.id)) fail('duplicate id');
    ids.add(item.id);
    const question = item.question.trim().toLowerCase();
    if (questions.has(question)) fail('duplicate question');
    questions.add(question);
    if (new Set(item.answers.map((a) => a.text.trim().toLowerCase())).size !== item.answers.length) fail('duplicate answer');
    if (item.answers.some((a, k) => k > 0 && a.points >= item.answers[k - 1]!.points)) fail('points must fall');
    if (item.answers.reduce((sum, a) => sum + a.points, 0) > 100) fail('more than 100 points');
  });
});

/** Reads and schema-checks the questions. Throws on invalid content. */
export function loadTopItems(file: string): TopItem[] {
  return topItemsSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
}

// ---- Game ----

export interface TopOptions {
  items: TopItem[];
  conferMs: number;
  run1Ms: number;
  run2Ms: number;
}

/** The show gives 20 and 30 s for the big game; the MC needs some more to find the answers on a phone. */
export const DEFAULT_TOP_TIMING = { conferMs: 20_000, run1Ms: 30_000, run2Ms: 40_000 };

const ROUNDS: { round: TopRound; multiplier: number }[] = [
  { round: 'simple', multiplier: 1 },
  { round: 'double', multiplier: 2 },
  { round: 'triple', multiplier: 3 },
  { round: 'reverse', multiplier: 1 },
  { round: 'big', multiplier: 1 },
];
const BOARD_ROUNDS = 4;
export const TOP_QUESTIONS_PER_GAME = BOARD_ROUNDS + TOP_BIG_QUESTIONS;
export const REVERSE_POINTS = [15, 30, 60, 120, 180, 240] as const;
const MIN_TEAM = 2;
const UNDO_MAX = 30;

const TIMED: readonly TopPhase[] = ['confer', 'run1', 'run2'];

interface Pick {
  done: boolean;
  /** Null: not on the list. */
  line: number | null;
}

interface BigState {
  team: TopTeamId;
  byLot: boolean;
  players: [string, string];
  picks: [Pick[], Pick[]];
  current: number;
  /** How many of the two columns have been shown. */
  shown: 0 | 1 | 2;
}

/** Plain data only: `undo` works on copies of it. */
interface State {
  phase: TopPhase;
  /** 0-based round. */
  index: number;
  mcId: string;
  teams: [{ players: string[]; score: number }, { players: string[]; score: number }];
  /** Line -> the team that opened it (a team is recorded in every round). */
  opened: (TopTeamId | null)[];
  bank: number;
  strikes: number;
  active: TopTeamId | null;
  /** Index of the player whose turn it is, by team. */
  turn: [number, number];
  /** How many pairs both missed in this face-off. */
  pairNo: number;
  questionShown: boolean;
  /** The first answer of the face-off; `line` null: a miss. */
  first: { team: TopTeamId; line: number | null } | null;
  award: { team: TopTeamId; points: number } | null;
  reverse: [number | null, number | null];
  big: BigState | null;
}

const other = (team: TopTeamId): TopTeamId => (team === 0 ? 1 : 0);
const OK: InputResult = { ok: true };
const fail = (error: Extract<InputResult, { ok: false }>['error']): InputResult => ({ ok: false, error });

export function createTopGame(ctx: GameContext, options: TopOptions): Game<TopHostView, TopPlayerView> {
  return new TopGame(ctx, options);
}

class TopGame implements Game<TopHostView, TopPlayerView> {
  private items: TopItem[] = [];
  private s: State;
  private history: State[] = [];
  private rev = 0;
  private fx: { n: number; kinds: TopFxKind[] } = { n: 0, kinds: [] };
  private readonly timer: PhaseTimer;

  constructor(
    private readonly ctx: GameContext,
    private readonly opts: TopOptions,
  ) {
    this.timer = new PhaseTimer(ctx, () => {
      this.endTimed();
      this.changed();
    });
    this.s = this.initial();
  }

  private initial(): State {
    const players = this.ctx.players();
    const mc = players.find((p) => p.vip) ?? players[0];
    return {
      phase: 'setup',
      index: 0,
      mcId: mc?.id ?? '',
      teams: [
        { players: [], score: 0 },
        { players: [], score: 0 },
      ],
      opened: Array<TopTeamId | null>(TOP_LINES).fill(null),
      bank: 0,
      strikes: 0,
      active: null,
      turn: [0, 0],
      pairNo: 0,
      questionShown: false,
      first: null,
      award: null,
      reverse: [null, null],
      big: null,
    };
  }

  start(): void {
    this.items = pickUnused(this.opts.items, TOP_QUESTIONS_PER_GAME, this.ctx, 'topUsed');
    this.s = this.initial();
    this.dealTeams();
  }

  // ---- Helpers ----

  private item(): TopItem {
    return this.items[this.s.index]!;
  }

  private bigItem(q: number): TopItem {
    return this.items[BOARD_ROUNDS + q]!;
  }

  private multiplier(): number {
    return ROUNDS[this.s.index]!.multiplier;
  }

  private round(): TopRound {
    return ROUNDS[this.s.index]!.round;
  }

  private pair(): [string, string] {
    const at = (team: TopTeamId) => {
      const { players } = this.s.teams[team];
      return players[(this.s.index + this.s.pairNo) % players.length]!;
    };
    return [at(0), at(1)];
  }

  private teamOf(playerId: string): TopTeamId | null {
    if (this.s.teams[0].players.includes(playerId)) return 0;
    if (this.s.teams[1].players.includes(playerId)) return 1;
    return null;
  }

  private isConnected(playerId: string): boolean {
    return this.ctx.players().some((p) => p.id === playerId && p.connected);
  }

  private emit(...kinds: TopFxKind[]): void {
    this.fx = { n: this.fx.n + 1, kinds };
  }

  private changed(): void {
    this.rev++;
    this.ctx.onChange();
  }

  /** Remembers the state before a change, for `undo`. */
  private remember(): void {
    this.history.push(structuredClone(this.s));
    if (this.history.length > UNDO_MAX) this.history.shift();
  }

  private lot(): TopTeamId {
    return this.ctx.random() < 0.5 ? 0 : 1;
  }

  /** The team with more points; equal scores are decided by lot. */
  private leader(): { team: TopTeamId; byLot: boolean } {
    const [a, b] = this.s.teams;
    if (a.score === b.score) return { team: this.lot(), byLot: true };
    return { team: a.score > b.score ? 0 : 1, byLot: false };
  }

  // ---- Setup ----

  private dealTeams(): void {
    const ids = shuffle(
      this.ctx
        .players()
        .map((p) => p.id)
        .filter((id) => id !== this.s.mcId),
      this.ctx.random,
    );
    const half = Math.ceil(ids.length / 2);
    this.s.teams[0].players = ids.slice(0, half);
    this.s.teams[1].players = ids.slice(half);
  }

  /** The new MC and the old one swap seats, wherever the new one is mentioned. */
  private swapMc(playerId: string): void {
    const old = this.s.mcId;
    for (const team of this.s.teams) team.players = team.players.map((id) => (id === playerId ? old : id));
    if (this.s.big) this.s.big.players = this.s.big.players.map((id) => (id === playerId ? old : id)) as [string, string];
    this.s.mcId = playerId;
    this.history = [];
  }

  // ---- Rounds 1-4 ----

  private beginRound(index: number): void {
    const s = this.s;
    s.index = index;
    s.opened = Array<TopTeamId | null>(TOP_LINES).fill(null);
    s.bank = 0;
    s.strikes = 0;
    s.active = null;
    s.pairNo = 0;
    s.questionShown = false;
    s.first = null;
    s.award = null;
    this.emit('round');
    if (index < BOARD_ROUNDS - 1) s.phase = 'faceoff';
    else if (index < BOARD_ROUNDS) s.phase = 'ready';
    else this.beginBig();
  }

  private takeControl(team: TopTeamId): void {
    const s = this.s;
    const { players } = s.teams[team];
    s.turn[team] = (players.indexOf(this.pair()[team]) + 1) % players.length;
    s.active = team;
    s.phase = 'play';
  }

  private bankTo(team: TopTeamId): void {
    const s = this.s;
    s.teams[team].score += s.bank;
    s.award = { team, points: s.bank };
    s.bank = 0;
    s.active = null;
    s.phase = 'roundEnd';
  }

  private passTurn(team: TopTeamId): void {
    this.s.turn[team] = (this.s.turn[team] + 1) % this.s.teams[team].players.length;
  }

  private buzz(team: TopTeamId): InputResult {
    this.remember();
    this.s.active = team;
    this.emit('buzz');
    this.changed();
    return OK;
  }

  private buzzOpen(): boolean {
    const s = this.s;
    return s.phase === 'faceoff' && s.questionShown && s.active === null;
  }

  /** The MC judged the answer of the active team: a line of the board, or null for a miss. */
  private judge(line: number | null): InputResult {
    const s = this.s;
    const team = s.active;
    if (team === null || !['faceoff', 'play', 'steal', 'reverse'].includes(s.phase)) return fail('wrong_phase');
    if (line !== null && s.opened[line] !== null) return fail('bad_input');
    this.remember();
    if (line !== null) s.opened[line] = team;

    if (s.phase === 'reverse') {
      const points = line === null ? 0 : REVERSE_POINTS[line]!;
      s.reverse[team] = points;
      s.teams[team].score += points;
      if (s.reverse[other(team)] === null) s.active = other(team);
      else {
        s.active = null;
        s.phase = 'roundEnd';
      }
      this.emit(line === null ? 'miss' : 'open');
      this.changed();
      return OK;
    }

    if (line !== null) s.bank += this.item().answers[line]!.points * this.multiplier();
    const kinds: TopFxKind[] = [line === null ? 'miss' : 'open'];

    if (s.phase === 'faceoff') this.judgeFaceoff(team, line);
    else if (s.phase === 'play') {
      this.passTurn(team);
      if (line === null) {
        s.strikes++;
        if (s.strikes >= TOP_STRIKES) {
          s.phase = 'steal';
          s.active = other(team);
        }
      } else if (s.opened.every((o) => o !== null)) {
        this.bankTo(team);
        kinds.push('bank');
      }
    } else {
      this.bankTo(line === null ? other(team) : team);
      kinds.push('bank');
    }
    this.emit(...kinds);
    this.changed();
    return OK;
  }

  private judgeFaceoff(team: TopTeamId, line: number | null): void {
    const s = this.s;
    const first = s.first;
    if (first === null) {
      if (line === 0) return this.takeControl(team);
      s.first = { team, line };
      s.active = other(team);
      return;
    }
    if (line !== null && (first.line === null || line < first.line)) this.takeControl(team);
    else if (first.line !== null) this.takeControl(first.team);
    else {
      s.pairNo++;
      s.first = null;
      s.active = null;
    }
  }

  // ---- Big game ----

  private beginBig(): void {
    const s = this.s;
    const { team, byLot } = this.leader();
    const { players } = s.teams[team];
    const present = [...players.filter((id) => this.isConnected(id)), ...players.filter((id) => !this.isConnected(id))];
    const blank = (): Pick[] => Array.from({ length: TOP_BIG_QUESTIONS }, () => ({ done: false, line: null }));
    s.big = { team, byLot, players: [present[0]!, present[1]!], picks: [blank(), blank()], current: 0, shown: 0 };
    s.active = team;
    s.phase = 'bigPick';
  }

  private bigSum(run: 0 | 1): number {
    return this.s.big!.picks[run].reduce((sum, p, q) => sum + (p.line === null ? 0 : this.bigItem(q).answers[p.line]!.points), 0);
  }

  private bigShownSum(): number {
    const shown = this.s.big?.shown ?? 0;
    return (shown >= 1 ? this.bigSum(0) : 0) + (shown >= 2 ? this.bigSum(1) : 0);
  }

  /** The run being played or checked; null in other phases. */
  private run(): 0 | 1 | null {
    const { phase } = this.s;
    return phase === 'run1' || phase === 'check1' ? 0 : phase === 'run2' || phase === 'check2' ? 1 : null;
  }

  private pick(q: number, line: number | null): InputResult {
    const s = this.s;
    const run = this.run();
    if (run === null || !s.big) return fail('wrong_phase');
    const running = s.phase === 'run1' || s.phase === 'run2';
    if (run === 1 && line !== null && s.big.picks[0][q]!.line === line) {
      if (!running) return fail('bad_input');
      this.emit('repeat');
      this.changed();
      return OK;
    }
    this.remember();
    const picks = s.big.picks[run];
    picks[q] = { done: true, line };
    if (running) {
      this.emit('picked');
      const next = this.nextOpenQuestion(picks, q);
      if (next === null) this.endTimed();
      else s.big.current = next;
    } else s.big.current = q;
    this.changed();
    return OK;
  }

  private nextOpenQuestion(picks: Pick[], from: number): number | null {
    for (let k = 1; k <= picks.length; k++) {
      const q = (from + k) % picks.length;
      if (!picks[q]!.done) return q;
    }
    return null;
  }

  private showRun(run: 0 | 1): void {
    const s = this.s;
    const big = s.big!;
    s.teams[big.team].score += this.bigSum(run);
    big.shown = run === 0 ? 1 : 2;
    s.phase = run === 0 ? 'show1' : 'show2';
    this.emit('reveal');
  }

  // ---- Phase changes by the MC and the timer ----

  private beginTimed(phase: 'confer' | 'run1' | 'run2'): void {
    this.s.phase = phase;
    this.history = [];
    this.emit('question');
    this.timer.arm(phase === 'confer' ? this.opts.conferMs : phase === 'run1' ? this.opts.run1Ms : this.opts.run2Ms);
  }

  /** Leaves a timed phase: time is up, or everything is done. */
  private endTimed(): void {
    const s = this.s;
    this.timer.clear();
    this.history = [];
    if (s.phase === 'confer') {
      const [a, b] = s.teams;
      s.active = a.score === b.score ? this.lot() : a.score < b.score ? 0 : 1;
      s.phase = 'reverse';
    } else if (s.phase === 'run1') s.phase = 'check1';
    else if (s.phase === 'run2') s.phase = 'check2';
    if (s.big) s.big.current = 0;
  }

  private next(): InputResult {
    const s = this.s;
    switch (s.phase) {
      case 'setup':
        if (s.teams.some((t) => t.players.length < MIN_TEAM)) return fail('not_enough_players');
        this.remember();
        this.beginRound(0);
        break;
      case 'faceoff':
        if (s.questionShown) return fail('wrong_phase');
        this.remember();
        s.questionShown = true;
        this.emit('question');
        break;
      case 'ready':
        s.questionShown = true;
        this.beginTimed('confer');
        break;
      case 'confer':
      case 'run1':
      case 'run2':
        this.endTimed();
        break;
      case 'roundEnd':
        this.remember();
        this.beginRound(s.index + 1);
        break;
      case 'bigPick':
        s.big!.current = 0;
        this.beginTimed('run1');
        break;
      case 'check1':
        this.remember();
        this.showRun(0);
        break;
      case 'show1':
        if (this.bigShownSum() >= TOP_BIG_TARGET) this.finish();
        else {
          s.big!.current = 0;
          this.beginTimed('run2');
        }
        break;
      case 'check2':
        this.remember();
        this.showRun(1);
        break;
      case 'show2':
        this.finish();
        break;
      default:
        return fail('wrong_phase');
    }
    this.changed();
    return OK;
  }

  private finish(): void {
    this.s.phase = 'final';
    this.s.active = null;
    this.history = [];
    this.timer.stop();
    this.emit('final');
  }

  // ---- Input ----

  handleInput(playerId: string, payload: unknown): InputResult {
    const parsed = topInputSchema.safeParse(payload);
    if (!parsed.success) return fail('bad_input');
    const input = parsed.data;
    if (this.s.phase === 'final') return fail('wrong_phase');
    if (this.timer.isPaused) return fail('paused');
    if (input.type === 'takeMc') {
      if (!this.canTakeMc(playerId)) return fail('not_allowed');
      this.swapMc(playerId);
      this.changed();
      return OK;
    }
    if (input.type === 'buzz') {
      const team = this.teamOf(playerId);
      if (team === null) return fail('not_allowed');
      if (!this.buzzOpen()) return fail('wrong_phase');
      if (this.pair()[team] !== playerId) return fail('not_allowed');
      return this.buzz(team);
    }
    if (playerId !== this.s.mcId) return fail('not_allowed');
    if ('rev' in input && input.rev !== this.rev) return fail('wrong_phase');
    return this.mcInput(input);
  }

  private mcInput(input: Exclude<TopInput, { type: 'buzz' | 'takeMc' }>): InputResult {
    const s = this.s;
    switch (input.type) {
      case 'move': {
        const from = this.teamOf(input.playerId);
        if (s.phase !== 'setup') return fail('wrong_phase');
        if (from === null) return fail('bad_input');
        this.remember();
        s.teams[from].players = s.teams[from].players.filter((id) => id !== input.playerId);
        s.teams[other(from)].players.push(input.playerId);
        break;
      }
      case 'shuffle':
        if (s.phase !== 'setup') return fail('wrong_phase');
        this.remember();
        this.dealTeams();
        break;
      case 'giveMc':
        if (s.phase !== 'setup') return fail('wrong_phase');
        if (this.teamOf(input.playerId) === null) return fail('bad_input');
        this.swapMc(input.playerId);
        break;
      case 'next':
        return this.next();
      case 'buzzFor': {
        if (!this.buzzOpen()) return fail('wrong_phase');
        const team = this.teamOf(input.playerId);
        if (team === null || this.pair()[team] !== input.playerId) return fail('bad_input');
        return this.buzz(team);
      }
      case 'open':
        return this.judge(input.line);
      case 'miss':
        return this.judge(null);
      case 'undo': {
        const previous = this.history.pop();
        if (!previous) return fail('wrong_phase');
        this.s = previous;
        break;
      }
      case 'finish':
        this.finish();
        break;
      case 'finalists': {
        if (s.phase !== 'bigPick' || !s.big) return fail('wrong_phase');
        const { players } = s.teams[s.big.team];
        if (input.first === input.second || !players.includes(input.first) || !players.includes(input.second)) return fail('bad_input');
        this.remember();
        s.big.players = [input.first, input.second];
        break;
      }
      case 'pick':
        return this.pick(input.question, input.line);
      case 'goto':
        if (this.run() === null || !s.big) return fail('wrong_phase');
        s.big.current = input.question;
        break;
    }
    this.changed();
    return OK;
  }

  private canTakeMc(playerId: string): boolean {
    const s = this.s;
    if (s.phase === 'final' || this.isConnected(s.mcId) || this.teamOf(playerId) === null || !this.isConnected(playerId)) return false;
    if (this.run() === null && s.phase !== 'show1') return true;
    // The MC's phone shows the questions of the big game, so its players come last.
    const finalists = s.big!.players;
    return !finalists.includes(playerId) || !this.ctx.players().some((p) => p.connected && this.teamOf(p.id) !== null && !finalists.includes(p.id));
  }

  onPlayerConnectionChange(): void {
    // Nothing waits for players here; the room rebroadcasts the views with the new `mcAway`.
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
    const members = this.ctx.players().filter((p) => this.teamOf(p.id) !== null);
    return computeStandings(members, new Map(Object.entries(this.scores())));
  }

  private base() {
    const s = this.s;
    const timed = TIMED.includes(s.phase);
    const run = this.run();
    const sum = this.bigShownSum();
    const [a, b] = s.teams;
    const answererId =
      s.active === null
        ? null
        : s.phase === 'faceoff'
          ? this.pair()[s.active]
          : s.phase === 'play'
            ? s.teams[s.active].players[s.turn[s.active]]!
            : run !== null
              ? s.big!.players[run]
              : null;
    return {
      game: 'top' as const,
      phase: s.phase,
      index: s.index + 1,
      total: ROUNDS.length,
      round: this.round(),
      multiplier: this.multiplier(),
      remainingMs: timed ? this.timer.remaining() : 0,
      durationMs: timed ? this.timer.duration : 0,
      mcId: s.mcId,
      mcAway: !this.isConnected(s.mcId),
      teams: s.teams.map((t) => ({ players: [...t.players], score: t.score })) as State['teams'],
      active: s.active,
      answererId,
      pair: s.phase === 'faceoff' ? this.pair() : null,
      buzzOpen: this.buzzOpen(),
      bank: s.bank,
      strikes: s.strikes,
      award: s.award ? { ...s.award } : null,
      big: s.big
        ? {
            team: s.big.team,
            byLot: s.big.byLot,
            players: [...s.big.players] as [string, string],
            won: sum >= TOP_BIG_TARGET ? true : s.big.shown === 2 ? false : null,
            sum,
            target: TOP_BIG_TARGET,
          }
        : null,
      winner: s.phase !== 'final' || a.score === b.score ? null : ((a.score > b.score ? 0 : 1) as TopTeamId),
      standings: this.standings(),
    };
  }

  private linePoints(line: number): number {
    return this.round() === 'reverse' ? REVERSE_POINTS[line]! : this.item().answers[line]!.points;
  }

  private bigRows(): TopHostView['bigRows'] {
    const { phase, big } = this.s;
    if (!big || big.shown === 0 || !['show1', 'show2', 'final'].includes(phase)) return null;
    const cell = (run: 0 | 1, q: number): TopBigCell => {
      const { line } = big.picks[run][q]!;
      const answer = line === null ? null : this.bigItem(q).answers[line]!;
      return { text: answer?.text ?? null, points: answer?.points ?? 0 };
    };
    return big.picks[0].map((_, q) => ({ question: this.bigItem(q).question, first: cell(0, q), second: big.shown === 2 ? cell(1, q) : null }));
  }

  hostView(): TopHostView {
    const s = this.s;
    const board = s.index < BOARD_ROUNDS && s.phase !== 'setup' && s.phase !== 'final';
    const over = s.phase === 'roundEnd';
    const reverse = this.round() === 'reverse';
    const run = this.run();
    return {
      ...this.base(),
      question: board && s.questionShown ? this.item().question : null,
      lines: board
        ? s.opened.map((team, line) => {
            const visible = team !== null || over;
            return {
              text: visible ? this.item().answers[line]!.text : null,
              points: visible || reverse ? this.linePoints(line) : null,
              late: over && team === null,
              team: reverse ? team : null,
            };
          })
        : [],
      reverse: [...s.reverse],
      answered: run === null ? 0 : s.big!.picks[run].filter((p) => p.done).length,
      bigRows: this.bigRows(),
      fx: { n: this.fx.n, kinds: [...this.fx.kinds] },
    };
  }

  private mcView(): TopMcView {
    const s = this.s;
    const board = s.index < BOARD_ROUNDS && s.phase !== 'setup' && s.phase !== 'final';
    const run = this.run();
    return {
      rev: this.rev,
      canUndo: this.history.length > 0,
      question: board ? this.item().question : null,
      answers: board ? this.item().answers.map((a, line) => ({ text: a.text, points: this.linePoints(line), open: s.opened[line] !== null })) : [],
      big:
        run === null
          ? null
          : {
              current: s.big!.current,
              questions: s.big!.picks[run].map((p, q) => ({
                question: this.bigItem(q).question,
                answers: this.bigItem(q).answers.map((a) => ({ text: a.text, points: a.points })),
                done: p.done,
                line: p.line,
                taken: run === 1 ? s.big!.picks[0][q]!.line : null,
              })),
            },
    };
  }

  playerView(playerId: string): TopPlayerView {
    const team = this.teamOf(playerId);
    return {
      ...this.base(),
      myTeam: team,
      canBuzz: this.buzzOpen() && team !== null && this.pair()[team] === playerId,
      canTakeMc: this.canTakeMc(playerId),
      mc: playerId === this.s.mcId ? this.mcView() : null,
    };
  }

  isFinished(): boolean {
    return this.s.phase === 'final';
  }

  /** The MC is not listed: they did not play. */
  scores(): Record<string, number> {
    return Object.fromEntries(this.s.teams.flatMap((t) => t.players.map((id) => [id, t.score] as const)));
  }

  dispose(): void {
    this.timer.clear();
    this.history = [];
    this.s.phase = 'final';
  }
}
