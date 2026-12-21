import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from './api';

interface Item {
  id: string;
  name: string;
  url: string;
}

const TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_BYTES = 3 * 1024 * 1024;

export function BackgroundsTab() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      setItems((await api<{ items: Item[] }>('GET', '/backgrounds')).items);
    } catch (err) {
      setItems([]);
      setMessage({ kind: 'error', text: errorMessage(err) });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const upload = async () => {
    const f = file.current?.files?.[0];
    if (!f) return setMessage({ kind: 'error', text: 'Выберите файл.' });
    if (!TYPES.includes(f.type)) return setMessage({ kind: 'error', text: 'Нужен файл PNG, JPEG или WebP.' });
    if (f.size > MAX_BYTES) return setMessage({ kind: 'error', text: 'Файл слишком большой (не больше 3 МБ).' });
    setBusy(true);
    try {
      await api('POST', `/backgrounds?name=${encodeURIComponent(name.trim().slice(0, 40) || f.name.replace(/\.[^.]+$/, '').slice(0, 40))}`, undefined, { data: f, type: f.type });
      setName('');
      if (file.current) file.current.value = '';
      await load();
      setMessage({ kind: 'ok', text: 'Картинка добавлена. Ведущий выбирает её в настройках комнаты.' });
    } catch (err) {
      setMessage({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (item: Item) => {
    if (!window.confirm(`Удалить «${item.name}»? Комнаты, где она выбрана, вернутся к обычному фону.`)) return;
    try {
      await api('DELETE', `/backgrounds/${item.id}`);
      await load();
      setMessage({ kind: 'ok', text: 'Картинка удалена.' });
    } catch (err) {
      setMessage({ kind: 'error', text: errorMessage(err) });
    }
  };

  return (
    <div className="editor">
      <div className="toolbar upload">
        <input className="input" aria-label="Название" placeholder="Название (до 40 символов)" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
        <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" aria-label="Файл картинки" />
        <button type="button" className="btn btn-alt btn-small" disabled={busy} onClick={() => void upload()}>
          Загрузить
        </button>
      </div>
      <p className="small muted">PNG, JPEG или WebP, до 3 МБ, не больше 30 картинок. Лучше горизонтальные, 1920×1080.</p>
      {message ? (
        <p className={message.kind === 'ok' ? 'note-ok' : 'error'} role={message.kind === 'ok' ? 'status' : 'alert'}>
          {message.text}
        </p>
      ) : null}
      {items === null ? <p className="muted">Загрузка…</p> : null}
      {items?.length === 0 ? <p className="muted">Пока нет своих картинок.</p> : null}
      <ul className="thumbs">
        {items?.map((b) => (
          <li key={b.id} className="thumb">
            <img src={b.url} alt={b.name} loading="lazy" />
            <span className="thumb-name">{b.name}</span>
            <button type="button" className="btn btn-plain btn-small" onClick={() => void remove(b)}>
              Удалить
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
