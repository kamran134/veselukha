import { z } from 'zod';
import { LANGS, type GameId, type Lang } from './i18n';

export const MAX_PLAYERS = 10;
export const CODE_ALPHABET = 'ABCDEFGHJKMNPRSTUVWXYZ';
export const CODE_LENGTH = 4;
export const NAME_MAX = 16;

/** First letters of room codes, one group per instance slot (env INSTANCE_SLOT); covers CODE_ALPHABET exactly. */
export const CODE_GROUPS = ['ABCD', 'EFGH', 'JKMN', 'PRST', 'UVW', 'XYZ'] as const;

/** The slot that owns a room code, or null when the code does not start with a code letter. */
export function codeGroup(code: string): number | null {
  const first = code.trim().toUpperCase().charAt(0);
  const i = first ? CODE_GROUPS.findIndex((g) => g.includes(first)) : -1;
  return i < 0 ? null : i;
}

/** Event `closed`: the server removed the room and is about to disconnect this socket. */
export interface RoomClosed {
  reason: 'server_updated';
}

export const ERROR_CODES = [
  'bad_request',
  'server_error',
  'room_not_found',
  'bad_token',
  'bad_name',
  'name_taken',
  'room_full',
  'game_started',
  'not_allowed',
  'not_in_room',
  'not_enough_players',
  'unknown_game',
  'game_unavailable',
  'not_finished',
  'no_game',
  'paused',
  'wrong_phase',
  'already_answered',
  'time_up',
  'bad_input',
  'own_answer',
  'too_many_votes',
  'is_truth',
  'clue_is_word',
  'not_yourself',
  'no_likes_left',
  'drawing_too_big',
  'too_fast',
  'rate_limited',
  'server_busy',
  'invalid_custom',
  'custom_too_few',
  'unknown_background',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** One problem in the text of room content; `line` is 1-based. */
export interface CustomIssue {
  line: number;
  message: string;
}

export type Ack<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; error: ErrorCode; /** Text for the user in the room's language, when the code alone is not enough. */ message?: string; issues?: CustomIssue[] };

// ---- Client -> server payloads ----

const codeSchema = z
  .string()
  .max(16)
  .transform((s) => s.trim().toUpperCase());
const tokenSchema = z.string().min(1).max(128);
const nameSchema = z
  .string()
  .max(64)
  .transform((s) => s.trim())
  .pipe(
    z
      .string()
      .min(1)
      .max(NAME_MAX)
      // eslint-disable-next-line no-control-regex
      .refine((s) => !/[\u0000-\u001f\u007f]/.test(s)),
  );

export const hostCreateSchema = z.object({ lang: z.enum(LANGS).optional() });
export const hostLangSchema = z.object({ lang: z.enum(LANGS) });
export const hostResumeSchema = z.object({ code: codeSchema, hostToken: tokenSchema });
export const playerJoinSchema = z.object({ code: codeSchema, name: nameSchema });
export const playerResumeSchema = z.object({ code: codeSchema, playerToken: tokenSchema });
export const gameStartSchema = z.object({ gameId: z.string().max(32) });
export const gameInputSchema = z.object({ payload: z.unknown() });

// ---- Room content and background (host only) ----

/** Games with an editable content list; the game id is also the name of the list. */
export const CONTENT_KINDS = ['quiz', 'funny', 'draw', 'who', 'lie', 'spy', 'chain', 'top'] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];
/** Smallest saved set in the admin page, so a game always has enough material. */
export const MIN_ITEMS: Record<ContentKind, number> = { quiz: 10, funny: 5, draw: 20, who: 10, lie: 5, spy: 5, chain: 30, top: 9 };
export const CUSTOM_GAMES = CONTENT_KINDS;
export type CustomGame = ContentKind;
/** Smallest number of room items for the "only mine" mode. */
export const CUSTOM_MIN_ONLY: Record<CustomGame, number> = { quiz: 3, funny: 3, draw: 20, who: 5, lie: 3, spy: 3, chain: 10, top: 9 };
export const CUSTOM_MODES = ['only', 'mix'] as const;
export type CustomMode = (typeof CUSTOM_MODES)[number];
export const CUSTOM_TEXT_MAX = 60_000;

