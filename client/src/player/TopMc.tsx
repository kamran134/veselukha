import { useRef, useState } from 'react';
import { TOP_STRIKES, type PlayerState, type TopInput, type TopMcView, type TopPlayerView, type TopTeamId } from '../../../shared/protocol';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';

const TEAMS: TopTeamId[] = [0, 1];

type WithoutRev<T> = T extends unknown ? Omit<T, 'rev'> : never;
type Action = WithoutRev<Exclude<TopInput, { type: 'buzz' | 'takeMc' }>>;
type Send = (action: Action) => void;

/** Sends the MC's actions: one at a time, with the revision of the state on the screen. */
function useSend(rev: number): { send: Send; busy: boolean; error: string | null } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const send: Send = (action) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    const payload = action.type === 'pick' ? action : { ...action, rev };
    void request('game:input', { payload }).then((r) => {
      lock.current = false;
      setBusy(false);
      // `wrong_phase`: the phone just showed an old state.
      if (!r.ok && r.error !== 'wrong_phase') setError(errorText(r.error));
    });
  };
  return { send, busy, error };
}

interface Props {
  state: PlayerState;
  game: TopPlayerView;
  mc: TopMcView;
  send: Send;
  off: boolean;
  nameOf: (id: string) => string;
}

function Setup({ game, send, off, nameOf }: Props) {
  const t = useT();
  const [picked, setPicked] = useState<string | null>(null);
  const short = game.teams.some((team) => team.players.length < 2);
  return (
    <>
      {TEAMS.map((team) => (
        <section key={team} className={`t-mc-team t-team-${team}`}>
          <h3>{t.top.team(team)}</h3>
          {game.teams[team].players.map((id) => (
            <div key={id}>
              <button type="button" className="t-mc-player" aria-expanded={picked === id} onClick={() => setPicked(picked === id ? null : id)}>
                {nameOf(id)}
              </button>
              {picked === id ? (
                <div className="t-two">
                  <button type="button" className="btn btn-small" disabled={off} onClick={() => send({ type: 'move', playerId: id })}>
                    {t.top.toOther}
                  </button>
                  <button type="button" className="btn btn-small btn-alt" disabled={off} onClick={() => send({ type: 'giveMc', playerId: id })}>
                    {t.top.makeMc}
                  </button>
                </div>
              ) : null}
            </div>
          ))}
        </section>
      ))}
      <button type="button" className="btn btn-plain" disabled={off} onClick={() => send({ type: 'shuffle' })}>
        {t.top.shuffle}
      </button>
      {short ? <p className="hint">{t.top.needTwo}</p> : null}
      <button type="button" className="btn btn-big" disabled={off || short} onClick={() => send({ type: 'next' })}>
        {t.top.startGame}
      </button>
    </>
  );
}

function Undo({ mc, send, off }: Pick<Props, 'mc' | 'send' | 'off'>) {
  const t = useT();
  return (
    <button type="button" className="btn btn-plain btn-small" disabled={off || !mc.canUndo} onClick={() => send({ type: 'undo' })}>
      {t.top.undo}
    </button>
  );
}

/** Rounds 1-4: the question, the six answers and the buttons under them. */
function BoardRemote({ state, game, mc, send, off, nameOf }: Props) {
  const t = useT();
  const { ms } = useRemaining(game, state.paused);
  const { phase } = game;
  const judging = game.active !== null && ['faceoff', 'play', 'steal', 'reverse'].includes(phase);
  const next =
    (phase === 'faceoff' && !game.buzzOpen && game.active === null) || phase === 'ready'
      ? t.top.showQuestion
      : phase === 'confer'
        ? t.top.ready
        : phase === 'roundEnd'
          ? t.top.next
          : null;

  const who =
    phase === 'faceoff' && game.buzzOpen
      ? t.top.waitBuzz
      : phase === 'faceoff' && game.active === null && game.pair
        ? t.top.atButton(nameOf(game.pair[0]), nameOf(game.pair[1]))
        : phase === 'steal' && game.active !== null
          ? t.top.stealing(t.top.team(game.active))
          : phase === 'reverse' && game.active !== null
            ? t.top.reverseHint(t.top.team(game.active))
            : game.answererId
              ? t.top.answers(`${nameOf(game.answererId)} (${t.top.letter(game.active ?? 0)})`)
              : phase === 'confer'
                ? `${t.top.allConfer}: ${Math.ceil(ms / 1000)}`
                : phase === 'roundEnd' && game.award
                  ? t.top.takes(t.top.team(game.award.team), game.award.points)
                  : t.top.rounds[game.round];

  return (
    <>
      <div className="t-mc-status">
        <b>{who}</b>
        {game.round !== 'reverse' ? (
          <span>
            {t.top.bank}: {game.bank} · ✕ {game.strikes}/{TOP_STRIKES}
          </span>
        ) : null}
      </div>
      <p className="t-mc-q">{mc.question}</p>
      <div className="t-mc-answers">
        {mc.answers.map((a, line) => (
          <button
            key={line}
            type="button"
            className={`t-mc-answer${a.open ? ' t-open' : ''}`}
            disabled={off || a.open || !judging}
            onClick={() => send({ type: 'open', line })}
          >
            <span>{a.text}</span>
            <b>{a.points}</b>
          </button>
        ))}
      </div>
      {phase === 'faceoff' && game.buzzOpen && game.pair ? (
        <>
          <p className="hint">{t.top.buzzFallback}</p>
          <div className="t-two">
            {game.pair.map((id) => (
              <button key={id} type="button" className="btn btn-plain btn-small" disabled={off} onClick={() => send({ type: 'buzzFor', playerId: id })}>
                {nameOf(id)}
              </button>
            ))}
          </div>
        </>
      ) : null}
      <div className="f-sticky">
        {phase !== 'roundEnd' && phase !== 'ready' && phase !== 'confer' ? (
          <button type="button" className="btn t-mc-miss" disabled={off || !judging} onClick={() => send({ type: 'miss' })}>
            {t.top.miss}
          </button>
        ) : null}
        <div className="t-mc-bar">
          <Undo mc={mc} send={send} off={off} />
          {next ? (
            <button type="button" className="btn btn-alt" disabled={off} onClick={() => send({ type: 'next' })}>
              {next}
            </button>
          ) : null}
        </div>
      </div>
    </>
  );
}

