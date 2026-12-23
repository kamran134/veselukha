import type { ContentKind, ErrorCode, GameHostView, GamePlayerView } from '../../shared/protocol';
import type { ChainOptions } from './chain';
import type { DrawOptions } from './draw';
import type { FunnyOptions } from './funny';
import type { LieOptions } from './lie';
import type { QuizOptions } from './quiz';
import type { SpyOptions } from './spy';
import type { TopOptions } from './top';
import type { WhoOptions } from './who';

export type Cancel = () => void;
export type Schedule = (fn: () => void, ms: number) => Cancel;

export interface GamePlayer {
  id: string;
  name: string;
  color: string;
  connected: boolean;
  vip?: boolean;
}

export interface GameContext {
  players(): GamePlayer[];
  now(): number;
  random(): number;
  schedule: Schedule;
  /** Call after any state change so the room rebroadcasts views. */
  onChange(): void;
  /** Per-room scratch storage that outlives a single game (e.g. already used questions). */
  memory: Record<string, unknown>;
}

export type InputResult = { ok: true } | { ok: false; error: ErrorCode };

export interface Game<H extends GameHostView = GameHostView, P extends GamePlayerView = GamePlayerView> {
  start(): void;
  handleInput(playerId: string, payload: unknown): InputResult;
  hostView(): H;
  playerView(playerId: string): P;
  pause(): void;
  resume(): void;
  onPlayerConnectionChange(): void;
  isFinished(): boolean;
  scores(): Record<string, number>;
  dispose(): void;
}

export interface GameOptions {
  quiz: QuizOptions;
  funny: FunnyOptions;
  draw: DrawOptions;
  who: WhoOptions;
  lie: LieOptions;
  spy: SpyOptions;
  chain: ChainOptions;
  top: TopOptions;
}

/** Where each game keeps its content list inside its options. */
export const CONTENT_FIELD = {
  quiz: 'questions',
  funny: 'prompts',
  draw: 'words',
  who: 'prompts',
  lie: 'items',
  spy: 'items',
  chain: 'prompts',
  top: 'items',
} as const satisfies { [K in ContentKind]: keyof GameOptions[K] };
