import { useState } from 'react';
import { CHAIN_TEXT_MAX, type ChainPlayerView, type PlayerState } from '../../../shared/protocol';
import { DrawingBoard } from '../DrawingSvg';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';
import { Chip, TimerBar } from '../ui';
import { DrawPad } from './DrawPad';
import { PhoneScoreboard } from './PhoneScoreboard';
import { TextForm } from './TextForm';

function DrawStep({ state, game }: { state: PlayerState; game: ChainPlayerView }) {
  const t = useT();
  const source = game.source;
  return (
    <DrawPad
      paused={state.paused}
      game={game}
      stamp={{ step: game.index }}
      dropOnUnmount
      className={source?.kind === 'drawing' ? 'c-draw-redraw' : 'c-draw-text'}
      header={
        source?.kind === 'drawing' ? (
          <div className="c-redraw">
            <span className="d-hint">{t.chain.redraw}</span>
            <DrawingBoard strokes={source.strokes} />
          </div>
        ) : (
          <div className="d-myword">
            <span className="d-hint">{t.chain.drawThis}</span>
            <strong>{source?.text}</strong>
          </div>
        )
      }
    />
  );
}

function WriteStep({ state, game }: { state: PlayerState; game: ChainPlayerView }) {
  const t = useT();
  const { fraction, ms } = useRemaining(game, state.paused);
  const source = game.source;
  const task = !source ? t.chain.ideas : source.kind === 'drawing' ? t.chain.describe : t.chain.retell;

  return (
    <div className="phone-quiz">
      <p className="label">{t.chain.step(game.index, game.total)}</p>
      <TimerBar fraction={fraction} />
      <p className="phone-q">{task}</p>
      {source?.kind === 'drawing' ? (
        <div className="c-source">
          <DrawingBoard strokes={source.strokes} />
        </div>
      ) : null}
      {source?.kind === 'text' ? <p className="f-sent f-wrap c-source-text">{source.text}</p> : null}
      {game.myText !== null ? (
        <>
          <p className="label">{t.chain.youSent}</p>
          <p className="f-sent f-wrap">{game.myText}</p>
          <p className="hint">{t.common.waitOthers}</p>
        </>
      ) : (
        <>
          {ms <= 0 ? <p className="verdict bad">{t.chain.tooLate}</p> : null}
          <TextForm
            storageKey={`veselukha.draft.${state.code}.chain.${game.index}`}
            max={CHAIN_TEXT_MAX}
            placeholder={t.chain.phrase}
            rows={2}
            suggestions={game.ideas}
            timeUp={ms <= 0}
            paused={state.paused}
            onSubmit={(text) => request('game:input', { payload: { type: 'text', step: game.index, text } })}
            sticky
          />
        </>
      )}
    </div>
  );
}

/** What has appeared of the chain on the screen, with a like button on each entry. */
function ShowList({ state, game }: { state: PlayerState; game: ChainPlayerView }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const byId = new Map(state.players.map((p) => [p.id, p]));
  const chain = game.chain!;

  const like = async (entry: number) => {
    const r = await request('game:input', { payload: { type: 'like', entry } });
    // A double tap is not worth a message: the heart is already pressed.
    setError(r.ok || r.error === 'already_answered' ? null : errorText(r.error));
  };

  return (
    <div className="phone-quiz">
      <p className="label">{t.chain.chainOf(game.index, game.total)}</p>
      <p className="phone-q">{t.chain.likesLeft(game.likesLeft)}</p>
      <p className="hint">{t.chain.watch}</p>
      {/* Entries are only ever added at the bottom, so a button never moves from under the finger. */}
      <ol className="c-phone-list">
        {chain.entries.map((e, i) => {
          const author = byId.get(e.authorId);
          return (
            <li key={i} className="c-phone-entry">
              <div className="c-phone-body">
                {author ? <Chip player={{ name: author.name, color: author.color }} /> : null}
                <span className={e.kind === 'text' ? 'c-phone-text' : 'c-dim'}>
                  {e.kind === 'text' ? e.text : e.kind === 'drawing' ? t.common.drawing : t.chain.missed}
                  {e.auto ? ` · ${t.chain.auto}` : ''}
                </span>
              </div>
              {e.mine ? (
                <span className="c-dim">{t.chain.yours}</span>
              ) : e.kind !== 'missed' && !e.auto ? (
                <button
                  type="button"
                  className="c-like"
                  aria-label={t.chain.like}
                  aria-pressed={e.liked}
                  disabled={e.liked || state.paused || game.likesLeft <= 0}
                  onClick={() => void like(i)}
                >
                  ❤
                </button>
              ) : null}
            </li>
          );
        })}
      </ol>
      {error ? <p className="error">{error}</p> : null}
      {chain.works ? <p className="notice">{t.chain.works}</p> : null}
    </div>
  );
}

export function ChainPlayer({ state, game }: { state: PlayerState; game: ChainPlayerView }) {
  const t = useT();
  // Keyed by step: a new step starts with an empty field and an empty sheet and op queue.
  if (game.phase === 'draw') return <DrawStep key={game.index} state={state} game={game} />;
  if (game.phase === 'write') return <WriteStep key={game.index} state={state} game={game} />;
  if (game.phase === 'show' && game.chain) return <ShowList key={game.index} state={state} game={game} />;
  return (
    <>
      {game.nothing ? <p className="notice">{t.chain.nothing}</p> : null}
      <PhoneScoreboard state={state} phase="final" me={game.me} standings={game.standings} />
    </>
  );
}
