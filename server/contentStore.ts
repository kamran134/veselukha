import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CHAIN_TEXT_MAX,
  CONTENT_KINDS,
  LIE_ANSWER_MAX,
  LIE_DECOYS,
  LIE_GAP,
  MIN_ITEMS,
  SPY_CATEGORY_MAX,
  SPY_MAX_WORDS,
  SPY_MIN_WORDS,
  SPY_WORD_MAX,
  TOP_ANSWER_MAX,
  TOP_LINES,
  TOP_QUESTION_MAX,
} from '../shared/protocol';
import { CONTENT_SETS, FileContentBackend, PgContentBackend, splitSet, type ContentBackend, type ContentKind, type ContentSetName } from './contentBackends';
import type { Db } from './db/db';
import { drawWordsSchema, normalizeGuess, type DrawWord } from './games/draw';
import { promptsSchema, type Prompt } from './games/funny';
import { lieItemsSchema, lieKey, tidyLie, type LieItem } from './games/lie';
import { questionsSchema, type Question } from './games/quiz';
import { spyItemsSchema, type SpyItem } from './games/spy';
import { topItemsSchema, type TopItem } from './games/top';
import type { Lang } from '../shared/i18n';
import { SERVER_TEXT } from './texts';

export { CONTENT_SETS, MIN_ITEMS };
export type ContentSet = ContentSetName;

interface RuItems {
  quiz: Question[];
  funny: Prompt[];
  draw: DrawWord[];
  who: Prompt[];
  lie: LieItem[];
  spy: SpyItem[];
  chain: Prompt[];
  top: TopItem[];
}
export type ContentItems = RuItems & { [K in ContentKind as `${K}.az`]: RuItems[K] };
/** A missing Azerbaijani list falls back to the Russian one. */
export type BuiltinItems = RuItems & Partial<ContentItems>;

export const MAX_ITEMS = 2000;

/** `index` is the position of the bad item; -1 means the list as a whole. */
export interface ItemIssue {
  index: number;
  field: string;
  message: string;
}

export type ReplaceResult = { ok: true; count: number } | { ok: false; issues: ItemIssue[] };

export interface ContentStoreOptions {
  builtin: BuiltinItems;
  /** Directory for mutable data. Without it the store lives in memory only and never touches disk. */
  dataDir?: string;
  warn?: (message: string) => void;
  /** Persist in PostgreSQL instead of files (call `init()` after constructing). `dataDir` is then only read for the one-time import. */
  db?: Db;
}

const SCHEMAS = { quiz: questionsSchema, funny: promptsSchema, draw: drawWordsSchema, who: promptsSchema, lie: lieItemsSchema, spy: spyItemsSchema, chain: promptsSchema, top: topItemsSchema } as const;

