import { useCallback, useEffect, useState } from 'react';
import { GAME_IDS, GAME_TEXT } from '../../../shared/i18n';
import { api, errorMessage } from './api';

interface GameRow {
  id: number;
  game: string;
  roomCode: string;
  finishedAt: string;
  playerCount: number;
  own: boolean;
  results: { place: number; name: string; color: string; score: number }[];
}

interface Page {
  enabled: boolean;
  items: GameRow[];
  hasMore: boolean;
}

const TITLES: Record<string, string> = Object.fromEntries(GAME_IDS.map((id) => [id, GAME_TEXT.ru[id].title]));
const PAGE = 50;

function when(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function HistoryTab() {
  const [items, setItems] = useState<GameRow[] | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const load = useCallback(async (before?: number) => {
    setBusy(true);
    try {
      const page = await api<Page>('GET', `/history?limit=${PAGE}${before ? `&before=${before}` : ''}`);
      setEnabled(page.enabled);
      setHasMore(page.hasMore);
      setItems((prev) => (before && prev ? [...prev, ...page.items] : page.items));
    } catch (err) {
      setItems((prev) => prev ?? []);
      setMessage({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (g: GameRow) => {
    if (!window.confirm(`Удалить игру «${TITLES[g.game] ?? g.game}» от ${when(g.finishedAt)} из истории и рекордов?`)) return;
    try {
      await api('DELETE', `/history/${g.id}`);
      setItems((prev) => prev?.filter((x) => x.id !== g.id) ?? prev);
      setMessage({ kind: 'ok', text: 'Игра удалена.' });
    } catch (err) {
      setMessage({ kind: 'error', text: errorMessage(err) });
    }
  };

  if (items === null) return <p className="muted">Загрузка…</p>;
  if (!enabled) return <p className="card">История игр не ведётся: сервер запущен без базы данных.</p>;

  return (
    <div className="editor">
      {message ? (
        <p className={message.kind === 'ok' ? 'note-ok' : 'error'} role={message.kind === 'ok' ? 'status' : 'alert'}>
          {message.text}
        </p>
      ) : null}
      {items.length === 0 ? <p className="muted">Пока нет сыгранных игр.</p> : null}
      <ul className="rows">
        {items.map((g) => (
          <li key={g.id} className="history-row">
            <div className="history-main">
              <b>{TITLES[g.game] ?? g.game}</b>
              <span className="muted">
                {when(g.finishedAt)} · комната {g.roomCode} · игроков: {g.playerCount}
                {g.own ? ' · свои вопросы' : ''}
              </span>
              <span className="history-players">
                {g.results.map((r) => (
                  <span key={r.name} className="history-player">
                    <i className="dot" style={{ background: r.color }} />
                    {r.place}. {r.name} — {r.score}
                  </span>
                ))}
              </span>
            </div>
            <button type="button" className="btn btn-plain btn-small" onClick={() => void remove(g)}>
              Удалить
            </button>
          </li>
        ))}
      </ul>
      {hasMore ? (
        <button type="button" className="btn btn-small" disabled={busy} onClick={() => void load(items[items.length - 1]?.id)}>
          Ещё
        </button>
      ) : null}
    </div>
  );
}