function BigPick({ game, mc, send, off, nameOf }: Props) {
  const t = useT();
  const big = game.big!;
  const members = game.teams[big.team].players;
  const [first, second] = big.players;
  const choose = (slot: 0 | 1, id: string) => {
    // Choosing the other slot's player swaps the two.
    const pair: [string, string] = slot === 0 ? [id, id === second ? first : second] : [id === first ? second : first, id];
    send({ type: 'finalists', first: pair[0], second: pair[1] });
  };
  return (
    <>
      <div className="t-mc-status">
        <b>{t.top.bigPlays(t.top.team(big.team))}</b>
      </div>
      {[t.top.pickFirst, t.top.pickSecond].map((label, slot) => (
        <section key={slot}>
          <p className="label">{label}</p>
          <div className="t-mc-grid">
            {members.map((id) => (
              <button
                key={id}
                type="button"
                className={`t-mc-player${big.players[slot] === id ? ' t-chosen' : ''}`}
                aria-pressed={big.players[slot] === id}
                disabled={off}
                onClick={() => choose(slot as 0 | 1, id)}
              >
                {nameOf(id)}
              </button>
            ))}
          </div>
        </section>
      ))}
      <p className="notice">{t.top.earshotMc(nameOf(second))}</p>
      <button type="button" className="btn btn-big" disabled={off} onClick={() => send({ type: 'next' })}>
        {t.top.start30}
      </button>
      <Undo mc={mc} send={send} off={off} />
    </>
  );
}

/** A running part of the big game: one question at a time. */
function Run({ state, game, mc, send, off, nameOf }: Props) {
  const t = useT();
  const { ms } = useRemaining(game, state.paused);
  const { current, questions } = mc.big!;
  const q = questions[current]!;
  const skipTo = Array.from({ length: questions.length - 1 }, (_, k) => (current + k + 1) % questions.length).find((i) => !questions[i]!.done);
  return (
    <>
      <div className="t-mc-timer">
        <b>{Math.ceil(ms / 1000)}</b>
        <span>{nameOf(game.answererId ?? '')}</span>
      </div>
      <div className="t-mc-tabs">
        {questions.map((item, i) => (
          <button
            key={i}
            type="button"
            className={`t-mc-tab${i === current ? ' t-current' : ''}${item.done ? ' t-done' : ''}`}
            aria-label={t.top.question(i + 1)}
            aria-current={i === current}
            disabled={off}
            onClick={() => send({ type: 'goto', question: i })}
          >
            {i + 1}
          </button>
        ))}
      </div>
      <p className="t-mc-q">{q.question}</p>
      <div className="t-mc-grid">
        {q.answers.map((a, line) => (
          <button
            key={line}
            type="button"
            className={`t-mc-pick${q.done && q.line === line ? ' t-chosen' : ''}${q.taken === line ? ' t-taken' : ''}`}
            disabled={off}
            onClick={() => send({ type: 'pick', question: current, line })}
          >
            <span>{a.text}</span>
            <small>{q.taken === line ? t.top.taken : a.points}</small>
          </button>
        ))}
      </div>
      <button
        type="button"
        className={`btn t-mc-miss${q.done && q.line === null ? ' t-chosen' : ''}`}
        disabled={off}
        onClick={() => send({ type: 'pick', question: current, line: null })}
      >
        {t.top.notListed}
      </button>
      <div className="t-two">
        <button type="button" className="btn btn-plain btn-small" disabled={off || skipTo === undefined} onClick={() => send({ type: 'goto', question: skipTo! })}>
          {t.top.skip}
        </button>
        <button type="button" className="btn btn-alt btn-small" disabled={off} onClick={() => send({ type: 'next' })}>
          {t.top.stop}
        </button>
      </div>
    </>
  );
}

