import { DEFAULT_LANG, type Lang } from '../shared/i18n';
import {
  CHAIN_TEXT_MAX,
  CUSTOM_MIN_ONLY,
  LIE_ANSWER_MAX,
  LIE_DECOYS,
  LIE_GAP,
  SPY_CATEGORY_MAX,
  SPY_MAX_WORDS,
  SPY_MIN_WORDS,
  SPY_WORD_MAX,
  TOP_ANSWER_MAX,
  TOP_LINES,
  TOP_QUESTION_MAX,
  answerLength,
  type CustomGame,
  type CustomIssue,
  type CustomMode,
} from '../shared/protocol';
import { normalizeGuess, type DrawWord } from './games/draw';
import type { Prompt } from './games/funny';
import { lieKey, tidyLie, type LieItem } from './games/lie';
import type { Question } from './games/quiz';
import type { SpyItem } from './games/spy';
import type { TopItem } from './games/top';
import { SERVER_TEXT, type ServerText } from './texts';

/** Limits of the text a host may enter for one game. */
export const CUSTOM_MAX_LINES = 200;
export const CUSTOM_MAX_LINE = 300;
export const DRAW_WORD_MAX = 30;
export const DRAW_ALIASES_MAX = 6;

export { CUSTOM_MIN_ONLY };

export interface CustomItems {
  quiz: Question[];
  funny: Prompt[];
  draw: DrawWord[];
  who: Prompt[];
  lie: LieItem[];
  spy: SpyItem[];
  chain: Prompt[];
  top: TopItem[];
}

type Item<G extends CustomGame = CustomGame> = CustomItems[G][number];

export type ParseResult<G extends CustomGame> = { ok: true; items: CustomItems[G] } | { ok: false; issues: CustomIssue[] };

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
const WORD_RE = /^\p{L}(?:[\p{L} -]*\p{L})?$/u;

const issue = (line: number, message: string): CustomIssue => ({ line, message });

/** Splits into numbered, trimmed lines and drops blank lines and `#` comments. */
function contentLines(text: string, t: ServerText): { lines: { n: number; text: string }[]; issues: CustomIssue[] } {
  const issues: CustomIssue[] = [];
  const lines: { n: number; text: string }[] = [];
  let nonEmpty = 0;
  text.split('\n').forEach((raw, i) => {
    const line = raw.normalize('NFC').replace(/\r$/, '').trim();
    if (!line) return;
    nonEmpty++;
    if (nonEmpty > CUSTOM_MAX_LINES) {
      if (nonEmpty === CUSTOM_MAX_LINES + 1) issues.push(issue(i + 1, t.tooManyLines(CUSTOM_MAX_LINES)));
      return;
    }
    if (line.startsWith('#')) return;
    if (Array.from(line).length > CUSTOM_MAX_LINE) {
      issues.push(issue(i + 1, t.lineTooLong(CUSTOM_MAX_LINE)));
      return;
    }
    if (CONTROL.test(line)) {
      issues.push(issue(i + 1, t.badCharacters));
      return;
    }
    lines.push({ n: i + 1, text: line });
  });
  return { lines, issues };
}

function parseQuiz(lines: { n: number; text: string }[], issues: CustomIssue[], t: ServerText): Question[] {
  const items: Question[] = [];
  const seen = new Set<string>();
  for (const { n, text } of lines) {
    const parts = text.split('|').map((s) => s.trim());
    if (parts.length !== 5 || parts.some((p) => !p)) {
      issues.push(issue(n, t.quizFormat));
      continue;
    }
    const [question, ...options] = parts as [string, string, string, string, string];
    if (new Set(options.map((o) => o.toLowerCase())).size !== 4) {
      issues.push(issue(n, t.repeatedOptions));
      continue;
    }
    const key = question.toLowerCase();
    if (seen.has(key)) {
      issues.push(issue(n, t.repeatedQuestion));
      continue;
    }
    seen.add(key);
    items.push({
      id: `r-quiz-${n}`,
      category: t.ownCategory,
      question,
      options: options as Question['options'],
      correctIndex: 0,
    });
  }
  return items;
}

const parsePrompts = (game: CustomGame) => (lines: { n: number; text: string }[], issues: CustomIssue[], t: ServerText): Prompt[] => {
  const items: Prompt[] = [];
  const seen = new Set<string>();
  for (const { n, text } of lines) {
    const key = text.toLowerCase();
    if (seen.has(key)) {
      issues.push(issue(n, t.repeatedPrompt));
      continue;
    }
    seen.add(key);
    items.push({ id: `r-${game}-${n}`, text });
  }
  return items;
};