/** Creates the data directory when missing and fails with a clear message when it is not writable. */
export function ensureDataDir(dir: string): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-test-${crypto.randomBytes(4).toString('hex')}`);
    fs.writeFileSync(probe, '');
    fs.rmSync(probe);
  } catch (err) {
    throw new Error(`DATA_DIR "${dir}" is not writable: ${(err as Error).message}`);
  }
}

export class ContentStore {
  private readonly builtin: ContentItems;
  private readonly lists: ContentItems;
  private readonly custom = new Set<ContentSet>();
  private readonly backend: ContentBackend | null;
  private readonly warn: (message: string) => void;
  private readonly fileDir: string | null;
  /** Database mode: `updated_at` of each edited set as last loaded or written. */
  private readonly versions = new Map<ContentSet, string>();
  /** Local edits started or finished: a poll that overlaps one is thrown away. */
  private edits = 0;
  private editing = 0;

  /** With `db` call `init()` before use: it loads the sets (and imports old files) asynchronously. */
  constructor(private readonly options: ContentStoreOptions) {
    this.warn = options.warn ?? ((m: string) => console.warn(m));
    const fallback = Object.fromEntries(CONTENT_KINDS.map((k) => [`${k}.az`, options.builtin[k]]));
    this.builtin = { ...fallback, ...options.builtin } as ContentItems;
    this.lists = { ...this.builtin };
    this.fileDir = options.dataDir ? path.join(options.dataDir, 'content') : null;
    if (options.db) {
      this.backend = new PgContentBackend(options.db);
    } else if (options.dataDir) {
      const files = new FileContentBackend(options.dataDir);
      this.backend = files;
      const raw = files.loadSync((set, err) => this.warn(`content: ${set}.json is invalid (${err.message.slice(0, 120)}), using the built-in list`));
      for (const set of CONTENT_SETS) if (raw[set] !== undefined) this.adopt(set, raw[set], `${set}.json`);
    } else {
      this.backend = null;
    }
  }

  /** Validates a stored list and, when it is fine, makes it the live one. */
  private adopt(set: ContentSet, raw: unknown, label: string): boolean {
    try {
      const parsed = parseStored(set, raw);
      (this.lists as unknown as Record<ContentSet, unknown>)[set] = parsed;
      this.custom.add(set);
      return true;
    } catch (err) {
      this.warn(`content: ${label} is invalid (${(err as Error).message.slice(0, 120)}), using the built-in list`);
      return false;
    }
  }

  /** Database mode: imports old `<set>.json` files once, then loads every edited set into the cache. */
  async init(log: (line: string) => void = (l) => console.log(l)): Promise<void> {
    const backend = this.backend;
    if (!(backend instanceof PgContentBackend)) return;
    if (this.fileDir) {
      for (const set of CONTENT_SETS) {
        const file = path.join(this.fileDir, `${set}.json`);
        if (!fs.existsSync(file) || (await backend.hasSet(set))) continue;
        try {
          const parsed = parseStored(set, JSON.parse(fs.readFileSync(file, 'utf8')));
          await backend.save(set, parsed);
          log(`content: imported ${set} (${parsed.length} items)`);
          try {
            fs.renameSync(file, path.join(this.fileDir, `${set}.imported.json`));
          } catch (err) {
            this.warn(`content: imported ${set}.json but could not rename it: ${(err as Error).message}`);
          }
        } catch (err) {
          this.warn(`content: ${set}.json cannot be imported (${(err as Error).message.slice(0, 120)}), skipped`);
        }
      }
    }
    await this.poll();
  }

  /**
   * Database mode: reloads the sets whose `updated_at` changed, appeared or disappeared, so edits made
   * through another process arrive here. Throws when the database cannot be read.
   */
  async poll(): Promise<void> {
    const backend = this.backend;
    if (!(backend instanceof PgContentBackend) || this.editing > 0) return;
    const before = this.edits;
    const found = await backend.versions();
    for (const set of CONTENT_SETS) {
      const version = found.get(set);
      if (version === this.versions.get(set)) continue;
      const raw = version === undefined ? undefined : await backend.load(set);
      if (this.edits !== before) return; // edited here meanwhile; the next poll looks again
      this.useBuiltin(set);
      if (version === undefined) this.versions.delete(set);
      else {
        this.versions.set(set, version);
        this.adopt(set, raw, `database set ${set}`);
      }
    }
  }

  private useBuiltin(set: ContentSet): void {
    (this.lists as unknown as Record<ContentSet, unknown>)[set] = this.builtin[set];
    this.custom.delete(set);
  }

  private async edit<T>(write: () => Promise<T>): Promise<T> {
    this.edits++;
    this.editing++;
    try {
      return await write();
    } finally {
      this.editing--;
      this.edits++;
    }
  }

  get<S extends ContentSet>(set: S): ContentItems[S] {
    return this.lists[set];
  }

  isCustom(set: ContentSet): boolean {
    return this.custom.has(set);
  }

  /**
   * Validates, persists, then swaps the cached list. A failed write throws `StorageError` and leaves the
   * cache untouched. (File backend: temp file + rename, the previous file kept as `<set>.prev.json`.)
   */
  async replace(set: ContentSet, input: unknown): Promise<ReplaceResult> {
    const checked = validateItems(set, input);
    if (!checked.ok) return checked;
    await this.edit(async () => {
      const version = await this.backend?.save(set, checked.items);
      if (version) this.versions.set(set, version);
      (this.lists as unknown as Record<ContentSet, unknown>)[set] = checked.items;
      this.custom.add(set);
    });
    return { ok: true, count: checked.items.length };
  }

  /** Drops the override and goes back to the built-in list. */
  async reset(set: ContentSet): Promise<void> {
    await this.edit(async () => {
      await this.backend?.clear(set);
      this.versions.delete(set);
      this.useBuiltin(set);
    });
  }
}

/** Throws when a stored list is not valid; the same checks the file store always applied. */
function parseStored(set: ContentSet, raw: unknown): ContentItems[ContentSet] {
  const { kind } = splitSet(set);
  const parsed = SCHEMAS[kind].parse(raw);
  if (parsed.length < MIN_ITEMS[kind] || parsed.length > MAX_ITEMS) throw new Error(`${parsed.length} items`);
  return parsed as ContentItems[ContentSet];
}

// ---- Validation of the lists sent by the admin page ----

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

function str(obj: Record<string, unknown>, field: string, label: string, max: number, issues: ItemIssue[], index: number, optional = false): string | undefined {
  const v = obj[field];
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
    if (!optional) issues.push({ index, field, message: `${label}: заполните поле.` });
    return undefined;
  }
  if (typeof v !== 'string') {
    issues.push({ index, field, message: `${label}: нужен текст.` });
    return undefined;
  }
  const t = v.replace(/\s+/g, ' ').trim();
  if (Array.from(t).length > max) {
    issues.push({ index, field, message: `${label}: не больше ${max} символов.` });
    return undefined;
  }
  if (CONTROL.test(t)) {
    issues.push({ index, field, message: `${label}: недопустимые символы.` });
    return undefined;
  }
  return t;
}

/** A fresh id for an item that came without one. */
function generateId(set: ContentSet, used: Set<string>): string {
  let id: string;
  do id = `a-${set}-${crypto.randomBytes(4).toString('hex')}`;
  while (used.has(id));
  used.add(id);
  return id;
}

interface CheckContext {
  issues: ItemIssue[];
  index: number;
  lang: Lang;
  /** Keys of the texts seen earlier in the list, to report duplicates. */
  seenText: Set<string>;
}

/** Checks one item sent by the admin page and returns its fields without the id. Problems go to `ctx.issues`. */
type ItemCheck = (raw: Record<string, unknown>, ctx: CheckContext) => Record<string, unknown>;

const checkQuestion: ItemCheck = (raw, { issues, index, lang, seenText }) => {
  const question = str(raw, 'question', 'Вопрос', 300, issues, index);
  const category = str(raw, 'category', 'Категория', 40, issues, index, true) ?? SERVER_TEXT[lang].ownCategory;
  const fact = str(raw, 'fact', 'Факт', 400, issues, index, true);
  const options: string[] = [];
  if (!Array.isArray(raw.options) || raw.options.length !== 4) {
    issues.push({ index, field: 'options', message: 'Нужно ровно 4 варианта ответа.' });
  } else {
    raw.options.forEach((_, k) => {
      const o = str({ v: (raw.options as unknown[])[k] }, 'v', `Ответ ${k + 1}`, 200, issues, index);
      if (o !== undefined) options.push(o);
    });
    if (options.length === 4 && new Set(options.map((o) => o.toLowerCase())).size !== 4) {
      issues.push({ index, field: 'options', message: 'Варианты ответа не должны повторяться.' });
    }
  }
  const ci = raw.correctIndex;
  if (typeof ci !== 'number' || !Number.isInteger(ci) || ci < 0 || ci > 3) {
    issues.push({ index, field: 'correctIndex', message: 'Отметьте правильный ответ.' });
  }
  if (question !== undefined) {
    const key = question.toLowerCase();
    if (seenText.has(key)) issues.push({ index, field: 'question', message: 'Такой вопрос уже есть в списке.' });
    seenText.add(key);
  }
  return { category, question, options, correctIndex: ci, ...(fact ? { fact } : {}) };
};

const checkLine =
  (label: string, repeated: string, max: number): ItemCheck =>
  (raw, { issues, index, seenText }) => {
    const text = str(raw, 'text', label, max, issues, index);
    if (text !== undefined) {
      const key = text.toLowerCase();
      if (seenText.has(key)) issues.push({ index, field: 'text', message: repeated });
      seenText.add(key);
    }
    return { text };
  };

const checkPrompt = checkLine('Задание', 'Такое задание уже есть в списке.', 300);

const checkWord: ItemCheck = (raw, { issues, index, seenText }) => {
  const word = str(raw, 'word', 'Слово', 30, issues, index);
  const aliases: string[] = [];
  if (raw.aliases !== undefined && raw.aliases !== null) {
    if (!Array.isArray(raw.aliases) || raw.aliases.length > 8) {
      issues.push({ index, field: 'aliases', message: 'Синонимов не больше 8.' });
    } else {
      for (const a of raw.aliases) {
        const t = str({ v: a }, 'v', 'Синоним', 30, issues, index, true);
        if (t !== undefined) aliases.push(t);
      }
    }
  }
  if (word !== undefined) {
    const key = normalizeGuess(word);
    if (!key) issues.push({ index, field: 'word', message: 'Слово: в нём нет букв.' });
    else if (seenText.has(key)) issues.push({ index, field: 'word', message: 'Такое слово уже есть в списке.' });
    seenText.add(key);
  }
  return { word, ...(aliases.length ? { aliases } : {}) };
};

const checkLie: ItemCheck = (raw, { issues, index, lang, seenText }) => {
  const text = str(raw, 'text', 'Утверждение', 300, issues, index);
  if (text !== undefined) {
    if (text.split(LIE_GAP).length !== 2) issues.push({ index, field: 'text', message: `Утверждение: нужен ровно один пропуск ${LIE_GAP}.` });
    const key = text.toLowerCase();
    if (seenText.has(key)) issues.push({ index, field: 'text', message: 'Такое утверждение уже есть в списке.' });
    seenText.add(key);
  }
  const keys = new Set<string>();
  /** Remembers a false or true answer; a repeated or empty one is a problem, except between synonyms. */
  const claim = (value: string, field: string, label: string, synonym = false) => {
    const tidy = tidyLie(value, lang);
    if (!tidy) issues.push({ index, field, message: `${label}: заполните поле.` });
    else if (!synonym && keys.has(lieKey(tidy))) issues.push({ index, field, message: `${label}: такой вариант уже есть.` });
    keys.add(lieKey(tidy));
  };
  const answer = str(raw, 'answer', 'Правда', LIE_ANSWER_MAX, issues, index);
  if (answer !== undefined) claim(answer, 'answer', 'Правда');
  const aliases: string[] = [];
  if (raw.aliases !== undefined && raw.aliases !== null) {
    if (!Array.isArray(raw.aliases) || raw.aliases.length > 8) issues.push({ index, field: 'aliases', message: 'Синонимов не больше 8.' });
    else {
      for (const a of raw.aliases) {
        const t = str({ v: a }, 'v', 'Синоним', LIE_ANSWER_MAX, issues, index, true);
        if (t === undefined) continue;
        aliases.push(t);
        claim(t, 'aliases', 'Синоним', true);
      }
    }
  }
  const decoys: string[] = [];
  if (!Array.isArray(raw.decoys) || raw.decoys.length !== LIE_DECOYS) {
    issues.push({ index, field: 'decoys', message: `Нужно ровно ${LIE_DECOYS} ложных ответа.` });
  } else {
    raw.decoys.forEach((v, k) => {
      const t = str({ v }, 'v', `Ложь ${k + 1}`, LIE_ANSWER_MAX, issues, index);
      if (t === undefined) return;
      decoys.push(t);
      claim(t, 'decoys', `Ложь ${k + 1}`);
    });
  }
  return { text, answer, ...(aliases.length ? { aliases } : {}), decoys };
};

const checkSpy: ItemCheck = (raw, { issues, index, seenText }) => {
  const category = str(raw, 'category', 'Категория', SPY_CATEGORY_MAX, issues, index);
  if (category !== undefined) {
    const key = category.toLowerCase();
    if (seenText.has(key)) issues.push({ index, field: 'category', message: 'Такая категория уже есть в списке.' });
    seenText.add(key);
  }
  const words: string[] = [];
  if (!Array.isArray(raw.words) || raw.words.length < SPY_MIN_WORDS || raw.words.length > SPY_MAX_WORDS) {
    issues.push({ index, field: 'words', message: `Нужно от ${SPY_MIN_WORDS} до ${SPY_MAX_WORDS} слов.` });
  } else {
    const keys = new Set<string>();
    for (const v of raw.words) {
      const word = str({ v }, 'v', 'Слово', SPY_WORD_MAX, issues, index);
      if (word === undefined) continue;
      const key = normalizeGuess(word);
      if (!key) issues.push({ index, field: 'words', message: `Слово «${word}»: в нём нет букв.` });
      else if (keys.has(key)) issues.push({ index, field: 'words', message: `Слово «${word}» повторяется.` });
      keys.add(key);
      words.push(word);
    }
  }
  return { category, words };
};

const checkTop: ItemCheck = (raw, { issues, index, seenText }) => {
  const question = str(raw, 'question', 'Вопрос', TOP_QUESTION_MAX, issues, index);
  if (question !== undefined) {
    const key = question.toLowerCase();
    if (seenText.has(key)) issues.push({ index, field: 'question', message: 'Такой вопрос уже есть в списке.' });
    seenText.add(key);
  }
  const answers: { text: string | undefined; points: unknown }[] = [];
  const bad = (message: string) => issues.push({ index, field: 'answers', message });
  if (!Array.isArray(raw.answers) || raw.answers.length !== TOP_LINES) {
    bad(`Нужно ровно ${TOP_LINES} ответов.`);
  } else {
    const keys = new Set<string>();
    let previous = Infinity;
    let sum = 0;
    raw.answers.forEach((v, k) => {
      const answer = isObj(v) ? v : {};
      const found: ItemIssue[] = [];
      const text = str(answer, 'text', `Ответ ${k + 1}`, TOP_ANSWER_MAX, found, index);
      for (const i of found) bad(i.message);
      if (text !== undefined) {
        if (keys.has(text.toLowerCase())) bad(`Ответ «${text}» повторяется.`);
        keys.add(text.toLowerCase());
      }
      const points = answer.points;
      if (typeof points !== 'number' || !Number.isInteger(points) || points < 1 || points > 99) {
        bad(`Очки ответа ${k + 1}: нужно целое число от 1 до 99.`);
      } else {
        if (points >= previous) bad(`Очки должны убывать сверху вниз: у ответа ${k + 1} их не меньше, чем у предыдущего.`);
        previous = points;
        sum += points;
      }
      answers.push({ text, points });
    });
    if (sum > 100) bad(`Сумма очков не больше 100, сейчас ${sum}.`);
  }
  return { question, answers };
};

const CHECKS: Record<ContentKind, ItemCheck> = { quiz: checkQuestion, funny: checkPrompt, draw: checkWord, who: checkPrompt, lie: checkLie, spy: checkSpy, chain: checkLine('Фраза', 'Такая фраза уже есть в списке.', CHAIN_TEXT_MAX), top: checkTop };

export function validateItems<S extends ContentSet>(
  set: S,
  input: unknown,
): { ok: true; items: ContentItems[S] } | { ok: false; issues: ItemIssue[] } {
  if (!Array.isArray(input)) return { ok: false, issues: [{ index: -1, field: 'items', message: 'Ожидался список.' }] };
  if (input.length > MAX_ITEMS) return { ok: false, issues: [{ index: -1, field: 'items', message: `Слишком много записей: не больше ${MAX_ITEMS}.` }] };
  const { kind, lang } = splitSet(set);
  const issues: ItemIssue[] = [];
  if (input.length < MIN_ITEMS[kind]) {
    issues.push({ index: -1, field: 'items', message: `Нужно минимум ${MIN_ITEMS[kind]} записей, сейчас ${input.length}.` });
  }
  const usedIds = new Set<string>();
  // Keep ids that are already present first, so a generated id can never take one that comes later in the list.
  for (const raw of input) {
    if (isObj(raw) && typeof raw.id === 'string') usedIds.add(raw.id);
  }
  const seenIds = new Set<string>();
  const seenText = new Set<string>();
  const items: unknown[] = [];

  input.forEach((raw, index) => {
    if (!isObj(raw)) {
      issues.push({ index, field: 'item', message: 'Неверная запись.' });
      return;
    }
    const before = issues.length;
    // Ids that came with the item are checked against `seenIds`; missing ones are generated from `usedIds`.
    let id: string;
    if (typeof raw.id === 'string' && raw.id !== '') {
      if (raw.id.length > 64 || !/^[\w.-]+$/.test(raw.id)) {
        issues.push({ index, field: 'id', message: 'Недопустимый идентификатор.' });
        id = '';
      } else if (seenIds.has(raw.id)) {
        issues.push({ index, field: 'id', message: 'Повторяющийся идентификатор.' });
        id = '';
      } else id = raw.id;
    } else id = generateId(set, usedIds);
    seenIds.add(id);

    const fields = CHECKS[kind](raw, { issues, index, lang, seenText });
    if (issues.length === before) items.push({ id, ...fields });
  });

  if (issues.length) return { ok: false, issues };
  // Last guard: the same schema the built-in lists pass.
  const parsed = SCHEMAS[kind].safeParse(items);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.slice(0, 20).map((i) => ({
        index: typeof i.path[0] === 'number' ? i.path[0] : -1,
        field: String(i.path[1] ?? 'items'),
        message: 'Запись не прошла проверку.',
      })),
    };
  }
  return { ok: true, items: parsed.data as ContentItems[S] };
}