export const hostCustomSchema = z.object({
  game: z.enum(CUSTOM_GAMES),
  mode: z.enum(CUSTOM_MODES),
  text: z.string().max(CUSTOM_TEXT_MAX),
});
export const hostBackgroundSchema = z.object({ id: z.string().max(64) });

/** Built-in themes of the shared screen (names in shared/i18n.ts); uploaded images are `img:<id>`. */
export const THEMES = [
  { id: 'theme:default' },
  { id: 'theme:night' },
  { id: 'theme:mint' },
  { id: 'theme:sunset' },
] as const;
export const DEFAULT_BACKGROUND = 'theme:default';

export const quizAnswerSchema = z.object({ answer: z.number().int().min(0).max(3) });

export const FUNNY_ANSWER_MAX = 80;

/** Trims and collapses whitespace, so the same rule applies on the phone and on the server. */
export function normalizeAnswerText(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Length in code points, so one emoji counts as one character. */
export function answerLength(s: string): number {
  return Array.from(s).length;
}

/** One line typed by a player: trimmed, collapsed whitespace, 1-`max` characters, no control characters. */
const playerText = (max: number) =>
  z
    .string()
    .max(2000)
    .transform(normalizeAnswerText)
    .pipe(
      z
        .string()
        .refine((s) => answerLength(s) >= 1 && answerLength(s) <= max)
        // eslint-disable-next-line no-control-regex
        .refine((s) => !/[\u0000-\u001f\u007f-\u009f]/.test(s)),
    );

export const funnyInputSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('answer'), text: playerText(FUNNY_ANSWER_MAX) }),
  z.object({ type: z.literal('vote'), ids: z.array(z.number().int().min(0).max(1000)).min(1).max(20) }),
]);

export const whoInputSchema = z.object({ type: z.literal('vote'), playerId: z.string().min(1).max(64) });

export const LIE_ANSWER_MAX = 60;
/** The gap in the statement of a `lie` item. */
export const LIE_GAP = '___';
export const LIE_DECOYS = 3;

export const lieInputSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('lie'), text: playerText(LIE_ANSWER_MAX) }),
  z.object({ type: z.literal('vote'), id: z.number().int().min(0).max(1000) }),
]);

export const SPY_HINT_MAX = 30;
export const SPY_WORD_MAX = 30;
export const SPY_CATEGORY_MAX = 40;
export const SPY_MIN_WORDS = 6;
export const SPY_MAX_WORDS = 16;

export const spyInputSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hint'), text: playerText(SPY_HINT_MAX) }),
  z.object({ type: z.literal('vote'), playerId: z.string().min(1).max(64) }),
  z.object({ type: z.literal('guess'), index: z.number().int().min(0).max(100) }),
]);

// ---- Drawing game input ----

/** Colour index 6 is white and works as the eraser. */
export const DRAW_COLORS = ['#231f2b', '#e53935', '#fb8c00', '#fdd835', '#43a047', '#1e88e5', '#ffffff'] as const;
/** Stroke widths in canvas units (the canvas is 1000 x 1000). */
export const DRAW_WIDTHS = [8, 18, 36] as const;
export const DRAW_COORD_MAX = 1000;
export const DRAW_MAX_STROKE_POINTS = 200;
export const DRAW_MAX_STROKES = 200;
export const DRAW_MAX_POINTS = 6000;
export const DRAW_GUESS_MAX = 40;

export interface DrawStroke {
  /** Colour index 0-6. */
  c: number;
  /** Width index 0-2. */
  w: number;
  /** Flat list x0,y0,x1,y1,... in canvas units. */
  p: number[];
}