function parseDraw(lines: { n: number; text: string }[], issues: CustomIssue[], t: ServerText): DrawWord[] {
  const items: DrawWord[] = [];
  const seen = new Set<string>();
  for (const { n, text } of lines) {
    const parts = text.split(',').map((s) => s.trim());
    const bad = parts.find((p) => !p || Array.from(p).length > DRAW_WORD_MAX || !WORD_RE.test(p));
    if (bad !== undefined) {
      issues.push(issue(n, t.wordFormat(DRAW_WORD_MAX)));
      continue;
    }
    const [word, ...aliases] = parts as [string, ...string[]];
    if (aliases.length > DRAW_ALIASES_MAX) {
      issues.push(issue(n, t.tooManyAliases(DRAW_ALIASES_MAX)));
      continue;
    }
    const key = normalizeGuess(word);
    if (!key || seen.has(key)) {
      issues.push(issue(n, key ? t.repeatedWord : t.noLetters));
      continue;
    }
    seen.add(key);
    const uniqueAliases = [...new Set(aliases)].filter((a) => normalizeGuess(a) && normalizeGuess(a) !== key);
    items.push({ id: `r-draw-${n}`, word, ...(uniqueAliases.length ? { aliases: uniqueAliases } : {}) });
  }
  return items;
}

function parseLie(lines: { n: number; text: string }[], issues: CustomIssue[], t: ServerText, lang: Lang): LieItem[] {
  const items: LieItem[] = [];
  const seen = new Set<string>();
  for (const { n, text } of lines) {
    const parts = text.split('|').map((s) => s.trim());
    const [statement = '', ...answers] = parts;
    const tidied = answers.map((a) => tidyLie(a, lang));
    if (parts.length !== 2 + LIE_DECOYS || statement.split(LIE_GAP).length !== 2 || tidied.some((a) => !a)) {
      issues.push(issue(n, t.lieFormat));
      continue;
    }
    if (answers.some((a) => answerLength(a) > LIE_ANSWER_MAX)) {
      issues.push(issue(n, t.lieTooLong(LIE_ANSWER_MAX)));
      continue;
    }
    if (new Set(tidied.map(lieKey)).size !== tidied.length) {
      issues.push(issue(n, t.repeatedOptions));
      continue;
    }
    const key = statement.toLowerCase();
    if (seen.has(key)) {
      issues.push(issue(n, t.repeatedQuestion));
      continue;
    }
    seen.add(key);
    const [answer, ...decoys] = answers as [string, ...string[]];
    items.push({ id: `r-lie-${n}`, text: statement, answer, decoys });
  }
  return items;
}

function parseSpy(lines: { n: number; text: string }[], issues: CustomIssue[], t: ServerText): SpyItem[] {
  const items: SpyItem[] = [];
  const seen = new Set<string>();
  for (const { n, text } of lines) {
    const colon = text.indexOf(':');
    const category = text.slice(0, Math.max(0, colon)).trim();
    const words = text
      .slice(colon + 1)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const bad =
      !category ||
      answerLength(category) > SPY_CATEGORY_MAX ||
      words.length < SPY_MIN_WORDS ||
      words.length > SPY_MAX_WORDS ||
      words.some((w) => answerLength(w) > SPY_WORD_MAX || !normalizeGuess(w));
    if (bad) {
      issues.push(issue(n, t.spyFormat(SPY_MIN_WORDS, SPY_MAX_WORDS, SPY_WORD_MAX)));
      continue;
    }
    if (new Set(words.map(normalizeGuess)).size !== words.length) {
      issues.push(issue(n, t.repeatedWordInLine));
      continue;
    }
    const key = category.toLowerCase();
    if (seen.has(key)) {
      issues.push(issue(n, t.repeatedCategory));
      continue;
    }
    seen.add(key);
    items.push({ id: `r-spy-${n}`, category, words });
  }
  return items;
}

/** The host only orders the answers; the points are fixed. */
const TOP_CUSTOM_POINTS = [34, 24, 16, 11, 7, 4] as const;

