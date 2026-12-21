import crypto from 'node:crypto';
import {
  MAX_PLAYERS,
  type ErrorCode,
  type GameListing,
  type HostState,
  type PlayerState,
  type PublicPlayer,
  type RoomState,
} from '../shared/protocol';
import { findGame, listGames } from './games/registry';
import type { Cancel, Game, GameOptions, InputResult, Schedule } from './games/types';

export const PLAYER_COLORS = [
  '#FF6B57',
  '#1FB5A6',
  '#F5B82E',
  '#7B5CE0',
  '#2F80ED',
  '#E84393',
  '#43A047',
  '#FB8C00',
  '#8D6E63',
  '#00ACC1',
];

export interface RoomTiming {
  /** A dropped player still counts as present in a game for this long (page reload, screen lock, Wi-Fi blip). */
  absenceGraceMs: number;
  vipGraceMs: number;
  lobbyGraceMs: number;
  emptyRoomMs: number;
}

export const DEFAULT_ROOM_TIMING: RoomTiming = {
  absenceGraceMs: 5_000,
  vipGraceMs: 15_000,
  lobbyGraceMs: 60_000,
  emptyRoomMs: 10 * 60_000,
};

export interface RoomDeps {
  emit(socketId: string, state: RoomState): void;
  /** Forcibly closes a socket that was replaced by a newer one using the same token. */
  disconnectSocket(socketId: string): void;
  now(): number;
  random(): number;
  schedule: Schedule;
  timing: RoomTiming;
  gameOptions: GameOptions;
  baseUrl(): string;
  onExpire(code: string): void;
}

export type Requester = { role: 'host' } | { role: 'player'; playerId: string };

export interface PlayerRec {
  id: string;
  name: string;
  color: string;
  token: string;
  socketId: string | null;
  removeTimer: Cancel | null;
  /** Set while a dropped player is still treated as present. */
  absenceTimer: Cancel | null;
}

type Result<T extends object = object> = ({ ok: true } & T) | { ok: false; error: ErrorCode };

export class Room {
  private readonly players: PlayerRec[] = [];
  private hostSocket: string | null = null;
  private vipId: string | null = null;
  private vipLostAt: number | null = null;
  private vipTimer: Cancel | null = null;
  private emptyTimer: Cancel | null = null;
  private game: Game | null = null;
  private readonly memory: Record<string, unknown> = {};
  private disposed = false;

  constructor(
    readonly code: string,
    readonly hostToken: string,
    private readonly deps: RoomDeps,
  ) {}

  // ---- Lookup ----

  findByToken(token: string): PlayerRec | undefined {
    return this.players.find((p) => p.token === token);
  }

  private connectedCount(): number {
    return this.players.filter((p) => p.socketId !== null).length;
  }

  private isPaused(): boolean {
    return this.hostSocket === null;
  }

  // ---- Joining and connections ----

  join(name: string): Result<{ player: PlayerRec }> {
    if (this.game) return { ok: false, error: 'game_started' };
    if (this.players.length >= MAX_PLAYERS) return { ok: false, error: 'room_full' };
    const lower = name.toLowerCase();
    if (this.players.some((p) => p.name.toLowerCase() === lower)) return { ok: false, error: 'name_taken' };
    const taken = new Set(this.players.map((p) => p.color));
    const player: PlayerRec = {
      id: crypto.randomUUID(),
      name,
      color: PLAYER_COLORS.find((c) => !taken.has(c)) ?? PLAYER_COLORS[0]!,
      token: crypto.randomBytes(24).toString('base64url'),
      socketId: null,
      removeTimer: null,
      absenceTimer: null,
    };
    this.players.push(player);
    if (!this.vipId) this.vipId = player.id;
    return { ok: true, player };
  }

  attachPlayer(player: PlayerRec, socketId: string): void {
    // Reassign before closing the old socket: its synchronous disconnect must not count as a player loss.
    const previous = player.socketId;
    player.socketId = socketId;
    if (previous && previous !== socketId) this.deps.disconnectSocket(previous);
    player.removeTimer?.();
    player.removeTimer = null;
    player.absenceTimer?.();
    player.absenceTimer = null;
    if (player.id === this.vipId) this.clearVipLoss();
    this.maybePassVip();
    this.game?.onPlayerConnectionChange();
    this.updateEmptyTimer();
    this.broadcast();
  }

  attachHost(socketId: string): void {
    const previous = this.hostSocket;
    this.hostSocket = socketId;
    if (previous && previous !== socketId) this.deps.disconnectSocket(previous);
    this.game?.resume();
    this.game?.onPlayerConnectionChange(); // someone may have left for good during the pause
    this.updateEmptyTimer();
    this.broadcast();
  }

  /** Called when a socket disconnects. A socket that was already replaced is ignored. */
  detachSocket(socketId: string): void {
    if (this.disposed) return;
    if (this.hostSocket === socketId) {
      this.hostSocket = null;
      this.game?.pause();
    } else {
      const player = this.players.find((p) => p.socketId === socketId);
      if (!player) return;
      player.socketId = null;
      player.absenceTimer = this.deps.schedule(() => {
        player.absenceTimer = null;
        this.game?.onPlayerConnectionChange();
        this.broadcast();
      }, this.deps.timing.absenceGraceMs);
      if (!this.game) {
        player.removeTimer = this.deps.schedule(() => this.removePlayer(player.id), this.deps.timing.lobbyGraceMs);
      }
      if (player.id === this.vipId) {
        this.vipLostAt = this.deps.now();
        this.vipTimer?.();
        this.vipTimer = this.deps.schedule(() => this.maybePassVip(), this.deps.timing.vipGraceMs);
      }
    }
    this.updateEmptyTimer();
    this.broadcast();
  }