export const drawStrokeSchema = z.object({
  c: z.number().int().min(0).max(DRAW_COLORS.length - 1),
  w: z.number().int().min(0).max(DRAW_WIDTHS.length - 1),
  p: z
    .array(z.number().int().min(0).max(DRAW_COORD_MAX))
    .min(2)
    .max(DRAW_MAX_STROKE_POINTS * 2)
    .refine((p) => p.length % 2 === 0),
});

export const drawOpSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('stroke'), stroke: drawStrokeSchema }),
  z.object({ kind: z.literal('undo') }),
  z.object({ kind: z.literal('clear') }),
]);

export type DrawOp = z.infer<typeof drawOpSchema>;

const drawOpInput = z.object({ type: z.literal('op'), seq: z.number().int().min(1).max(1_000_000), op: drawOpSchema });
const drawDoneInput = z.object({ type: z.literal('done'), done: z.boolean() });

export const drawInputSchema = z.discriminatedUnion('type', [
  drawOpInput,
  drawDoneInput,
  z.object({ type: z.literal('swap') }),
  z.object({ type: z.literal('guess'), text: z.string().max(DRAW_GUESS_MAX) }),
]);

export type DrawInput = z.infer<typeof drawInputSchema>;

// ---- Broken telephone input ----

export const CHAIN_TEXT_MAX = 60;
/** Likes one player may give while one chain is on the screen. */
export const CHAIN_LIKES = 2;

/** `step` pins an input to its step, so that a late retry never lands in the next one. */
const chainStep = z.number().int().min(1).max(100);

export const chainInputSchema = z.discriminatedUnion('type', [
  drawOpInput.extend({ step: chainStep }),
  drawDoneInput.extend({ step: chainStep }),
  z.object({ type: z.literal('text'), step: chainStep, text: playerText(CHAIN_TEXT_MAX) }),
  z.object({ type: z.literal('like'), entry: z.number().int().min(0).max(100) }),
]);

// ---- Popular answers input ----

/** Lines on the board, which is also the number of answers of every item. */
export const TOP_LINES = 6;
export const TOP_QUESTION_MAX = 120;
export const TOP_ANSWER_MAX = 30;
/** Questions of the big game. */
export const TOP_BIG_QUESTIONS = 5;
export const TOP_BIG_TARGET = 200;
export const TOP_STRIKES = 3;

const topRev = z.number().int().min(0);
const topLine = z.number().int().min(0).max(TOP_LINES - 1);
const topPlayer = z.string().min(1).max(64);

/** `rev` is the revision of the state the MC was looking at; an outdated action is refused. */
export const topInputSchema = z.discriminatedUnion('type', [
  // Players
  z.object({ type: z.literal('buzz') }),
  z.object({ type: z.literal('takeMc') }),
  // MC, setup
  z.object({ type: z.literal('move'), rev: topRev, playerId: topPlayer }),
  z.object({ type: z.literal('shuffle'), rev: topRev }),
  z.object({ type: z.literal('giveMc'), rev: topRev, playerId: topPlayer }),
  // MC, game
  z.object({ type: z.literal('next'), rev: topRev }),
  z.object({ type: z.literal('buzzFor'), rev: topRev, playerId: topPlayer }),
  z.object({ type: z.literal('open'), rev: topRev, line: topLine }),
  z.object({ type: z.literal('miss'), rev: topRev }),
  z.object({ type: z.literal('undo'), rev: topRev }),
  z.object({ type: z.literal('finish'), rev: topRev }),
  // MC, big game
  z.object({ type: z.literal('finalists'), rev: topRev, first: topPlayer, second: topPlayer }),
  /** `line: null`: the answer is not on the list. */
  z.object({ type: z.literal('pick'), question: z.number().int().min(0).max(TOP_BIG_QUESTIONS - 1), line: topLine.nullable() }),
  z.object({ type: z.literal('goto'), rev: topRev, question: z.number().int().min(0).max(TOP_BIG_QUESTIONS - 1) }),
]);
export type TopInput = z.infer<typeof topInputSchema>;

