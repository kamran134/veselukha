import { DEFAULT_LANG, type Lang } from '../shared/i18n';
import { CUSTOM_MIN_ONLY, type CustomGame, type CustomIssue, type CustomMode } from '../shared/protocol';
import { normalizeGuess, type DrawWord } from './games/draw';
import type { Prompt } from './games/funny';
import type { Question } from './games/quiz';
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

const PARSERS: { [G in CustomGame]: (lines: { n: number; text: string }[], issues: CustomIssue[], t: ServerText) => CustomItems[G] } = {
  quiz: parseQuiz,
  funny: parsePrompts('funny'),
  draw: parseDraw,
  who: parsePrompts('who'),
};

/** Parses the text of one game, one item per line. Nothing is returned unless every line is valid. */
export function parseCustom<G extends CustomGame>(game: G, text: string, lang: Lang = DEFAULT_LANG): ParseResult<G> {
  const t = SERVER_TEXT[lang];
  const { lines, issues } = contentLines(text, t);
  const items = PARSERS[game](lines, issues, t) as CustomItems[G];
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