function parseTop(lines: { n: number; text: string }[], issues: CustomIssue[], t: ServerText): TopItem[] {
  const items: TopItem[] = [];
  const seen = new Set<string>();
  for (const { n, text } of lines) {
    const parts = text.split('|').map((s) => s.trim());
    const [question = '', ...answers] = parts;
    if (
      parts.length !== 1 + TOP_LINES ||
      parts.some((p) => !p) ||
      answerLength(question) > TOP_QUESTION_MAX ||
      answers.some((a) => answerLength(a) > TOP_ANSWER_MAX)
    ) {
      issues.push(issue(n, t.topFormat(TOP_QUESTION_MAX, TOP_ANSWER_MAX)));
      continue;
    }
    if (new Set(answers.map((a) => a.toLowerCase())).size !== answers.length) {
      issues.push(issue(n, t.repeatedOptions));
      continue;
    }
    const key = question.toLowerCase();
    if (seen.has(key)) {
      issues.push(issue(n, t.repeatedQuestion));
      continue;
    }
    seen.add(key);
    items.push({ id: `r-top-${n}`, question, answers: answers.map((a, k) => ({ text: a, points: TOP_CUSTOM_POINTS[k]! })) });
  }
  return items;
}

/** Ready phrases are copied into the players' field, so they obey its limit. */
function parseChain(lines: { n: number; text: string }[], issues: CustomIssue[], t: ServerText): Prompt[] {
  for (const { n, text } of lines) {
    if (answerLength(text) > CHAIN_TEXT_MAX) issues.push(issue(n, t.phraseTooLong(CHAIN_TEXT_MAX)));
  }
  return parsePrompts('chain')(lines, issues, t);
}

type Parser<G extends CustomGame> = (lines: { n: number; text: string }[], issues: CustomIssue[], t: ServerText, lang: Lang) => CustomItems[G];

const PARSERS: { [G in CustomGame]: Parser<G> } = {
  quiz: parseQuiz,
  funny: parsePrompts('funny'),
  draw: parseDraw,
  who: parsePrompts('who'),
  lie: parseLie,
  spy: parseSpy,
  chain: parseChain,
  top: parseTop,
};

/** Parses the text of one game, one item per line. Nothing is returned unless every line is valid. */
export function parseCustom<G extends CustomGame>(game: G, text: string, lang: Lang = DEFAULT_LANG): ParseResult<G> {
  const t = SERVER_TEXT[lang];
  const { lines, issues } = contentLines(text, t);
  const items = PARSERS[game](lines, issues, t, lang) as CustomItems[G];
  if (issues.length) return { ok: false, issues: issues.sort((a, b) => a.line - b.line) };
  return { ok: true, items };
}

/** Message for the "only mine" mode with too few items. */
export function tooFewMessage(game: CustomGame, lang: Lang = DEFAULT_LANG): string {
  return SERVER_TEXT[lang].tooFew(game, CUSTOM_MIN_ONLY[game]);
}

const promptKey = (p: Prompt) => p.text.trim().toLowerCase();

/** What makes two items of a list the same one. */
const TEXT_KEYS: { [G in CustomGame]: (item: Item<G>) => string } = {
  quiz: (q) => q.question.trim().toLowerCase(),
  funny: promptKey,
  draw: (w) => normalizeGuess(w.word),
  who: promptKey,
  lie: (i) => i.text.trim().toLowerCase(),
  // A room category may share its name with a permanent one: the host's words must not be lost.
  spy: (i) => [i.category.trim().toLowerCase(), ...i.words.map(normalizeGuess)].join('|'),
  chain: promptKey,
  top: (i) => i.question.trim().toLowerCase(),
};

/**
 * The list a game starts with: the room's own items alone, or after the permanent ones. In the mixed list
 * a room item is dropped when it repeats a permanent one, and its id is changed when it collides with one.
 */
export function combineContent<T extends Item>(
  game: CustomGame,
  permanent: readonly T[],
  own: readonly T[],
  mode: CustomMode,
): T[] {
  if (mode === 'only') return [...own];
  const textKey = TEXT_KEYS[game] as (item: Item) => string;
  const ids = new Set(permanent.map((i) => i.id));
  const texts = new Set(permanent.map(textKey));
  const extra: T[] = [];
  for (const item of own) {
    if (texts.has(textKey(item))) continue;
    let id = item.id;
    while (ids.has(id)) id = `r-${id}`;
    ids.add(id);
    extra.push(id === item.id ? item : { ...item, id });
  }
  return [...permanent, ...extra];
}
