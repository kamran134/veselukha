import { useEffect, useRef, useState } from 'react';
import type { CustomGame, CustomIssue, CustomMode, HostState } from '../../../shared/protocol';
import { errorText } from '../errors';
import { request } from '../socket';

const GAMES: { id: CustomGame; title: string; format: string; example: string; unit: string }[] = [
  {
    id: 'quiz',
    title: 'Викторина',
    format: 'Одна строка — один вопрос: вопрос | правильный ответ | неверный | неверный | неверный. Варианты на экране перемешаются.',
    example: 'Столица Франции? | Париж | Лион | Марсель | Ницца',
    unit: 'вопросов',
  },
  {
    id: 'funny',
    title: 'Смешные ответы',
    format: 'Одна строка — одно задание, на которое игроки придумывают ответы.',
    example: 'Худший подарок на день рождения',
    unit: 'заданий',
  },
  {
    id: 'draw',
    title: 'Рисовалка',
    format: 'Одна строка — одно слово. После запятой можно добавить синонимы, которые тоже засчитаются: слово, синоним, синоним.',
    example: 'жираф, длинношей',
    unit: 'слов',
  },
];

const MIN_ONLY: Record<CustomGame, number> = { quiz: 3, funny: 3, draw: 20 };

interface Draft {
  text: string;
  mode: CustomMode;
}

type Notice = { kind: 'ok' | 'error'; text: string; issues?: CustomIssue[] };

