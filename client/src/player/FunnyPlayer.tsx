import { useEffect, useState, type KeyboardEvent } from 'react';
import {
  FUNNY_ANSWER_MAX,
  answerLength,
  normalizeAnswerText,
  type FunnyPlayerView,
  type PlayerState,
} from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { request } from '../socket';
import { TimerBar } from '../ui';
import { PhoneScoreboard } from './PhoneScoreboard';

const draftKey = (code: string, round: number) => `veselukha.draft.${code}.${round}`;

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

function clipAnswer(s: string): string {
  const chars = Array.from(s);
  return chars.length > FUNNY_ANSWER_MAX ? chars.slice(0, FUNNY_ANSWER_MAX).join('') : s;
}

function WriteForm({ state, game, timeUp }: { state: PlayerState; game: FunnyPlayerView; timeUp: boolean }) {
  const key = draftKey(state.code, game.index);
  const [text, setText] = useState(() => readDraft(key));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clean = normalizeAnswerText(text);

  // A leftover draft must not reappear in the same round of the next game. A page reload skips this cleanup.
  useEffect(() => () => writeDraft(key, ''), [key]);

  const canSend = clean.length > 0 && !sending && !timeUp && !state.paused;

  const change = (value: string) => {
    const next = clipAnswer(value);
    setText(next);
    writeDraft(key, next);
  };

  const submit = async () => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    const r = await request('game:input', { payload: { type: 'answer', text: clean } });
    if (r.ok) writeDraft(key, '');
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

  return (
    <div className="f-write">
      <textarea
        className="input f-textarea"
        value={text}
        onChange={(e) => change(e.target.value)}
        onKeyDown={onKeyDown}
        rows={4}
        enterKeyHint="send"
        autoComplete="off"
        spellCheck
        placeholder="Ваш ответ"
        aria-label="Ваш ответ"
        disabled={timeUp}
      />
      <p className="f-counter">
        {answerLength(text)}/{FUNNY_ANSWER_MAX}
      </p>
      {error ? <p className="error">{error}</p> : null}
      <button className="btn btn-big" disabled={!canSend} onClick={() => void submit()}>
        Отправить
      </button>
    </div>
  );
}

function VoteForm({ state, game }: { state: PlayerState; game: FunnyPlayerView }) {
  const allowed = game.votesAllowed;
  const [picked, setPicked] = useState<number[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const voted = game.myVotes !== null;
  const chosen = voted ? (game.myVotes as number[]) : picked;

  const toggle = (id: number) => {
    if (voted || sending) return;
    setPicked((cur) => {
      if (allowed === 1) return [id];
      if (cur.includes(id)) return cur.filter((x) => x !== id);
      return cur.length < allowed ? [...cur, id] : cur;
    });
  };

  const submit = async () => {
    if (voted || sending || picked.length === 0) return;
    setSending(true);
    setError(null);
    const r = await request('game:input', { payload: { type: 'vote', ids: picked } });
    if (!r.ok) {
      setError(errorText(r.error));
      setSending(false);
    }
  };

  return (
    <div className="f-vote">
      <div className="f-choices">
        {game.answers.map((a) => {
          const on = chosen.includes(a.id);
          return (
            <button
              key={a.id}
              className={`f-choice${on ? ' chosen' : ''}${a.mine ? ' mine' : ''}`}
              disabled={a.mine || voted || sending || state.paused}
              aria-pressed={on}
              onClick={() => toggle(a.id)}
            >
              <span className="f-choice-text">{a.text}</span>
              {a.mine ? <b className="f-tag">Ваш ответ</b> : null}
            </button>
          );
        })}
      </div>
      <div className="f-sticky">
        {voted ? (
          <p className="hint">Голос принят. Ждём остальных…</p>
        ) : (
          <>
            {error ? <p className="error">{error}</p> : null}
            <p className="f-counter">
              Выбрано {picked.length} из {allowed}
            </p>
            <button className="btn btn-big" disabled={picked.length === 0 || sending || state.paused} onClick={() => void submit()}>
              Проголосовать
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function FunnyPlayer({ state, game }: { state: PlayerState; game: FunnyPlayerView }) {
  const { fraction, ms } = useRemaining(game, state.paused);

  if (game.phase === 'scoreboard' || game.phase === 'final') {
    return <PhoneScoreboard state={state} phase={game.phase} me={game.me} standings={game.standings} />;
  }

  const head = (
    <>
      <p className="label">
        Раунд {game.index} из {game.total}
      </p>
      {game.doubled ? <p className="notice">Последний раунд: очки ×2</p> : null}
    </>
  );

  if (game.phase === 'write') {
    return (
      <div className="phone-quiz">
        {head}
        <TimerBar fraction={fraction} />
        <p className="phone-q f-wrap">{game.prompt}</p>
        {game.myAnswer !== null ? (
          <>
            <p className="label">Вы отправили</p>
            <p className="f-sent f-wrap">{game.myAnswer}</p>
            <p className="hint">Ждём остальных…</p>
          </>
        ) : (
          <>
            {ms <= 0 ? <p className="verdict bad">Не успели</p> : null}
            <WriteForm key={game.index} state={state} game={game} timeUp={ms <= 0} />
          </>
        )}
      </div>
    );
  }

  if (game.phase === 'vote') {
    return (
      <div className="phone-quiz">
        {head}
        <TimerBar fraction={fraction} />
        <p className="phone-q f-wrap">{game.prompt}</p>
        {game.myAnswer === null ? <p className="hint">Вы не успели ответить, но голосовать можно.</p> : null}
        <p className="label">Выберите самый смешной ответ</p>
        <VoteForm key={game.index} state={state} game={game} />
      </div>
    );
  }

  const rev = game.reveal;
  return (
    <div className="phone-quiz">
      {head}
      <p className="phone-q f-wrap">{game.prompt}</p>
      {rev?.nobody ? (
        <p className="verdict">Никто ничего не придумал</p>
      ) : rev?.mine ? (
        <>
          <p className={`verdict ${rev.mine.top ? 'ok' : ''}`}>{rev.mine.top ? 'Лучший ответ!' : 'Ваш ответ'}</p>
          <p className="f-sent f-wrap">{rev.mine.text}</p>
          <p className="hint">Голосов: {rev.mine.votes}</p>
          <p className="big-gain">+{rev.gained}</p>
        </>
      ) : (
        <>
          <p className="verdict bad">Не успели</p>
          <p className="big-gain">+0</p>
        </>
      )}
      <p className="hint">
        У вас {game.me.score} очков, место {game.me.place}
      </p>
    </div>
  );
}
