import { useEffect, useRef, useState } from 'react';
import type { RecordsResponse } from '../../../shared/protocol';
import { useT } from '../i18n';
import { fetchRecords, formatDate, type RecordGame } from './records';

const COLUMNS: RecordGame[] = ['quiz', 'funny', 'draw'];

/** Top 10 of all time for every game. Opened from the lobby. */
export function RecordsModal({ onClose }: { onClose: () => void }) {
  const t = useT();
  const dialog = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(document.activeElement);
  const [data, setData] = useState<RecordsResponse | null | undefined>(undefined);

  useEffect(() => {
    dialog.current?.focus();
    const back = opener.current;
    let alive = true;
    void fetchRecords().then((r) => alive && setData(r));
    return () => {
      alive = false;
      if (back instanceof HTMLElement) back.focus();
    };
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
    }
  };

  return (
    <div className="overlay settings-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="records-title" tabIndex={-1} ref={dialog} onKeyDown={onKeyDown}>
        <header className="modal-head">
          <h2 id="records-title">{t.records.title}</h2>
          <button type="button" className="btn btn-small" onClick={onClose}>
            {t.common.close}
          </button>
        </header>
        {data === undefined ? <p className="muted">{t.common.loading}</p> : null}
        {data === null ? <p className="error">{t.records.failed}</p> : null}
        {data && !data.enabled ? <p className="muted">{t.records.disabled}</p> : null}
        {data?.enabled ? (
          <div className="records-cols">
            {COLUMNS.map((id) => {
              const top = data.games[id].top;
              return (
                <section key={id} className="modal-col">
                  <h3>{t.games[id]}</h3>
                  {top.length === 0 ? (
                    <p className="muted">{t.records.empty}</p>
                  ) : (
                    <ol className="records">
                      {top.map((e, i) => (
                        <li key={`${i}-${e.name}-${e.date}`}>
                          <span className="rec-place">{i + 1}</span>
                          <span className="rec-name">
                            <i className="dot" style={{ background: e.color }} />
                            {e.name}
                          </span>
                          <b className="rec-score">{e.score}</b>
                          <span className="rec-date muted">{formatDate(e.date)}</span>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}