// ---- Server -> client views (event `state`) ----

export interface PublicPlayer {
  id: string;
  name: string;
  color: string;
  connected: boolean;
  vip: boolean;
}

export interface GameInfo {
  id: string;
  title: string;
  /** One short line shown in the game picker, in the room's language like the title. */
  description: string;
  enabled: boolean;
  minPlayers: number;
}

/** A game as listed to one recipient: `canStart` is true only if that recipient may start it right now. */
export interface GameListing extends GameInfo {
  canStart: boolean;
}

export type QuizPhase = 'question' | 'reveal' | 'scoreboard' | 'final';

export interface Standing {
  id: string;
  name: string;
  color: string;
  connected: boolean;
  score: number;
  place: number;
}

export interface QuizQuestionView {
  category: string;
  text: string;
  options: string[];
}

export interface QuizHostView {
  game: 'quiz';
  phase: QuizPhase;
  index: number; // 1-based
  total: number;
  remainingMs: number;
  durationMs: number;
  question: QuizQuestionView | null;
  /** Ids of players who have answered (no content of the answers). */
  answered: string[];
  /** Only present in the `reveal` phase. */
  reveal: {
    correctIndex: number;
    /** For each option, ids of the players who picked it. */
    picks: string[][];
    gains: Record<string, number>;
    fact?: string;
  } | null;
  standings: Standing[];
}

export interface QuizPlayerView {
  game: 'quiz';
  phase: QuizPhase;
  index: number;
  total: number;
  remainingMs: number;
  durationMs: number;
  question: QuizQuestionView | null;
  answered: boolean;
  /** The recipient's own pick only. */
  myPick: number | null;
  reveal: { correctIndex: number; gained: number; fact?: string } | null;
  me: { score: number; place: number };
  /** Only filled in the `scoreboard` and `final` phases. */
  standings: Standing[];
}

// ---- Funny answers ----

export type FunnyPhase = 'write' | 'vote' | 'reveal' | 'scoreboard' | 'final';

interface FunnyBase {
  game: 'funny';
  phase: FunnyPhase;
  index: number; // 1-based
  total: number;
  remainingMs: number;
  durationMs: number;
  /** Present in the write, vote and reveal phases. */
  prompt: string | null;
  /** The last round is worth double. */
  doubled: boolean;
  /** Votes each player may cast; 0 outside the vote phase. */
  votesAllowed: number;
  standings: Standing[];
}

export interface FunnyHostAnswer {
  /** Per-round index after the shuffle; carries no information about the author. */
  id: number;
  text: string;
}

export interface FunnyRevealAnswer extends FunnyHostAnswer {
  authorId: string;
  voterIds: string[];
  points: number;
  /** One of the answers with the most votes (or the only answer). */
  top: boolean;
}

export interface FunnyHostView extends FunnyBase {
  /** Ids of players who have submitted (write phase only; no content). */
  submitted: string[];
  /** Ids of players who have voted (vote phase only; no content). */
  voted: string[];
  /** Anonymous answers in shuffled order (vote phase only). */
  answers: FunnyHostAnswer[];
  /** Reveal phase only; sorted by votes, highest first. `nobody` means no answers were written. */
  reveal: { nobody: boolean; answers: FunnyRevealAnswer[] } | null;
}

export interface FunnyPlayerAnswer extends FunnyHostAnswer {
  mine: boolean;
}

export interface FunnyPlayerView extends FunnyBase {
  /** The recipient's own submitted text only. */
  myAnswer: string | null;
  /** Vote phase only. */
  answers: FunnyPlayerAnswer[];
  /** The recipient's own votes; null until they have voted. */
  myVotes: number[] | null;
  reveal: {
    nobody: boolean;
    gained: number;
    mine: { text: string; votes: number; points: number; top: boolean } | null;
  } | null;
  me: { score: number; place: number };
}

