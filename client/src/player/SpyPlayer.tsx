import { useState, type ReactNode } from 'react';
import { SPY_HINT_MAX, type PlayerState, type SpyPlayerView } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';
import { TimerBar } from '../ui';
import { PhoneScoreboard } from './PhoneScoreboard';
import { TextForm } from './TextForm';

/**
 * The secret on the phone. Neighbours peek, so it can be hidden, and the impostor's card has exactly the same
 * size and layout as everyone else's.
 */
function SecretCard({ game, hidden, onToggle }: { game: SpyPlayerView; hidden: boolean; onToggle: () => void }) {
  const t = useT();
  return (
    <button type="button" className="spy-card" aria-pressed={hidden} onClick={onToggle}>
      {hidden ? (
        <span className="spy-secret">• • •</span>
      ) : (
        <>
          <span className="spy-secret">{game.impostor ? t.spy.youAre : game.word}</span>
          <span className="spy-note">{game.impostor ? t.spy.impostorNote : t.spy.knowerNote}</span>
        </>
      )}
      <span className="spy-toggle">{hidden ? t.spy.tapShow : t.spy.tapHide}</span>
    </button>
  );
}

/** Pick one of the choices and confirm; used to vote and, by the caught impostor, to guess. */
function PickForm<T extends string | number>({
  choices,
  sent,
  locked,
  button,
  done,
  payload,
}: {
  choices: { value: T; label: ReactNode }[];
  /** What the server has already accepted. */
  sent: T | null;
  locked: boolean;
  button: string;
  done: string;
  payload: (value: T) => object;
}) {
  const [picked, setPicked] = useState<T | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = sent ?? picked;
  const off = sent !== null || sending || locked;

  const submit = async () => {
    if (off || picked === null) return;
    setSending(true);
    setError(null);
    const r = await request('game:input', { payload: payload(picked) });
    if (!r.ok) {
      setError(errorText(r.error));
      setSending(false);
    }
  };

  return (
    <div className="f-vote">
      <div className="f-choices">
        {choices.map((c) => (
          <button
            key={c.value}
            type="button"
            className={`f-choice spy-choice${chosen === c.value ? ' chosen' : ''}`}
            disabled={off}
            aria-pressed={chosen === c.value}
            onClick={() => setPicked(c.value)}
          >
            {c.label}
          </button>
        ))}
      </div>
      <div className="f-sticky">
        {sent !== null ? (
          <p className="hint">{done}</p>
        ) : (
          <>
            {error ? <p className="error">{error}</p> : null}
            <button className="btn btn-big" disabled={picked === null || off} onClick={() => void submit()}>
              {button}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function SpyPlayer({ state, game }: { state: PlayerState; game: SpyPlayerView }) {
  const t = useT();
  const { fraction, ms } = useRemaining(game, state.paused);
  const [hidden, setHidden] = useState(false);
  const byId = new Map(state.players.map((p) => [p.id, p]));
  const nameOf = (id: string) => byId.get(id)?.name ?? '';
  const hintsOf = (id: string) =>
    (game.hints.find((h) => h.playerId === id)?.texts ?? []).map((x) => x ?? `— ${t.spy.silent}`).join(' · ');

  if (game.phase === 'scoreboard' || game.phase === 'final') {
    return <PhoneScoreboard state={state} phase={game.phase} me={game.me} standings={game.standings} />;
  }

  const head = (
    <>
      <p className="label">{t.common.round(game.index, game.total)}</p>
      <p className="phone-q f-wrap">{t.spy.category(game.category ?? '')}</p>
    </>
  );
  const card = <SecretCard game={game} hidden={hidden} onToggle={() => setHidden((v) => !v)} />;
  const hintList = game.hints.length ? (
    <ul className="spy-hints">
      {game.hints.map((h) => (
        <li key={h.playerId}>
          <b>{nameOf(h.playerId)}</b>
          <span>{hintsOf(h.playerId)}</span>
        </li>
      ))}
    </ul>
  ) : null;

  if (game.phase === 'clue1' || game.phase === 'clue2') {
    const circle = game.phase === 'clue1' ? 1 : 2;
    return (
      <div className="phone-quiz">
        {head}
        <TimerBar fraction={fraction} />
        {card}
        <p className="label">{t.spy.circle(circle)}</p>
        {game.myHint !== null ? (
          <>
            <p className="label">{t.spy.youSent}</p>
            <p className="f-sent f-wrap">{game.myHint}</p>
            <p className="hint">{t.common.waitOthers}</p>
          </>
        ) : (
          <>
            {ms <= 0 ? <p className="verdict bad">{t.spy.tooLate}</p> : null}
            <TextForm
              key={`${game.index}.${circle}`}
              storageKey={`veselukha.draft.${state.code}.spy.${game.index}.${circle}`}
              max={SPY_HINT_MAX}
              placeholder={t.spy.yourHint}
              rows={2}
              timeUp={ms <= 0}
              paused={state.paused}
              onSubmit={(text) => request('game:input', { payload: { type: 'hint', text } })}
              sticky
            />
          </>
        )}
        {hintList}
      </div>
    );
  }

  if (game.phase === 'vote') {
    return (
      <div className="phone-quiz">
        {head}
        <TimerBar fraction={fraction} />
        {card}
        <p className="label">{t.spy.pick}</p>
        <PickForm
          key={`vote.${game.index}`}
          choices={state.players
            .filter((p) => p.id !== state.you.id)
            .map((p) => ({
              value: p.id,
              label: (
                <>
                  <span className="spy-name">
                    <i className="dot" style={{ background: p.color }} /> {p.name}
                  </span>
                  <span className="spy-said">{hintsOf(p.id)}</span>
                </>
              ),
            }))}
          sent={game.myVote}
          locked={ms <= 0 || state.paused}
          button={t.spy.vote}
          done={t.spy.voteAccepted}
          payload={(playerId) => ({ type: 'vote', playerId })}
        />
      </div>
    );
  }

  if (game.phase === 'guess' && game.guess) {
    return (
      <div className="phone-quiz">
        {head}
        <TimerBar fraction={fraction} />
        {game.guess.options ? (
          <>
            <p className="verdict">{t.spy.guessPick}</p>
            <PickForm
              key={`guess.${game.index}`}
              choices={game.guess.options.map((word, i) => ({ value: i, label: <span className="f-choice-text">{word}</span> }))}
              sent={null}
              locked={ms <= 0 || state.paused}
              button={t.spy.guess}
              done=""
              payload={(index) => ({ type: 'guess', index })}
            />
          </>
        ) : (
          <>
            {card}
            <p className="verdict f-wrap">{t.spy.guessWait(nameOf(game.guess.impostorId))}</p>
          </>
        )}
      </div>
    );
  }

  const rev = game.reveal;
  if (!rev) return <div className="phone-quiz">{head}</div>;
  const me = rev.impostorId === state.you.id;
  return (
    <div className="phone-quiz">
      {head}
      <p className="verdict f-wrap">{rev.word}</p>
      <p className="phone-q f-wrap">{me ? t.spy.youWere : t.spy.was(nameOf(rev.impostorId))}</p>
      <p className="hint">{t.spy.outcome[rev.outcome]}</p>
      {game.myVote !== null ? <p className="hint f-wrap">{t.spy.yourVote(nameOf(game.myVote))}</p> : null}
      <p className="big-gain">+{rev.gained}</p>
      <p className="hint">{t.common.youHave(game.me.score, game.me.place)}</p>
    </div>
  );
}
