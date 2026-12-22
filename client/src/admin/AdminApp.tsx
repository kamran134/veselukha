import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { GAME_TEXT } from '../../../shared/i18n';
import { CONTENT_KINDS } from '../../../shared/protocol';
import { ApiError, api, errorMessage } from './api';
import { BackgroundsTab } from './BackgroundsTab';
import { ContentEditor, type ContentKind, type ContentSet } from './ContentEditor';
import { HistoryTab } from './HistoryTab';
import './admin.css';

type Phase = 'loading' | 'disabled' | 'login' | 'ready' | 'offline';
type Tab = ContentKind | 'backgrounds' | 'history';

const SETS: ContentSet[] = [...CONTENT_KINDS, ...CONTENT_KINDS.map((k) => `${k}.az` as const)];
const isContent = (tab: Tab): boolean => (CONTENT_KINDS as readonly string[]).includes(tab);

const TABS: { id: Tab; title: string }[] = [
  ...CONTENT_KINDS.map((id) => ({ id, title: GAME_TEXT.ru[id].title })),
  { id: 'backgrounds', title: 'Фоны' },
  { id: 'history', title: 'История' },
];

export function AdminApp() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [tab, setTab] = useState<Tab>('quiz');
  const [lang, setLang] = useState<'ru' | 'az'>('ru');
  const dirtySets = useRef(new Set<ContentSet>());

  const check = useCallback(async () => {
    try {
      await api('GET', '/session');
      setPhase('ready');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'admin_disabled') setPhase('disabled');
      else if (err instanceof ApiError && err.status === 401) setPhase('login');
      else setPhase('offline');
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  // A browser warning before leaving the page with unsaved edits.
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (dirtySets.current.size > 0) e.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, []);

  const onDirty = useCallback((set: ContentSet, dirty: boolean) => {
    if (dirty) dirtySets.current.add(set);
    else dirtySets.current.delete(set);
  }, []);

  const logout = async () => {
    if (dirtySets.current.size > 0 && !window.confirm('Есть несохранённые правки. Выйти без сохранения?')) return;
    dirtySets.current.clear();
    try {
      await api('POST', '/logout');
    } catch {
      /* the cookie expires on its own */
    }
    setPhase('login');
  };

  return (
    <main className="admin">
      <header className="admin-head">
        <h1 className="logo">Веселуха · админка</h1>
        {phase === 'ready' ? (
          <button type="button" className="btn btn-plain btn-small" onClick={() => void logout()}>
            Выйти
          </button>
        ) : null}
      </header>

      {phase === 'loading' ? <p className="muted">Загрузка…</p> : null}
      {phase === 'disabled' ? <p className="card">Админка выключена: задайте ADMIN_PASSWORD</p> : null}
      {phase === 'offline' ? (
        <div className="card">
          <p className="error">Нет связи с сервером.</p>
          <button type="button" className="btn btn-small" onClick={() => void check()}>
            Повторить
          </button>
        </div>
      ) : null}
      {phase === 'login' ? <Login onDone={() => setPhase('ready')} /> : null}
      {phase === 'ready' ? (
        <>
          <div className="tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`tab${tab === t.id ? ' on' : ''}`} onClick={() => setTab(t.id)}>
                {t.title}
              </button>
            ))}
          </div>
          {isContent(tab) ? (
            <div className="tabs" role="group" aria-label="Язык набора">
              {(['ru', 'az'] as const).map((l) => (
                <button key={l} type="button" aria-pressed={lang === l} className={`tab${lang === l ? ' on' : ''}`} onClick={() => setLang(l)}>
                  {l === 'ru' ? 'Русский' : 'Азербайджанский'}
                </button>
              ))}
            </div>
          ) : null}
          {/* All editors stay mounted, so unsaved edits survive a switch of tabs. */}
          {SETS.map((s) => (
            <div key={s} hidden={s !== (lang === 'ru' ? tab : `${tab}.az`)}>
              <ContentEditor set={s} onDirty={onDirty} />
            </div>
          ))}
          {tab === 'backgrounds' ? <BackgroundsTab /> : null}
          {tab === 'history' ? <HistoryTab /> : null}
        </>
      ) : null}
    </main>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('POST', '/login', { password });
      setPassword('');
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card login" onSubmit={(e) => void submit(e)}>
      <label className="field">
        Пароль
        <input className="input" type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      <button type="submit" className="btn" disabled={busy || password.length === 0}>
        Войти
      </button>
    </form>
  );
}