// ---- Drawing game ----

export type DrawPhase = 'draw' | 'guess' | 'reveal' | 'final';

interface DrawBase {
  game: 'draw';
  phase: DrawPhase;
  /** 1-based number of the drawing being guessed; 0 while drawing. */
  index: number;
  /** Number of drawings that will be guessed; 0 while drawing. */
  total: number;
  remainingMs: number;
  durationMs: number;
  /** Final phase: nobody drew anything. */
  noDrawings: boolean;
  /** Letters as "_", spaces and hyphens kept; guess phase only. */
  pattern: string | null;
  /** Artist of the drawing being guessed (guess and reveal phases). */
  artistId: string | null;
}

export interface DrawReveal {
  word: string;
  /** Players who guessed it, in order, with the points they got. */
  guessers: { id: string; points: number }[];
  artistPoints: number;
}

export interface DrawFeedEntry {
  playerId: string;
  /** Null for a close guess: the text is never shown to the room. */
  text: string | null;
  close: boolean;
}

export interface DrawHostView extends DrawBase {
  /** Draw phase: ids of players who pressed "done". */
  finished: string[];
  /** Guess and reveal phases: the drawing on display (the only view that carries it). */
  strokes: DrawStroke[];
  /** Guess phase: ids of players who guessed it (no text). */
  guessed: string[];
  /** Guess phase: latest wrong and close guesses, oldest first. */
  feed: DrawFeedEntry[];
  reveal: DrawReveal | null;
  standings: Standing[];
}

export interface DrawPlayerView extends DrawBase {
  /** Draw phase: own word; guess phase: only for the artist. */
  myWord: string | null;
  /** Draw phase: the word may still be swapped. */
  canSwap: boolean;
  /** Draw phase: own strokes and the last accepted op number, to resume after a reload. */
  strokes: DrawStroke[];
  lastSeq: number;
  done: boolean;
  isArtist: boolean;
  /** Guess phase: this player has guessed it. */
  solved: boolean;
  /** Result of the latest guess; `n` grows with each attempt. */
  lastResult: { kind: 'wrong' | 'close' | 'right'; points: number; n: number } | null;
  reveal: (DrawReveal & { gained: number }) | null;
  me: { score: number; place: number };
  /** Only filled in the final phase. */
  standings: Standing[];
}

// ---- Who of us ----

export type WhoPhase = 'vote' | 'reveal' | 'scoreboard' | 'final';
/** `split`: nobody got two votes. `nobody`: no votes at all. */
export type WhoOutcome = 'chosen' | 'split' | 'nobody';

interface WhoBase {
  game: 'who';
  phase: WhoPhase;
  index: number; // 1-based
  total: number;
  remainingMs: number;
  durationMs: number;
  /** Present in the vote and reveal phases. */
  prompt: string | null;
  standings: Standing[];
}

/** The prompt where a player got the most votes. */
export interface WhoTitle {
  playerId: string;
  prompt: string;
  votes: number;
}

export interface WhoHostView extends WhoBase {
  /** Ids of players who have voted (vote phase only; not for whom). */
  voted: string[];
  reveal: {
    outcome: WhoOutcome;
    chosen: string[];
    /** Players with votes, most votes first. */
    results: { playerId: string; voterIds: string[] }[];
    /** Points each voter of a chosen player got (0, 100 or 200). */
    points: number;
  } | null;
  /** Final phase only: one entry for each player who was ever chosen. */
  titles: WhoTitle[];
}

export interface WhoPlayerView extends WhoBase {
  /** The recipient's own vote only. */
  myVote: string | null;
  reveal: {
    outcome: WhoOutcome;
    chosen: string[];
    /** Votes the recipient received. */
    votes: number;
    gained: number;
  } | null;
  /** Final phase only: the recipient's own title. */
  title: WhoTitle | null;
  me: { score: number; place: number };
}

