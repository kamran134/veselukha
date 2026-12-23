import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GAME_TEXT } from '../../../shared/i18n';
import { LIE_DECOYS, MIN_ITEMS, TOP_LINES, type ContentKind } from '../../../shared/protocol';
import { ApiError, api, errorMessage, type ItemIssue } from './api';

export type { ContentKind };
/** The plain name is the Russian list. */
export type ContentSet = ContentKind | `${ContentKind}.az`;

interface Draft {
  /** Local key, never sent. */
  key: number;
  id?: string;
  // quiz (the question is also used by `top`)
  question: string;
  options: [string, string, string, string];
  correctIndex: number;
  category: string;
  fact: string;
  // one-line games (funny, who, chain)
  text: string;
  // draw
  word: string;
  /** Comma separated; also the synonyms of a `lie` truth. */
  aliases: string;
  // lie (the statement is `text`)
  answer: string;
  decoys: string[];
  // spy (with `category`), comma separated
  words: string;
  // top (with `question`); points are kept as typed
  answers: { text: string; points: string }[];
}

/** `field` names the input of the games whose item is a single line of text. */
const LABELS: Record<ContentKind, { noun: string; field?: string }> = {
  quiz: { noun: 'вопросов' },
  funny: { noun: 'заданий', field: 'Задание' },
  draw: { noun: 'слов' },
  who: { noun: 'вопросов', field: 'Вопрос' },
  lie: { noun: 'утверждений' },
  spy: { noun: 'категорий' },
  chain: { noun: 'фраз', field: 'Фраза' },
  top: { noun: 'вопросов' },
};

const commaList = (s: string): string[] =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

let nextKey = 1;

function emptyDraft(): Draft {
  return { key: nextKey++, question: '', options: ['', '', '', ''], correctIndex: 0, category: '', fact: '', text: '', word: '', aliases: '', answer: '', decoys: Array<string>(LIE_DECOYS).fill(''), words: '', answers: Array.from({ length: TOP_LINES }, () => ({ text: '', points: '' })) };
}

const asString = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Builds an editor row from a loosely typed server or file item. */
function toDraft(raw: unknown): Draft {
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const d = emptyDraft();
  if (typeof o.id === 'string') d.id = o.id;
  d.question = asString(o.question);
  if (Array.isArray(o.options)) d.options = [0, 1, 2, 3].map((i) => asString(o.options && (o.options as unknown[])[i])) as Draft['options'];
  d.correctIndex = typeof o.correctIndex === 'number' ? o.correctIndex : 0;
  d.category = asString(o.category);
  d.fact = asString(o.fact);
  d.text = asString(o.text);
  d.word = asString(o.word);
  d.aliases = Array.isArray(o.aliases) ? o.aliases.map(asString).join(', ') : '';
  d.answer = asString(o.answer);
  if (Array.isArray(o.decoys)) {
    const decoys = o.decoys;
    d.decoys = d.decoys.map((_, i) => asString(decoys[i]));
  }
  d.words = Array.isArray(o.words) ? o.words.map(asString).join(', ') : '';
  if (Array.isArray(o.answers)) {
    const answers = o.answers as ({ text?: unknown; points?: unknown } | null)[];
    d.answers = d.answers.map((_, i) => ({ text: asString(answers[i]?.text), points: typeof answers[i]?.points === 'number' ? String(answers[i].points) : '' }));
  }
  return d;
}

function toItem(set: ContentKind, d: Draft): Record<string, unknown> {
  const id = d.id ? { id: d.id } : {};
  if (set === 'quiz') {
    return { ...id, category: d.category.trim(), question: d.question, options: d.options, correctIndex: d.correctIndex, ...(d.fact.trim() ? { fact: d.fact } : {}) };
  }
  if (set === 'spy') return { ...id, category: d.category.trim(), words: commaList(d.words) };
  if (set === 'top') {
    return { ...id, question: d.question, answers: d.answers.map((a) => ({ text: a.text, points: a.points.trim() === '' ? null : Number(a.points) })) };
  }
  const aliases = commaList(d.aliases);
  if (set === 'lie') return { ...id, text: d.text, answer: d.answer, ...(aliases.length ? { aliases } : {}), decoys: d.decoys };
  if (set !== 'draw') return { ...id, text: d.text };
  return { ...id, word: d.word, ...(aliases.length ? { aliases } : {}) };
}

function searchText(set: ContentKind, d: Draft): string {
  const parts =
    set === 'quiz'
      ? [d.question, ...d.options, d.category]
      : set === 'draw'
        ? [d.word, d.aliases]
        : set === 'lie'
          ? [d.text, d.answer, d.aliases, ...d.decoys]
          : set === 'spy'
            ? [d.category, d.words]
            : set === 'top'
              ? [d.question, ...d.answers.map((a) => a.text)]
            : [d.text];
  return parts.join(' ').toLowerCase();
}

const SHOWN_MAX = 200;

