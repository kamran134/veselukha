import { useEffect, useState, type KeyboardEvent } from 'react';
import { answerLength, normalizeAnswerText } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useT } from '../i18n';

function readDraft(key: string): string {
  try {
    return sessionStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function writeDraft(key: string, value: string): void {
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {
    // Storage may be unavailable (private mode); the draft just won't survive a reload.
  }
}

/**
 * One line of text sent once, shared by the games where players write. The draft survives a reload under
 * `storageKey`; a refused text stays in the field so that it can be fixed. Give it a React `key` per round.
 */
export function TextForm({
  storageKey,
  max,
  placeholder,
  timeUp,
  paused,
  onSubmit,
  rows = 4,
  sticky = false,
  suggestions,
}: {
  storageKey: string;
  max: number;
  placeholder: string;
  timeUp: boolean;
  paused: boolean;
  onSubmit: (text: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  rows?: number;
  /** Keeps the button on screen when the content above is long. */
  sticky?: boolean;
  /** Ready texts; a tap copies one into the field. */
  suggestions?: string[];
}) {
  const t = useT();
  const [text, setText] = useState(() => readDraft(storageKey));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clean = normalizeAnswerText(text);

  // A leftover draft must not reappear in the same round of the next game. A page reload skips this cleanup.
  useEffect(() => () => writeDraft(storageKey, ''), [storageKey]);

  const canSend = clean.length > 0 && !sending && !timeUp && !paused;

  const change = (value: string) => {
    const chars = Array.from(value);
    const next = chars.length > max ? chars.slice(0, max).join('') : value;
    setText(next);
    writeDraft(storageKey, next);
  };

  const submit = async () => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    const r = await onSubmit(clean);
    if (r.ok) writeDraft(storageKey, '');
    else {
      setError(errorText(r.error));
      setSending(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  const button = (
    <button className="btn btn-big" disabled={!canSend} onClick={() => void submit()}>
      {t.common.send}
    </button>
  );

  return (
    <div className="f-write">
      {suggestions?.map((s) => (
        <button key={s} type="button" className="c-idea" disabled={timeUp} onClick={() => change(s)}>
          {s}
        </button>
      ))}
      <textarea
        className={`input f-textarea${rows < 4 ? ' f-short' : ''}`}
        value={text}
        onChange={(e) => change(e.target.value)}
        onKeyDown={onKeyDown}
        rows={rows}
        enterKeyHint="send"
        autoComplete="off"
        spellCheck
        placeholder={placeholder}
        aria-label={placeholder}
        disabled={timeUp}
      />
      <p className="f-counter">
        {answerLength(text)}/{max}
      </p>
      {error ? <p className="error">{error}</p> : null}
      {sticky ? <div className="f-sticky">{button}</div> : button}
    </div>
  );
}
