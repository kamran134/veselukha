import type { Standing } from '../../shared/protocol';
import type { Cancel, GameContext, GamePlayer } from './types';

export function shuffle<T>(list: T[], random: () => number): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}

/**
 * Picks `count` items not used earlier in this room, remembering them under `key` in the room memory.
 * When the pool runs out a new cycle starts, topped up from items not already picked now.
 */
export function pickUnused<T extends { id: string }>(
  pool: T[],
  count: number,
  ctx: Pick<GameContext, 'memory' | 'random'>,
  key: string,
): T[] {
  const want = Math.min(count, pool.length);
  const used = (ctx.memory[key] as Set<string> | undefined) ?? new Set<string>();
  ctx.memory[key] = used;

  let picked = shuffle(
    pool.filter((q) => !used.has(q.id)),
    ctx.random,
  ).slice(0, want);
  if (picked.length < want) {
    used.clear();
    const chosen = new Set(picked.map((q) => q.id));
    const rest = shuffle(
      pool.filter((q) => !chosen.has(q.id)),
      ctx.random,
    );
    picked = [...picked, ...rest.slice(0, want - picked.length)];
  }
  for (const q of picked) used.add(q.id);
  return picked;
}

/** Players ranked by score; equal scores share a place. */
export function computeStandings(players: GamePlayer[], points: Map<string, number>): Standing[] {
  const rows = players.map((p) => ({
    id: p.id,
    name: p.name,
    color: p.color,
    connected: p.connected,
    score: points.get(p.id) ?? 0,
  }));
  rows.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'ru'));
  return rows.map((r) => ({ ...r, place: 1 + rows.filter((o) => o.score > r.score).length }));
}

/** One pausable timer for the current phase of a game. */
export class PhaseTimer {
  private durationMs = 0;
  private deadline = 0;
  private pausedRemaining: number | null = null;
  private paused = false;
  private cancel: Cancel | null = null;

  constructor(
    private readonly ctx: Pick<GameContext, 'now' | 'schedule'>,
    private readonly onFire: () => void,
  ) {}

  get duration(): number {
    return this.durationMs;
  }

  /** Starts a phase of `ms`. While paused the timer stays frozen at the full duration. */
  arm(ms: number): void {
    this.durationMs = ms;
    if (this.paused) {
      this.pausedRemaining = ms;
      return;
    }
    this.deadline = this.ctx.now() + ms;
    this.cancel = this.ctx.schedule(() => {
      this.cancel = null;
      this.onFire();
    }, ms);
  }

  clear(): void {
    this.cancel?.();
    this.cancel = null;
  }

  /** Stops the timer and forgets the phase (used when the game ends). */
  stop(): void {
    this.clear();
    this.durationMs = 0;
    this.deadline = 0;
    this.pausedRemaining = null;
  }

  remaining(): number {
    if (this.paused) return this.pausedRemaining ?? 0;
    return Math.max(0, this.deadline - this.ctx.now());
  }

  get isPaused(): boolean {
    return this.paused;
  }

  pause(): void {
    if (this.paused) return;
    this.paused = true;
    if (this.cancel) {
      this.pausedRemaining = Math.max(0, this.deadline - this.ctx.now());
      this.clear();
    }
  }

  /** Returns true if the timer was paused. */
  resume(): boolean {
    if (!this.paused) return false;
    this.paused = false;
    if (this.pausedRemaining !== null) {
      const remaining = this.pausedRemaining;
      this.pausedRemaining = null;
      this.deadline = this.ctx.now() + remaining;
      this.cancel = this.ctx.schedule(() => {
        this.cancel = null;
        this.onFire();
      }, remaining);
    }
    return true;
  }
}