export function ContentEditor({ set, onDirty }: { set: ContentSet; onDirty: (set: ContentSet, dirty: boolean) => void }) {
  const kind = set.split('.')[0] as ContentKind;
  const label = LABELS[kind];
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [baseline, setBaseline] = useState('[]');
  const [custom, setCustom] = useState(false);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [issues, setIssues] = useState<ItemIssue[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ items: unknown[]; custom: boolean }>('GET', `/content/${set}`);
      const list = r.items.map(toDraft);
      setDrafts(list);
      setBaseline(JSON.stringify(list.map((d) => toItem(kind, d))));
      setCustom(r.custom);
      setIssues([]);
    } catch (err) {
      setMessage({ kind: 'error', text: errorMessage(err) });
    }
  }, [set]);

  useEffect(() => {
    void load();
  }, [load]);

  const payload = useMemo(() => (drafts ? drafts.map((d) => toItem(kind, d)) : []), [drafts, kind]);
  const dirty = drafts !== null && JSON.stringify(payload) !== baseline;
  useEffect(() => onDirty(set, dirty), [dirty, onDirty, set]);

  const update = (key: number, patch: Partial<Draft>) =>
    setDrafts((list) => (list ? list.map((d) => (d.key === key ? { ...d, ...patch } : d)) : list));

  const issuesFor = (index: number) => issues.filter((i) => i.index === index);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await api<{ count: number }>('PUT', `/content/${set}`, { items: payload });
      await load();
      setMessage({ kind: 'ok', text: `Сохранено: ${r.count} ${label.noun}. Новые игры уже используют этот набор.` });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid') {
        setIssues(err.issues ?? []);
        setMessage({ kind: 'error', text: 'Есть ошибки, они отмечены в списке. Ничего не сохранено.' });
      } else setMessage({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    if (!window.confirm('Вернуть стандартный набор? Все ваши правки в этом разделе будут удалены.')) return;
    setBusy(true);
    try {
      await api('POST', `/content/${set}/reset`);
      await load();
      setMessage({ kind: 'ok', text: 'Стандартный набор возвращён.' });
    } catch (err) {
      setMessage({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  const download = () => {
    const blob = new Blob([JSON.stringify(payload, null, 1)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `veselukha-${set}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error('size');
      const parsed: unknown = JSON.parse(await file.text());
      if (!Array.isArray(parsed)) throw new Error('shape');
      setDrafts(parsed.map(toDraft));
      setIssues([]);
      setMessage({ kind: 'ok', text: `Загружено из файла: ${parsed.length}. Нажмите «Сохранить», чтобы применить.` });
    } catch {
      setMessage({ kind: 'error', text: 'Не удалось прочитать файл: нужен JSON-список до 2 МБ.' });
    }
    if (fileInput.current) fileInput.current.value = '';
  };

  if (!drafts) return <p className="muted">{message ? message.text : 'Загрузка…'}</p>;

  const q = search.trim().toLowerCase();
  const rows = drafts.map((d, index) => ({ d, index })).filter((r) => !q || searchText(kind, r.d).includes(q));
  const shown = rows.slice(0, SHOWN_MAX);

  return (
    <div className="editor">
      <div className="toolbar">
        <span className="count">
          {GAME_TEXT.ru[kind].title}, {set === kind ? 'русский' : 'азербайджанский'}: {drafts.length} {label.noun}
          {custom ? ' · свой набор' : ' · стандартный набор'}
          {dirty ? ' · есть несохранённые правки' : ''}
        </span>
        <input
          type="search"
          className="input search"
          placeholder="Поиск"
          aria-label="Поиск"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <div className="toolbar">
        <button type="button" className="btn btn-small" onClick={() => setDrafts((l) => [emptyDraft(), ...(l ?? [])])}>
          + Добавить
        </button>
        <button type="button" className="btn btn-alt btn-small" disabled={busy || !dirty} onClick={() => void save()}>
          Сохранить
        </button>
        <button type="button" className="btn btn-plain btn-small" disabled={busy || !custom} onClick={() => void reset()}>
          Вернуть стандартный набор
        </button>
        <button type="button" className="btn btn-plain btn-small" onClick={download}>
          Скачать JSON
        </button>
        <button type="button" className="btn btn-plain btn-small" onClick={() => fileInput.current?.click()}>
          Загрузить JSON
        </button>
        <input ref={fileInput} type="file" accept="application/json,.json" hidden onChange={(e) => void upload(e.target.files?.[0])} />
      </div>
      <p className="small muted">Минимум для сохранения: {MIN_ITEMS[kind]} {label.noun}. Игры, которые уже идут, не меняются.</p>
      {message ? (
        <p className={message.kind === 'ok' ? 'note-ok' : 'error'} role={message.kind === 'ok' ? 'status' : 'alert'}>
          {message.text}
        </p>
      ) : null}
      {issuesFor(-1).map((i) => (
        <p key={i.message} className="error">
          {i.message}
        </p>
      ))}

      <ol className="rows" start={1}>
        {shown.map(({ d, index }) => (
          <li key={d.key} className={`row${issuesFor(index).length ? ' row-bad' : ''}`}>
            <span className="row-n">{index + 1}</span>
            <div className="row-fields">
              {kind === 'quiz' ? (
                <>
                  <input className="input" aria-label="Вопрос" placeholder="Вопрос" value={d.question} onChange={(e) => update(d.key, { question: e.target.value })} />
                  <div className="answers">
                    {d.options.map((o, k) => (
                      <label key={k} className="answer">
                        <input
                          type="radio"
                          name={`correct-${d.key}`}
                          checked={d.correctIndex === k}
                          aria-label={`Ответ ${k + 1} правильный`}
                          onChange={() => update(d.key, { correctIndex: k })}
                        />
                        <input
                          className="input"
                          aria-label={`Ответ ${k + 1}`}
                          placeholder={d.correctIndex === k ? 'Правильный ответ' : 'Неверный ответ'}
                          value={o}
                          onChange={(e) => update(d.key, { options: d.options.map((x, j) => (j === k ? e.target.value : x)) as Draft['options'] })}
                        />
                      </label>
                    ))}
                  </div>
                  <div className="pair">
                    <input className="input" aria-label="Категория" placeholder="Категория" value={d.category} onChange={(e) => update(d.key, { category: e.target.value })} />
                    <input className="input" aria-label="Интересный факт" placeholder="Факт после ответа (необязательно)" value={d.fact} onChange={(e) => update(d.key, { fact: e.target.value })} />
                  </div>
                </>
              ) : kind === 'lie' ? (
                <>
                  <input className="input" aria-label="Утверждение с пропуском ___" placeholder="Утверждение с пропуском ___" value={d.text} onChange={(e) => update(d.key, { text: e.target.value })} />
                  <div className="pair">
                    <input className="input" aria-label="Правда" placeholder="Правда" value={d.answer} onChange={(e) => update(d.key, { answer: e.target.value })} />
                    <input className="input" aria-label="Синонимы правды" placeholder="Синонимы правды через запятую" value={d.aliases} onChange={(e) => update(d.key, { aliases: e.target.value })} />
                  </div>
                  <div className="answers">
                    {d.decoys.map((v, k) => (
                      <input
                        key={k}
                        className="input"
                        aria-label={`Ложь ${k + 1}`}
                        placeholder={`Ложь ${k + 1}`}
                        value={v}
                        onChange={(e) => update(d.key, { decoys: d.decoys.map((x, j) => (j === k ? e.target.value : x)) })}
                      />
                    ))}
                  </div>
                </>
              ) : kind === 'spy' ? (
                <>
                  <input className="input" aria-label="Категория" placeholder="Категория" value={d.category} onChange={(e) => update(d.key, { category: e.target.value })} />
                  <input className="input" aria-label="Слова через запятую" placeholder="Слова через запятую" value={d.words} onChange={(e) => update(d.key, { words: e.target.value })} />
                </>
              ) : kind === 'top' ? (
                <>
                  <input className="input" aria-label="Вопрос" placeholder="Вопрос" value={d.question} onChange={(e) => update(d.key, { question: e.target.value })} />
                  {d.answers.map((a, k) => {
                    const change = (patch: Partial<Draft['answers'][number]>) => update(d.key, { answers: d.answers.map((x, j) => (j === k ? { ...x, ...patch } : x)) });
                    return (
                      <div key={k} className="top-answer">
                        <input className="input" aria-label={`Ответ ${k + 1}`} placeholder={`Ответ ${k + 1}`} value={a.text} onChange={(e) => change({ text: e.target.value })} />
                        <input className="input" type="number" min={1} max={99} inputMode="numeric" aria-label={`Очки ответа ${k + 1}`} placeholder="Очки" value={a.points} onChange={(e) => change({ points: e.target.value })} />
                      </div>
                    );
                  })}
                </>
              ) : kind !== 'draw' ? (
                <input className="input" aria-label={label.field} placeholder={label.field} value={d.text} onChange={(e) => update(d.key, { text: e.target.value })} />
              ) : (
                <div className="pair">
                  <input className="input" aria-label="Слово" placeholder="Слово" value={d.word} onChange={(e) => update(d.key, { word: e.target.value })} />
                  <input className="input" aria-label="Синонимы" placeholder="Синонимы через запятую" value={d.aliases} onChange={(e) => update(d.key, { aliases: e.target.value })} />
                </div>
              )}
              {issuesFor(index).map((i) => (
                <p key={`${i.field}-${i.message}`} className="error small">
                  {i.message}
                </p>
              ))}
            </div>
            <button type="button" className="btn btn-plain btn-small row-del" aria-label={`Удалить запись ${index + 1}`} onClick={() => setDrafts((l) => (l ?? []).filter((x) => x.key !== d.key))}>
              ✕
            </button>
          </li>
        ))}
      </ol>
      {rows.length > shown.length ? <p className="muted">Показаны первые {SHOWN_MAX} из {rows.length}. Уточните поиск.</p> : null}
      {rows.length === 0 ? <p className="muted">Ничего не найдено.</p> : null}
    </div>
  );
}
