import crypto from 'node:crypto';
import { DEFAULT_LANG, THEME_NAMES, foldName, type Lang } from '../shared/i18n';
import {
  CUSTOM_GAMES,
  DEFAULT_BACKGROUND,
  MAX_PLAYERS,
  THEMES,
  type Ack,
  type BackgroundInfo,
  type CustomGame,
  type CustomMode,
  type CustomView,
  type ErrorCode,
  type GameListing,
  type HostState,
  type PlayerState,
  type PublicPlayer,
  type RoomState,
} from '../shared/protocol';
import { CUSTOM_MIN_ONLY, combineContent, parseCustom, tooFewMessage, type CustomItems } from './customContent';
import { findGame, listGames } from './games/registry';
import { computeStandings } from './games/shared';
import { SERVER_TEXT } from './texts';
import { CONTENT_FIELD } from './games/types';
import type { GameSummary } from './history';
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
  /** Draining only: a game that finishes stays on screen this long before its room is closed. */
  drainFinishedMs: number;
}

export const DEFAULT_ROOM_TIMING: RoomTiming = {
  absenceGraceMs: 5_000,
  vipGraceMs: 15_000,
  lobbyGraceMs: 60_000,
  emptyRoomMs: 10 * 60_000,
  drainFinishedMs: 10 * 60_000,
};

export interface RoomDeps {
  emit(socketId: string, state: RoomState): void;
  /** Forcibly closes a socket that was replaced by a newer one using the same token. */
  disconnectSocket(socketId: string): void;
  now(): number;
  random(): number;
  schedule: Schedule;
  timing: RoomTiming;
  /** Read every time a game starts, so edits made in the admin page apply to the next game. */
  gameOptions(lang: Lang): GameOptions;
  /** Uploaded background images (ids are `img:<id>`); built-in themes are added by the room. */
  backgrounds?(): BackgroundInfo[];
  baseUrl(): string;
  /** Called once per game when it reaches its final phase (and is worth recording). Must not throw. */
  onGameFinished?(summary: GameSummary): void;
  onExpire(code: string): void;
  /** Tells a client that its room was closed by the server, before the socket is disconnected. */
  notifyClosed?(socketId: string): void;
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

interface OwnContent<G extends CustomGame = CustomGame> {
  mode: CustomMode;
  text: string;
  items: CustomItems[G];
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
  private readonly own = Object.fromEntries(CUSTOM_GAMES.map((g) => [g, null])) as { [G in CustomGame]: OwnContent<G> | null };
  private background: string = DEFAULT_BACKGROUND;
  private gameId: string | null = null;
  private gameStartedAt = 0;
  /** Set once the current game was reported, so a re-broadcast of the final screen cannot report it again. */
  private gameReported = false;
  private draining = false;
  private drainTimer: Cancel | null = null;
  private closeSoonTimer: Cancel | null = null;

  constructor(
    readonly code: string,
    readonly hostToken: string,
    private readonly deps: RoomDeps,
    private lang: Lang = DEFAULT_LANG,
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
    const key = foldName(name);
    if (this.players.some((p) => foldName(p.name) === key)) return { ok: false, error: 'name_taken' };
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
    this.drainTimer?.();
    this.closeSoonTimer?.();
    for (const p of this.players) {
      p.removeTimer?.();
      p.absenceTimer?.();
    }
  }

  // ---- Draining (the server is being replaced) ----

  /** Closes the room at once unless a game is running; a running game is closed after it ends. */
  drain(): void {
    if (this.disposed) return;
    this.draining = true;
    if (!this.game || this.game.isFinished()) this.close();
  }

  /** Removes the room and tells every client why. */
  close(): void {
    if (this.disposed) return;
    this.reportFinished();
    const sockets = [this.hostSocket, ...this.players.map((p) => p.socketId)].filter((s): s is string => s !== null);
    // Disposed first, so the disconnects below do not pause games or start timers.
    this.deps.onExpire(this.code);
    for (const socketId of sockets) {
      this.deps.notifyClosed?.(socketId);
      this.deps.disconnectSocket(socketId);
    }
  }

  /** Closes right after the current handler, so that its acknowledgement still reaches the client. */
  private closeSoon(): void {
    this.closeSoonTimer ??= this.deps.schedule(() => this.close(), 0);
  }

  // ---- Game control ----

  private mayControl(by: Requester): boolean {
    return by.role === 'host' || by.playerId === this.vipId;
  }