/** Host settings: background of the shared screen and the room's own questions. Opened from the lobby. */
export function SettingsModal({ state, onClose }: { state: HostState; onClose: () => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(document.activeElement);
  // Drafts start from what the room already has; later state updates must not overwrite what is being typed.
  const [drafts, setDrafts] = useState<Record<CustomGame, Draft>>(() => ({
    quiz: { text: state.custom.quiz?.text ?? '', mode: state.custom.quiz?.mode ?? 'mix' },
    funny: { text: state.custom.funny?.text ?? '', mode: state.custom.funny?.mode ?? 'mix' },
    draw: { text: state.custom.draw?.text ?? '', mode: state.custom.draw?.mode ?? 'mix' },
  }));
  const [game, setGame] = useState<CustomGame>('quiz');
  const [notice, setNotice] = useState<Partial<Record<CustomGame, Notice>>>({});
  const [busy, setBusy] = useState(false);
  const [bgError, setBgError] = useState<string | null>(null);

  useEffect(() => {
    dialog.current?.focus();
    const back = opener.current;
    return () => {
      if (back instanceof HTMLElement) back.focus();
    };
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !dialog.current) return;
    const items = [...dialog.current.querySelectorAll<HTMLElement>('button:not(:disabled), textarea, input:not(:disabled)')];
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const setBackground = async (id: string) => {
    const r = await request('host:setBackground', { id });
    setBgError(r.ok ? null : errorText(r.error));
  };

  const meta = GAMES.find((g) => g.id === game)!;
  const draft = drafts[game];
  const saved = state.custom[game];
  const lines = draft.text.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#')).length;
  const setDraft = (patch: Partial<Draft>) => setDrafts((d) => ({ ...d, [game]: { ...d[game], ...patch } }));
  const setNote = (n: Notice | undefined) => setNotice((m) => ({ ...m, [game]: n }));

  const save = async (text: string) => {
    setBusy(true);
    const r = await request<{ count: number }>('host:setCustom', { game, mode: draft.mode, text });
    setBusy(false);
    if (r.ok) {
      setNote({ kind: 'ok', text: r.count === 0 ? 'Свои записи убраны.' : `Сохранено: ${r.count} ${meta.unit}.` });
      return true;
    }
    const issues = 'issues' in r ? r.issues : undefined;
    const message = 'message' in r ? r.message : undefined;
    setNote({ kind: 'error', text: message ?? errorText(r.error), issues });
    return false;
  };

  const clear = async () => {
    if (await save('')) setDraft({ text: '' });
  };

  const note = notice[game];

  return (
    <div className="overlay settings-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="settings-title" tabIndex={-1} ref={dialog} onKeyDown={onKeyDown}>
        <header className="modal-head">
          <h2 id="settings-title">Настройки</h2>
          <button type="button" className="btn btn-small" onClick={onClose}>
            Закрыть
          </button>
        </header>

        <div className="modal-body">
          <section className="modal-col">
            <h3>Фон</h3>
            <div className="bg-grid" role="group" aria-label="Фон экрана">
              {state.backgrounds.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className={`bg-thumb${b.id === state.background ? ' on' : ''}`}
                  aria-pressed={b.id === state.background}
                  onClick={() => void setBackground(b.id)}
                >
                  <span
                    className={`bg-preview ${b.url ? '' : `theme-${b.id.replace(/^theme:/, '')}`}`}
                    style={b.url ? { backgroundImage: `url("${b.url}")` } : undefined}
                  />
                  <span className="bg-name">{b.name}</span>
                </button>
              ))}
            </div>
            {bgError ? <p className="error">{bgError}</p> : null}
            {state.backgrounds.every((b) => b.url === null) ? (
              <p className="muted small">Свои картинки загружаются на странице /admin.</p>
            ) : null}
          </section>

          <section className="modal-col">
            <h3>Свои вопросы</h3>
            <div className="tabs" role="tablist">
              {GAMES.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  role="tab"
                  aria-selected={g.id === game}
                  className={`tab${g.id === game ? ' on' : ''}`}
                  onClick={() => setGame(g.id)}
                >
                  {g.title}
                  {state.custom[g.id] ? ` · ${state.custom[g.id]!.count}` : ''}
                </button>
              ))}
            </div>
            <p className="small">{meta.format}</p>
            <p className="small muted">
              Пример: <code>{meta.example}</code>. Строки с «#» в начале пропускаются.
            </p>
            <textarea
              className="input custom-text"
              rows={7}
              value={draft.text}
              maxLength={60000}
              spellCheck={false}
              aria-label={`Свои записи: ${meta.title}`}
              placeholder={meta.example}
              onChange={(e) => setDraft({ text: e.target.value })}
            />
            <div className="mode" role="radiogroup" aria-label="Режим">
              <label>
                <input type="radio" name={`mode-${game}`} checked={draft.mode === 'only'} onChange={() => setDraft({ mode: 'only' })} /> Только свои
                <span className="muted small"> (минимум {MIN_ONLY[game]})</span>
              </label>
              <label>
                <input type="radio" name={`mode-${game}`} checked={draft.mode === 'mix'} onChange={() => setDraft({ mode: 'mix' })} /> Вместе со стандартными
              </label>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-alt btn-small" disabled={busy} onClick={() => void save(draft.text)}>
                Сохранить
              </button>
              <button type="button" className="btn btn-small" disabled={busy || (!saved && !draft.text)} onClick={() => void clear()}>
                Очистить
              </button>
              <span className="muted small">Строк в тексте: {lines}</span>
            </div>
            {note ? (
              <div className={note.kind === 'ok' ? 'note-ok' : 'error'} role={note.kind === 'ok' ? 'status' : 'alert'}>
                <p>{note.text}</p>
                {note.issues ? (
                  <ul className="issues">
                    {note.issues.slice(0, 8).map((i) => (
                      <li key={`${i.line}-${i.message}`}>
                        Строка {i.line}: {i.message}
                      </li>
                    ))}
                    {note.issues.length > 8 ? <li>…и ещё {note.issues.length - 8}</li> : null}
                  </ul>
                ) : null}
              </div>
            ) : saved ? (
              <p className="muted small">
                Сейчас в комнате: {saved.count} {meta.unit}, {saved.mode === 'mix' ? 'вместе со стандартными' : 'только свои'}.
              </p>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