  private removePlayer(id: string): void {
    const i = this.players.findIndex((p) => p.id === id);
    if (i < 0) return;
    this.players[i]!.absenceTimer?.();
    this.players.splice(i, 1);
    if (this.vipId === id) {
      this.clearVipLoss();
      this.vipId = (this.players.find((p) => p.socketId) ?? this.players[0])?.id ?? null;
    }
    this.broadcast();
  }

  // ---- VIP ----

  private clearVipLoss(): void {
    this.vipLostAt = null;
    this.vipTimer?.();
    this.vipTimer = null;
  }

  private maybePassVip(): void {
    const vip = this.players.find((p) => p.id === this.vipId);
    if (!vip || vip.socketId || this.vipLostAt === null) return;
    if (this.deps.now() - this.vipLostAt < this.deps.timing.vipGraceMs) return;
    const next = this.players.find((p) => p.socketId && p.id !== vip.id);
    if (!next) return;
    this.vipId = next.id;
    this.clearVipLoss();
    this.broadcast();
  }

  // ---- Cleanup ----

  private updateEmptyTimer(): void {
    const empty = this.hostSocket === null && this.connectedCount() === 0;
    if (empty && !this.emptyTimer) {
      this.emptyTimer = this.deps.schedule(() => this.deps.onExpire(this.code), this.deps.timing.emptyRoomMs);
    } else if (!empty && this.emptyTimer) {
      this.emptyTimer();
      this.emptyTimer = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.game?.dispose();
    this.game = null;
    this.vipTimer?.();
    this.emptyTimer?.();
    for (const p of this.players) {
      p.removeTimer?.();
      p.absenceTimer?.();
    }
  }

  // ---- Game control ----

  private mayControl(by: Requester): boolean {
    return by.role === 'host' || by.playerId === this.vipId;
  }

  startGame(by: Requester, gameId: string): Result {
    if (this.game) return { ok: false, error: 'game_started' };
    if (!this.mayControl(by)) return { ok: false, error: 'not_allowed' };
    if (this.isPaused()) return { ok: false, error: 'paused' };
    const def = findGame(gameId);
    if (!def) return { ok: false, error: 'unknown_game' };
    if (!def.enabled || !def.create) return { ok: false, error: 'game_unavailable' };
    if (this.connectedCount() < def.minPlayers) return { ok: false, error: 'not_enough_players' };

    for (const p of this.players) {
      p.removeTimer?.();
      p.removeTimer = null;
    }
    this.game = def.create(
      {
        players: () => 
          this.players.map((p) => ({
            id: p.id,
            name: p.name,
            color: p.color,
            connected: p.socketId !== null || p.absenceTimer !== null,
          })),
        now: () => this.deps.now(),
        random: () => this.deps.random(),
        schedule: this.deps.schedule,
        onChange: () => this.broadcast(),
        memory: this.memory,
      },
      this.deps.gameOptions,
    );
    this.game.start();
    this.broadcast();
    return { ok: true };
  }

  toLobby(by: Requester): Result {
    if (!this.mayControl(by)) return { ok: false, error: 'not_allowed' };
    if (!this.game) return { ok: false, error: 'no_game' };
    if (!this.game.isFinished()) return { ok: false, error: 'not_finished' };
    this.game.dispose();
    this.game = null;
    for (const p of this.players) {
      if (!p.socketId) {
        p.removeTimer = this.deps.schedule(() => this.removePlayer(p.id), this.deps.timing.lobbyGraceMs);
      }
    }
    this.broadcast();
    return { ok: true };
  }

  input(playerId: string, payload: unknown): InputResult {
    if (!this.game) return { ok: false, error: 'no_game' };
    if (this.isPaused()) return { ok: false, error: 'paused' };
    return this.game.handleInput(playerId, payload);
  }

  // ---- Views ----

  private publicPlayers(): PublicPlayer[] {
    return this.players.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      connected: p.socketId !== null,
      vip: p.id === this.vipId,
    }));
  }

  private gameListings(canControl: boolean): GameListing[] {
    const open = canControl && !this.game && !this.isPaused();
    return listGames().map((g) => ({ ...g, canStart: open && g.enabled && this.connectedCount() >= g.minPlayers }));
  }

  private base(canControl: boolean) {
    return {
      code: this.code,
      paused: this.isPaused(),
      screen: this.game ? ('game' as const) : ('lobby' as const),
      players: this.publicPlayers(),
      games: this.gameListings(canControl),
    };
  }

  hostState(): HostState {
    return {
      role: 'host',
      ...this.base(true),
      joinUrl: `${this.deps.baseUrl()}/?code=${this.code}`,
      game: this.game?.hostView() ?? null,
    };
  }

  playerState(player: PlayerRec): PlayerState {
    return {
      role: 'player',
      ...this.base(player.id === this.vipId),
      you: { id: player.id, name: player.name, color: player.color, vip: player.id === this.vipId },
      game: this.game?.playerView(player.id) ?? null,
    };
  }

  broadcast(): void {
    if (this.disposed) return;
    if (this.hostSocket) this.deps.emit(this.hostSocket, this.hostState());
    for (const p of this.players) {
      if (p.socketId) this.deps.emit(p.socketId, this.playerState(p));
    }
  }
}
