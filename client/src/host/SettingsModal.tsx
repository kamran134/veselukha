import { useEffect, useRef, useState } from 'react';
import type { CustomGame, CustomIssue, CustomMode, HostState } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useT } from '../i18n';
import { request } from '../socket';

const GAMES: CustomGame[] = ['quiz', 'funny', 'draw'];

const MIN_ONLY: Record<CustomGame, number> = { quiz: 3, funny: 3, draw: 20 };

interface Draft {
  text: string;
  mode: CustomMode;
}

type Notice = { kind: 'ok' | 'error'; text: string; issues?: CustomIssue[] };

/** Host settings: background of the shared screen and the room's own questions. Opened from the lobby. */
export function SettingsModal({ state, onClose }: { state: HostState; onClose: () => void }) {
  const t = useT();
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

  const meta = t.settings.games[game];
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
      setNote({ kind: 'ok', text: r.count === 0 ? t.settings.cleared : meta.saved(r.count) });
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
          <h2 id="settings-title">{t.settings.title}</h2>
          <button type="button" className="btn btn-small" onClick={onClose}>
            {t.common.close}
          </button>
        </header>

        <div className="modal-body">
          <section className="modal-col">
            <h3>{t.settings.background}</h3>
            <div className="bg-grid" role="group" aria-label={t.settings.backgroundLabel}>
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
              <p className="muted small">{t.settings.uploadHint}</p>
            ) : null}
          </section>

          <section className="modal-col">
            <h3>{t.settings.ownTitle}</h3>
            <div className="tabs" role="tablist">
              {GAMES.map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={id === game}
                  className={`tab${id === game ? ' on' : ''}`}
                  onClick={() => setGame(id)}
                >
                  {t.games[id]}
                  {state.custom[id] ? ` · ${state.custom[id]!.count}` : ''}
                </button>
              ))}
            </div>
            <p className="small">{meta.format}</p>
            <p className="small muted">
              {t.settings.example} <code>{meta.example}</code>. {t.settings.commentHint}
            </p>
            <textarea
              className="input custom-text"
              rows={7}
              value={draft.text}
              maxLength={60000}
              spellCheck={false}
              aria-label={t.settings.ownLabel(t.games[game])}
              placeholder={meta.example}
              onChange={(e) => setDraft({ text: e.target.value })}
            />
            <div className="mode" role="radiogroup" aria-label={t.settings.mode}>
              <label>
                <input type="radio" name={`mode-${game}`} checked={draft.mode === 'only'} onChange={() => setDraft({ mode: 'only' })} /> {t.settings.only}
                <span className="muted small"> {t.settings.min(MIN_ONLY[game])}</span>
              </label>
              <label>
                <input type="radio" name={`mode-${game}`} checked={draft.mode === 'mix'} onChange={() => setDraft({ mode: 'mix' })} /> {t.settings.mix}
              </label>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-alt btn-small" disabled={busy} onClick={() => void save(draft.text)}>
                {t.settings.save}
              </button>
              <button type="button" className="btn btn-small" disabled={busy || (!saved && !draft.text)} onClick={() => void clear()}>
                {t.settings.clear}
              </button>
              <span className="muted small">{t.settings.lines(lines)}</span>
            </div>
            {note ? (
              <div className={note.kind === 'ok' ? 'note-ok' : 'error'} role={note.kind === 'ok' ? 'status' : 'alert'}>
                <p>{note.text}</p>
                {note.issues ? (
                  <ul className="issues">
                    {note.issues.slice(0, 8).map((i) => (
                      <li key={`${i.line}-${i.message}`}>
                        {t.settings.line(i.line, i.message)}
                      </li>
                    ))}
                    {note.issues.length > 8 ? <li>{t.settings.more(note.issues.length - 8)}</li> : null}
                  </ul>
                ) : null}
              </div>
            ) : saved ? (
              <p className="muted small">
                {meta.now(saved.count, saved.mode === 'mix')}
              </p>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