// ---- Plausible lie ----

export type LiePhase = 'write' | 'vote' | 'reveal' | 'scoreboard' | 'final';

interface LieBase {
  game: 'lie';
  phase: LiePhase;
  index: number; // 1-based
  total: number;
  remainingMs: number;
  durationMs: number;
  /** The statement with its gap; present in the write, vote and reveal phases. */
  prompt: string | null;
  /** The last round is worth double. */
  doubled: boolean;
  standings: Standing[];
}

export interface LieOption {
  /** Per-round index after the shuffle; carries no information about the option. */
  id: number;
  text: string;
}

export interface LieRevealOption extends LieOption {
  kind: 'truth' | 'lie' | 'decoy';
  authorIds: string[];
  voterIds: string[];
  /** `lie`: what each author got; `truth`: what each voter got; `decoy`: 0. */
  points: number;
}

export interface LieHostView extends LieBase {
  /** Ids of players who have submitted (write phase only; no content). */
  submitted: string[];
  /** Ids of players who have voted (vote phase only; no content). */
  voted: string[];
  /** Vote phase only. */
  options: LieOption[];
  /** Reveal phase only: lies and decoys, fewest votes first, then the truth. */
  reveal: { options: LieRevealOption[] } | null;
}

export interface LiePlayerView extends LieBase {
  /** The recipient's own submitted text only. */
  myLie: string | null;
  /** Vote phase only. */
  options: (LieOption & { mine: boolean })[];
  myVote: number | null;
  reveal: { foundTruth: boolean; fooled: number; gained: number } | null;
  me: { score: number; place: number };
}

// ---- Impostor ----

export type SpyPhase = 'clue1' | 'clue2' | 'vote' | 'guess' | 'reveal' | 'scoreboard' | 'final';
export type SpyOutcome = 'caught' | 'guessed' | 'escaped';

interface SpyBase {
  game: 'spy';
  phase: SpyPhase;
  index: number; // 1-based
  total: number;
  remainingMs: number;
  durationMs: number;
  /** Present from the first hints to the reveal. */
  category: string | null;
  /** One row per player; `texts` has one entry per finished circle, null for a player who said nothing. */
  hints: { playerId: string; texts: (string | null)[] }[];
  standings: Standing[];
}

export interface SpyReveal {
  word: string;
  impostorId: string;
  outcome: SpyOutcome;
  /** The word the caught impostor picked; null if there was no guess. */
  picked: string | null;
  /** Players with votes, most votes first. */
  results: { playerId: string; voterIds: string[] }[];
  /** Points of this round, only players who got any. */
  gains: Record<string, number>;
}

export interface SpyHostView extends SpyBase {
  /** Ids of players who have sent the hint of the current circle. */
  submitted: string[];
  /** Ids of players who have voted (vote phase only; not for whom). */
  voted: string[];
  /** Guess phase only; the right word is not marked. */
  guess: { impostorId: string; options: string[] } | null;
  reveal: SpyReveal | null;
}

export interface SpyPlayerView extends SpyBase {
  /** Whether the recipient is the impostor of this round. */
  impostor: boolean;
  /** The secret word, for players who know it; the reveal carries it for everyone. */
  word: string | null;
  /** Own hint of the current circle. */
  myHint: string | null;
  myVote: string | null;
  /** Guess phase only; `options` only for the impostor. */
  guess: { impostorId: string; options: string[] | null } | null;
  reveal: (SpyReveal & { gained: number }) | null;
  me: { score: number; place: number };
}

// ---- Broken telephone ----

/** `write` and `draw` are the steps that make the chains; `show` replays them. */
export type ChainPhase = 'write' | 'draw' | 'show' | 'final';
export type ChainEntryKind = 'text' | 'drawing' | 'missed';

