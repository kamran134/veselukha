import { useRef, useState, type FormEvent } from 'react';
import { DRAW_GUESS_MAX, type DrawPlayerView, type PlayerState } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';
import { TimerBar, letterCount } from '../ui';
import { DrawPad } from './DrawPad';
import { PhoneScoreboard } from './PhoneScoreboard';

function DrawSheet({ state, game }: { state: PlayerState; game: DrawPlayerView }) {
  const t = useT();
  const swap = async (note: (text: string) => void) => {
    const r = await request('game:input', { payload: { type: 'swap' } });
    if (!r.ok) note(errorText(r.error));
  };

  return (
    <DrawPad
      paused={state.paused}
      game={game}
      header={
        <div className="d-myword">
          <span className="d-hint">{t.draw.drawThis}</span>
          <strong>{game.myWord}</strong>
        </div>
      }
      extra={({ touched, blocked, note }) =>
        game.canSwap && !touched && !blocked ? (
          <button type="button" className="btn btn-alt d-swap" onClick={() => void swap(note)}>
            {t.draw.otherWord}
          </button>
        ) : null
      }
    />
  );
}

function GuessForm({ game }: { game: DrawPlayerView }) {
  const t = useT();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const { ms } = useRemaining(game, false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value) return;
    input.current?.focus();
    const r = await request('game:input', { payload: { type: 'guess', text: value } });
    if (r.ok) {
      setText('');
      setError(null);
    } else setError(errorText(r.error));
    input.current?.focus();
  };

  const result = game.lastResult;

  return (
    <div className="phone-quiz">
      <div className="d-top">
        <div className="d-pattern d-pattern-phone" aria-label={t.draw.word}>
          {game.pattern}
          <span className="d-hint"> {t.draw.lettersShort(letterCount(game.pattern))}</span>
        </div>
        <span className="seconds d-seconds">{Math.ceil(ms / 1000)}</span>
      </div>
      <TimerBar fraction={game.durationMs > 0 ? Math.min(1, ms / game.durationMs) : 0} />
      {game.solved ? (
        <>
          <p className="verdict ok">{t.draw.youGuessed(result?.points ?? 0)}</p>
          <p className="hint">{t.common.waitOthers}</p>
        </>
      ) : (
        <form className="d-guess" onSubmit={(e) => void submit(e)}>
          <input
            ref={input}
            className="input"
            value={text}
            onChange={(e) => setText(e.target.value.slice(0, DRAW_GUESS_MAX))}
            maxLength={DRAW_GUESS_MAX}
            autoFocus
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="send"
            placeholder={t.draw.guessPlaceholder}
          />
          <button className="btn btn-big" type="submit" disabled={text.trim().length === 0}>
            {t.common.send}
          </button>
        </form>
      )}
      {!game.solved && result ? (
        <p key={result.n} className={`verdict ${result.kind === 'close' ? 'd-almost' : 'bad'}`}>
          {result.kind === 'close' ? t.draw.close : t.draw.wrong}
        </p>
      ) : null}
      {error ? <p className="error">{error}</p> : null}
    </div>
  );
}

export function DrawPlayer({ state, game }: { state: PlayerState; game: DrawPlayerView }) {
  const t = useT();
  if (game.phase === 'draw') return <DrawSheet state={state} game={game} />;

  if (game.phase === 'guess') {
    if (game.isArtist)
      return (
        <div className="phone-quiz">
          <p className="label">{t.draw.yours}</p>
          <h2 className="d-word-phone">{game.myWord}</h2>
          <p className="verdict">{t.draw.keepQuiet}</p>
        </div>
      );
    return <GuessForm key={game.index} game={game} />;
  }

  if (game.phase === 'reveal' && game.reveal) {
    const r = game.reveal;
    return (
      <div className="phone-quiz">
        <p className="label">{t.draw.itWas}</p>
        <h2 className="d-word-phone">{r.word}</h2>
        {r.gained > 0 ? <p className="big-gain">+{r.gained}</p> : <p className="verdict bad">{game.isArtist ? t.draw.nobodyGuessed : t.draw.notGuessed}</p>}
        <p className="hint">
          {t.common.yourPlace(game.me.place, game.me.score)}
        </p>
      </div>
    );
  }

  if (game.phase === 'final')
    return (
      <>
        {game.noDrawings ? <p className="notice">{t.draw.noDrawingsPhone}</p> : null}
        <PhoneScoreboard state={state} phase="final" me={game.me} standings={game.standings} />
      </>
    );

  return null;
}
