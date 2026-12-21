import type { CustomGame, CustomIssue, CustomMode } from '../shared/protocol';
import { normalizeGuess, type DrawWord } from './games/draw';
import type { Prompt } from './games/funny';
import type { Question } from './games/quiz';

/** Limits of the text a host may enter for one game. */
export const CUSTOM_MAX_LINES = 200;
export const CUSTOM_MAX_LINE = 300;
export const DRAW_WORD_MAX = 30;
export const DRAW_ALIASES_MAX = 6;

/** Smallest number of room items for the "only mine" mode, so the game always has enough material. */
export const CUSTOM_MIN_ONLY: Record<CustomGame, number> = { quiz: 3, funny: 3, draw: 20 };

export interface CustomItems {
  quiz: Question[];
  funny: Prompt[];
  draw: DrawWord[];
}

export type ParseResult<G extends CustomGame> = { ok: true; items: CustomItems[G] } | { ok: false; issues: CustomIssue[] };

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
const WORD_RE = /^\p{L}(?:[\p{L} -]*\p{L})?$/u;

const issue = (line: number, message: string): CustomIssue => ({ line, message });

/** Splits into numbered, trimmed lines and drops blank lines and `#` comments. */
function contentLines(text: string): { lines: { n: number; text: string }[]; issues: CustomIssue[] } {
  const issues: CustomIssue[] = [];
  const lines: { n: number; text: string }[] = [];
  let nonEmpty = 0;
  text.split('\n').forEach((raw, i) => {
    const t = raw.replace(/\r$/, '').trim();
    if (!t) return;
    nonEmpty++;
    if (nonEmpty > CUSTOM_MAX_LINES) {
      if (nonEmpty === CUSTOM_MAX_LINES + 1) issues.push(issue(i + 1, `Слишком много строк: не больше ${CUSTOM_MAX_LINES}.`));
      return;
    }
    if (t.startsWith('#')) return;
    if (Array.from(t).length > CUSTOM_MAX_LINE) {
      issues.push(issue(i + 1, `Строка длиннее ${CUSTOM_MAX_LINE} символов.`));
      return;
    }
    if (CONTROL.test(t)) {
      issues.push(issue(i + 1, 'В строке есть недопустимые символы.'));
      return;
    }
    lines.push({ n: i + 1, text: t });
  });
  return { lines, issues };
}

function parseQuiz(lines: { n: number; text: string }[], issues: CustomIssue[]): Question[] {
  const items: Question[] = [];
  const seen = new Set<string>();
  for (const { n, text } of lines) {
    const parts = text.split('|').map((s) => s.trim());
    if (parts.length !== 5 || parts.some((p) => !p)) {
      issues.push(issue(n, 'Нужен формат: Вопрос | правильный ответ | неверный | неверный | неверный.'));
      continue;
    }
    const [question, ...options] = parts as [string, string, string, string, string];
    if (new Set(options.map((o) => o.toLowerCase())).size !== 4) {
      issues.push(issue(n, 'Варианты ответа не должны повторяться.'));
      continue;
    }
    const key = question.toLowerCase();
    if (seen.has(key)) {
      issues.push(issue(n, 'Такой вопрос уже есть выше.'));
      continue;
    }
    seen.add(key);
    items.push({
      id: `r-quiz-${n}`,
      category: 'Своё',
      question,
      options: options as Question['options'],
      correctIndex: 0,
    });
  }
  return items;
}

function parseFunny(lines: { n: number; text: string }[], issues: CustomIssue[]): Prompt[] {
  const items: Prompt[] = [];
  const seen = new Set<string>();
  for (const { n, text } of lines) {
    const key = text.toLowerCase();
    if (seen.has(key)) {
      issues.push(issue(n, 'Такое задание уже есть выше.'));
      continue;
    }
    seen.add(key);
    items.push({ id: `r-funny-${n}`, text });
  }
  return items;
}

function parseDraw(lines: { n: number; text: string }[], issues: CustomIssue[]): DrawWord[] {
  const items: DrawWord[] = [];
  const seen = new Set<string>();
  for (const { n, text } of lines) {
    const parts = text.split(',').map((s) => s.trim());
    const bad = parts.find((p) => !p || Array.from(p).length > DRAW_WORD_MAX || !WORD_RE.test(p));
    if (bad !== undefined) {
      issues.push(
        issue(n, `Слово — от 1 до ${DRAW_WORD_MAX} символов, только буквы, пробелы и дефисы. Формат: слово или слово, синоним, синоним.`),
      );
      continue;
    }
    const [word, ...aliases] = parts as [string, ...string[]];
    if (aliases.length > DRAW_ALIASES_MAX) {
      issues.push(issue(n, `Синонимов не больше ${DRAW_ALIASES_MAX}.`));
      continue;
    }
    const key = normalizeGuess(word);
    if (!key || seen.has(key)) {
      issues.push(issue(n, key ? 'Такое слово уже есть выше.' : 'В слове нет букв.'));
      continue;
    }
    seen.add(key);
    const uniqueAliases = [...new Set(aliases)].filter((a) => normalizeGuess(a) && normalizeGuess(a) !== key);
    items.push({ id: `r-draw-${n}`, word, ...(uniqueAliases.length ? { aliases: uniqueAliases } : {}) });
  }
  return items;
}

/** Parses the text of one game, one item per line. Nothing is returned unless every line is valid. */
export function parseCustom<G extends CustomGame>(game: G, text: string): ParseResult<G> {
  const { lines, issues } = contentLines(text);
  const items = (game === 'quiz' ? parseQuiz(lines, issues) : game === 'funny' ? parseFunny(lines, issues) : parseDraw(lines, issues)) as CustomItems[G];
  if (issues.length) return { ok: false, issues: issues.sort((a, b) => a.line - b.line) };
  return { ok: true, items };
}

/** Message for the "only mine" mode with too few items. */
export function tooFewMessage(game: CustomGame): string {
  const min = CUSTOM_MIN_ONLY[game];
  const what = game === 'quiz' ? 'вопросов' : game === 'funny' ? 'заданий' : 'слов';
  return `Для режима «Только свои» нужно минимум ${min} ${what}.`;
}

function textKey(game: CustomGame, item: Question | Prompt | DrawWord): string {
  if (game === 'quiz') return (item as Question).question.trim().toLowerCase();
  if (game === 'funny') return (item as Prompt).text.trim().toLowerCase();
  return normalizeGuess((item as DrawWord).word);
}

/**
 * The list a game starts with: the room's own items alone, or after the permanent ones. In the mixed list
 * a room item is dropped when it repeats a permanent one, and its id is changed when it collides with one.
 */
export function combineContent<T extends Question | Prompt | DrawWord>(
  game: CustomGame,
  permanent: readonly T[],
  own: readonly T[],
  mode: CustomMode,
): T[] {
  if (mode === 'only') return [...own];
  const ids = new Set(permanent.map((i) => i.id));
  const texts = new Set(permanent.map((i) => textKey(game, i)));
  const extra: T[] = [];
  for (const item of own) {
    if (texts.has(textKey(game, item))) continue;
    let id = item.id;
    while (ids.has(id)) id = `r-${id}`;
    ids.add(id);
    extra.push(id === item.id ? item : { ...item, id });
  }
  return [...permanent, ...extra];
}