interface ChainBase {
  game: 'chain';
  phase: ChainPhase;
  /** Step number while the chains are made, chain number in `show`; 1-based. */
  index: number;
  total: number;
  remainingMs: number;
  durationMs: number;
  standings: Standing[];
  /** Final only: nobody wrote or drew anything. */
  nothing: boolean;
}

export interface ChainHostEntry {
  authorId: string;
  kind: ChainEntryKind;
  text: string | null;
  strokes: DrawStroke[];
  /** A ready idea used for a player who wrote nothing. */
  auto: boolean;
  likes: number;
}

export interface ChainHostView extends ChainBase {
  /** Ids of players who are through with the current step. */
  ready: string[];
  /** `show` only: the chain on the screen, up to the entry that appeared last. */
  chain: { entries: ChainHostEntry[]; length: number; works: boolean } | null;
}

export type ChainSource = { kind: 'text'; text: string } | { kind: 'drawing'; strokes: DrawStroke[] };

export interface ChainPhoneEntry {
  authorId: string;
  kind: ChainEntryKind;
  text: string | null;
  auto: boolean;
  mine: boolean;
  liked: boolean;
}

export interface ChainPlayerView extends ChainBase {
  /** The previous entry of the chain the recipient continues; null in the first step. */
  source: ChainSource | null;
  /** First step only: ready phrases to copy. */
  ideas: string[];
  myText: string | null;
  /** Own strokes of the current drawing step. */
  strokes: DrawStroke[];
  lastSeq: number;
  done: boolean;
  /** `show` only: what has appeared of the chain on the screen, without drawings. */
  chain: { entries: ChainPhoneEntry[]; length: number; works: boolean } | null;
  likesLeft: number;
  me: { score: number; place: number };
}

// ---- Popular answers (two teams and a live MC) ----

export type TopPhase =
  | 'setup'
  | 'faceoff'
  | 'play'
  | 'steal'
  | 'ready'
  | 'confer'
  | 'reverse'
  | 'roundEnd'
  | 'bigPick'
  | 'run1'
  | 'check1'
  | 'show1'
  | 'run2'
  | 'check2'
  | 'show2'
  | 'final';
export type TopRound = 'simple' | 'double' | 'triple' | 'reverse' | 'big';
export type TopTeamId = 0 | 1;
export type TopFxKind = 'round' | 'question' | 'buzz' | 'open' | 'miss' | 'bank' | 'repeat' | 'picked' | 'reveal' | 'final';

/** Seen by everybody. */
interface TopBase {
  game: 'top';
  phase: TopPhase;
  index: number; // 1-based round
  total: number;
  round: TopRound;
  /** Points of a line are multiplied by this (1 outside the first three rounds). */
  multiplier: number;
  /** Nonzero only in `confer`, `run1` and `run2`. */
  remainingMs: number;
  durationMs: number;
  mcId: string;
  /** The MC is disconnected: another player may take over. */
  mcAway: boolean;
  teams: [{ players: string[]; score: number }, { players: string[]; score: number }];
  /** The team that has to answer now, or (faceoff) the team of the player who has the word. */
  active: TopTeamId | null;
  /** The player whose turn it is; null when the whole team decides. */
  answererId: string | null;
  /** Face-off: the two players at the button, by team. */
  pair: [string, string] | null;
  /** Face-off: the buttons are live. */
  buzzOpen: boolean;
  bank: number;
  strikes: number;
  /** `roundEnd` of rounds 1-3: who took the bank. */
  award: { team: TopTeamId; points: number } | null;
  /** The big game: which team plays it, by lot or not, and its two players. */
  big: { team: TopTeamId; byLot: boolean; players: [string, string]; /** Null until it is decided. */ won: boolean | null; sum: number; target: number } | null;
  /** `final`: the team with more points; null on a tie. */
  winner: TopTeamId | null;
  /** Team members only, each with the team's score. */
  standings: Standing[];
}