  startGame(by: Requester, gameId: string): Result {
    // A draining room never starts another game; a game still running is left alone.
    if (this.draining && (!this.game || this.game.isFinished()) && this.mayControl(by)) {
      this.closeSoon();
      return { ok: false, error: 'server_busy' };
    }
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
            vip: p.id === this.vipId,
          })),
        now: () => this.deps.now(),
        random: () => this.deps.random(),
        schedule: this.deps.schedule,
        onChange: () => this.broadcast(),
        memory: this.memory,
      },
      this.optionsWithOwnContent(),
    );
    this.gameId = def.id;
    this.gameStartedAt = this.deps.now();
    this.gameReported = false;
    this.game.start();
    this.broadcast();
    return { ok: true };
  }

  /** The permanent lists as they are right now, plus or replaced by what the host entered for this room. */
  private optionsWithOwnContent(): GameOptions {
    const base = this.deps.gameOptions(this.lang);
    const out: Record<string, object> = { ...base };
    for (const game of CUSTOM_GAMES) {
      const own = this.own[game] as OwnContent | null;
      if (!own) continue;
      const field = CONTENT_FIELD[game];
      type Item = CustomItems[CustomGame][number];
      const permanent = (base[game] as unknown as Record<string, Item[]>)[field]!;
      out[game] = { ...base[game], [field]: combineContent<Item>(game, permanent, own.items, own.mode) };
    }
    return out as unknown as GameOptions;
  }

  // ---- Room language, content and background ----

  /** Switches the room to another language. The host's own content is kept. Host only, lobby only. */
  setLang(by: Requester, lang: Lang): Result {
    if (by.role !== 'host') return { ok: false, error: 'not_allowed' };
    if (this.game) return { ok: false, error: 'game_started' };
    this.lang = lang;
    if (this.own.quiz) {
      const category = SERVER_TEXT[lang].ownCategory;
      this.own.quiz.items = this.own.quiz.items.map((q) => ({ ...q, category }));
    }
    this.broadcast();
    return { ok: true };
  }

  /** Sets (or, with empty text, clears) the host's own content for one game. Host only, lobby only. */
  setCustom(by: Requester, data: { game: CustomGame; mode: CustomMode; text: string }): Ack<{ count: number }> {
    if (by.role !== 'host') return { ok: false, error: 'not_allowed' };
    if (this.game) return { ok: false, error: 'game_started' };
    if (data.text.trim() === '') {
      this.own[data.game] = null;
      this.broadcast();
      return { ok: true, count: 0 };
    }
    const parsed = parseCustom(data.game, data.text, this.lang);
    if (!parsed.ok) return { ok: false, error: 'invalid_custom', issues: parsed.issues };
    if (data.mode === 'only' && parsed.items.length < CUSTOM_MIN_ONLY[data.game]) {
      return { ok: false, error: 'custom_too_few', message: tooFewMessage(data.game, this.lang) };
    }
    (this.own as Record<CustomGame, OwnContent | null>)[data.game] = { mode: data.mode, text: data.text, items: parsed.items };
    this.broadcast();
    return { ok: true, count: parsed.items.length };
  }

  private allBackgrounds(): BackgroundInfo[] {
    return [...THEMES.map((t) => ({ id: t.id, name: THEME_NAMES[this.lang][t.id] ?? t.id, url: null })), ...(this.deps.backgrounds?.() ?? [])];
  }

  setBackground(by: Requester, id: string): Result {
    if (!this.mayControl(by)) return { ok: false, error: 'not_allowed' };
    if (!this.allBackgrounds().some((b) => b.id === id)) return { ok: false, error: 'unknown_background' };
    this.background = id;
    this.broadcast();
    return { ok: true };
  }

  /** Called when an uploaded image is deleted: a room that shows it goes back to the default theme. */
  dropBackground(id: string): void {
    if (this.background !== id) return;
    this.background = DEFAULT_BACKGROUND;
    this.broadcast();
  }

  toLobby(by: Requester): Result {
    if (!this.mayControl(by)) return { ok: false, error: 'not_allowed' };
    if (!this.game) return { ok: false, error: 'no_game' };
    if (!this.game.isFinished()) return { ok: false, error: 'not_finished' };
    this.reportFinished();
    if (this.draining) {
      this.closeSoon();
      return { ok: true };
    }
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
    return listGames(this.lang).map((g) => ({ ...g, canStart: open && g.enabled && this.connectedCount() >= g.minPlayers }));
  }

  private base(canControl: boolean) {
    return {
      code: this.code,
      lang: this.lang,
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
      joinUrl: `${this.deps.baseUrl()}/?code=${this.code}${this.lang === DEFAULT_LANG ? '' : `&lang=${this.lang}`}`,
      game: this.game?.hostView() ?? null,
      custom: Object.fromEntries(CUSTOM_GAMES.map((g) => [g, this.customView(g)])),
      background: this.background,
      backgrounds: this.allBackgrounds(),
    };
  }

  private customView(game: CustomGame): CustomView | null {
    const c = this.own[game];
    return c ? { mode: c.mode, count: c.items.length, text: c.text } : null;
  }

  playerState(player: PlayerRec): PlayerState {
    return {
      role: 'player',
      ...this.base(player.id === this.vipId),
      you: { id: player.id, name: player.name, color: player.color, vip: player.id === this.vipId },
      game: this.game?.playerView(player.id) ?? null,
    };
  }

  /** Reports a finished game to the history, exactly once per game (guard: `gameReported`). */
  private reportFinished(): void {
    const game = this.game;
    if (!game || this.gameReported || !game.isFinished()) return;
    this.gameReported = true;
    if (!this.deps.onGameFinished || !this.gameId) return;
    try {
      if ((game.hostView() as { noDrawings?: boolean }).noDrawings) return;
      const scores = game.scores();
      const results = computeStandings(
        // Someone without a score did not play (the MC of `top`).
        this.players.filter((p) => p.id in scores).map((p) => ({ id: p.id, name: p.name, color: p.color, connected: p.socketId !== null })),
        new Map(this.players.map((p) => [p.id, scores[p.id] ?? 0])),
      );
      if (results.length === 0 || results.every((x) => x.score === 0)) return;
      const own = (this.own as Record<string, OwnContent | null | undefined>)[this.gameId] != null;
      this.deps.onGameFinished({ game: this.gameId, roomCode: this.code, startedAt: this.gameStartedAt, finishedAt: this.deps.now(), own, results });
    } catch (err) {
      console.error('history: could not report a finished game:', err);
    }
  }

  broadcast(): void {
    if (this.disposed) return;
    this.reportFinished();
    if (this.draining && this.game?.isFinished()) {
      this.drainTimer ??= this.deps.schedule(() => this.close(), this.deps.timing.drainFinishedMs);
    }
    if (this.hostSocket) this.deps.emit(this.hostSocket, this.hostState());
    for (const p of this.players) {
      if (p.socketId) this.deps.emit(p.socketId, this.playerState(p));
    }
  }
}