/** Before showing a run on the screen the MC can still correct any answer. */
function Check({ game, mc, send, off }: Props) {
  const t = useT();
  const [open, setOpen] = useState<number | null>(null);
  const { questions } = mc.big!;
  return (
    <>
      <div className="t-mc-status">
        <b>{t.top.checking}</b>
      </div>
      {questions.map((q, i) => (
        <section key={i} className="t-mc-check">
          <button type="button" className="t-mc-player" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
            <span>{q.question}</span>
            <b>{q.line === null ? t.top.notListed : `${q.answers[q.line]!.text} · ${q.answers[q.line]!.points}`}</b>
          </button>
          {open === i ? (
            <div className="t-mc-grid">
              {[...q.answers.keys(), null].map((line) => (
                <button
                  key={line ?? 'none'}
                  type="button"
                  className={`t-mc-pick${q.line === line ? ' t-chosen' : ''}`}
                  // The second player cannot be given the first one's answer.
                  disabled={off || (line !== null && q.taken === line)}
                  onClick={() => {
                    send({ type: 'pick', question: i, line });
                    setOpen(null);
                  }}
                >
                  <span>{line === null ? t.top.notListed : q.answers[line]!.text}</span>
                  {line !== null ? <small>{q.taken === line ? t.top.taken : q.answers[line]!.points}</small> : null}
                </button>
              ))}
            </div>
          ) : null}
        </section>
      ))}
      <div className="f-sticky">
        <div className="t-mc-bar">
          <Undo mc={mc} send={send} off={off} />
          <button type="button" className="btn btn-alt" disabled={off} onClick={() => send({ type: 'next' })}>
            {t.top.showScreen}
          </button>
        </div>
      </div>
    </>
  );
}

function Shown({ game, mc, send, off }: Props) {
  const t = useT();
  const big = game.big!;
  const goesOn = game.phase === 'show1' && big.sum < big.target;
  return (
    <>
      <div className="t-mc-status">
        <b>{t.top.onScreen}</b>
        <span>{t.top.sum(big.sum, big.target)}</span>
      </div>
      <button type="button" className="btn btn-big" disabled={off} onClick={() => send({ type: 'next' })}>
        {goesOn ? t.top.start40 : t.top.toResults}
      </button>
      <Undo mc={mc} send={send} off={off} />
    </>
  );
}

function Finish({ send, off }: Pick<Props, 'send' | 'off'>) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  return asking ? (
    <div className="t-take">
      <p className="hint">{t.top.finishConfirm}</p>
      <div className="t-two">
        <button
          type="button"
          className="btn btn-small"
          disabled={off}
          onClick={() => {
            setAsking(false);
            send({ type: 'finish' });
          }}
        >
          {t.top.yes}
        </button>
        <button type="button" className="btn btn-plain btn-small" onClick={() => setAsking(false)}>
          {t.top.cancel}
        </button>
      </div>
    </div>
  ) : (
    <button type="button" className="t-finish" onClick={() => setAsking(true)}>
      {t.top.finish}
    </button>
  );
}

/** The MC's remote control. */
export function TopMc({ state, game, mc }: { state: PlayerState; game: TopPlayerView; mc: TopMcView }) {
  const t = useT();
  const { send, busy, error } = useSend(mc.rev);
  const nameOf = (id: string) => state.players.find((p) => p.id === id)?.name ?? '';
  const props: Props = { state, game, mc, send, off: busy || state.paused, nameOf };
  const { phase } = game;

  return (
    <div className="t-mc">
      {phase === 'setup' || phase === 'bigPick' ? <p className="label">{t.top.youMc}</p> : null}
      {error ? <p className="error">{error}</p> : null}
      {phase === 'setup' ? (
        <Setup {...props} />
      ) : phase === 'bigPick' ? (
        <BigPick {...props} />
      ) : (phase === 'run1' || phase === 'run2') && mc.big ? (
        <Run {...props} />
      ) : (phase === 'check1' || phase === 'check2') && mc.big ? (
        <Check key={`check-${phase}`} {...props} />
      ) : phase === 'show1' || phase === 'show2' ? (
        <Shown {...props} />
      ) : (
        <BoardRemote {...props} />
      )}
      <Finish key={`finish-${phase}`} send={send} off={props.off} />
    </div>
  );
}