export interface TopLine {
  /** Null while the line is closed. */
  text: string | null;
  /** Points of the line without the multiplier; null while closed, except in the reverse round, where they are fixed. */
  points: number | null;
  /** Shown at the end of the round, nobody named it. */
  late: boolean;
  /** Reverse round: the team that named it. */
  team: TopTeamId | null;
}

export interface TopBigCell {
  /** Null: no answer, or not on the list. */
  text: string | null;
  points: number;
}

export interface TopHostView extends TopBase {
  question: string | null;
  /** Rounds 1-4 only. */
  lines: TopLine[];
  /** Reverse round: what each team has got; null until it has answered. */
  reverse: [number | null, number | null];
  /** `run1`, `run2`: how many questions are answered. */
  answered: number;
  /** `show1`, `show2` and `final` after a played big game; `second` is null until `show2`. */
  bigRows: { question: string; first: TopBigCell; second: TopBigCell | null }[] | null;
  /** The latest event and its sounds; `n` grows with each event and never goes back, also not on undo. */
  fx: { n: number; kinds: TopFxKind[] };
}

export interface TopMcBigQuestion {
  question: string;
  answers: { text: string; points: number }[];
  /** Answer of the current run. */
  done: boolean;
  line: number | null;
  /** `run2`, `check2`: what the first player said, not to be repeated. */
  taken: number | null;
}

/** The MC's remote control. */
export interface TopMcView {
  rev: number;
  canUndo: boolean;
  question: string | null;
  /** Rounds 1-4: every answer. */
  answers: { text: string; points: number; open: boolean }[];
  /** `run1` to `check2`. */
  big: { current: number; questions: TopMcBigQuestion[] } | null;
}

export interface TopPlayerView extends TopBase {
  /** Null for the MC. */
  myTeam: TopTeamId | null;
  /** This player may press the button right now. */
  canBuzz: boolean;
  /** This player may take over from the disconnected MC. */
  canTakeMc: boolean;
  /** Only for the MC. */
  mc: TopMcView | null;
}

export type GameHostView = TopHostView | ChainHostView | QuizHostView | FunnyHostView | DrawHostView | WhoHostView | LieHostView | SpyHostView;
export type GamePlayerView = TopPlayerView | ChainPlayerView | QuizPlayerView | FunnyPlayerView | DrawPlayerView | WhoPlayerView | LiePlayerView | SpyPlayerView;

interface BaseState {
  code: string;
  /** Language of the room: interface, content and server messages. */
  lang: Lang;
  /** True while the host screen is disconnected. */
  paused: boolean;
  screen: 'lobby' | 'game';
  players: PublicPlayer[];
  games: GameListing[];
}

/** What the host typed for one game of this room (shown back to the host only). */
export interface CustomView {
  mode: CustomMode;
  count: number;
  text: string;
}

export interface BackgroundInfo {
  id: string;
  name: string;
  /** Null for built-in themes. */
  url: string | null;
}

export interface HostState extends BaseState {
  role: 'host';
  joinUrl: string;
  game: GameHostView | null;
  /** A key may be missing while the client talks to a server of the previous version. */
  custom: Partial<Record<CustomGame, CustomView | null>>;
  background: string;
  backgrounds: BackgroundInfo[];
}

export interface PlayerState extends BaseState {
  role: 'player';
  you: { id: string; name: string; color: string; vip: boolean };
  game: GamePlayerView | null;
}

export type RoomState = HostState | PlayerState;

// ---- Records (GET /api/records) ----

export interface RecordEntry {
  name: string;
  color: string;
  score: number;
  /** ISO timestamp of the game. */
  date: string;
}

export interface GameRecords {
  totalGames: number;
  top: RecordEntry[];
}

export type RecordsResponse =
  | { enabled: false }
  | {
      enabled: true;
      totalGames: number;
      /** A key may be missing while the client talks to a server of the previous version. */
      games: Partial<Record<GameId, GameRecords>>;
    };
