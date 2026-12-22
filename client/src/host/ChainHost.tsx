import { useState } from 'react';
import type { ChainHostEntry, ChainHostView, HostState, PublicPlayer } from '../../../shared/protocol';
import { DrawingBoard } from '../DrawingSvg';
import { errorText } from '../errors';
import { useRemaining } from '../hooks';
import { useT } from '../i18n';
import { request } from '../socket';
import { Chip, TimerBar } from '../ui';
import { Confetti } from './Confetti';
import { useRecordBadges } from './records';
import { Standings } from './Standings';

function Entry({ entry, author, newest }: { entry: ChainHostEntry; author?: PublicPlayer; newest?: boolean }) {
  const t = useT();
  return (
    <div className={`c-card${newest ? ' c-new' : ''}`}>
      <div className="c-head">
        {author ? <Chip player={{ name: author.name, color: author.color }} /> : null}
        <span className="c-likes" aria-label={t.chain.likes(entry.likes)}>
          {entry.likes > 0 ? `❤ ${entry.likes}` : ''}
        </span>
      </div>
      <div className="c-body">
        {entry.kind === 'drawing' ? <DrawingBoard strokes={entry.strokes} /> : null}
        {entry.kind === 'text' ? <p className="c-text">{entry.text}</p> : null}
        {entry.kind === 'missed' ? <p className="c-text c-dim">{t.chain.missed}</p> : null}
        {entry.auto ? <span className="label">{t.chain.auto}</span> : null}
      </div>
    </div>
  );
}

export function ChainHost({ state, game }: { state: HostState; game: ChainHostView }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const recordIds = useRecordBadges('chain', game.standings, game.phase === 'final' && !game.nothing);
  const { fraction, ms } = useRemaining(game, false);
  const byId = new Map(state.players.map((p) => [p.id, p]));
  const connected = state.players.filter((p) => p.connected);
  const winners = game.standings.filter((s) => s.place === 1);
  const timed = game.phase === 'write' || game.phase === 'draw';
  const urgent = timed && ms > 0 && ms <= 5000;
  const secs = Math.ceil(ms / 1000);
  const title = game.phase === 'draw' ? t.chain.drawTitle : game.index === 1 ? t.chain.inventTitle : t.chain.describeTitle;

  const newest = game.chain?.entries.at(-1);

  const toLobby = async () => {
    const r = await request('game:toLobby');
    setError(r.ok ? null : errorText(r.error));
  };

  return (
    <div className="chain-host">
      {game.phase !== 'final' ? (
        <header className="q-head">
          <span className="pill">{timed ? t.chain.step(game.index, game.total) : t.chain.chainOf(game.index, game.total)}</span>
          {timed ? (
            <span key={urgent ? secs : 'calm'} className={`seconds${urgent ? ' urgent' : ''}`}>
              {secs}
            </span>
          ) : null}
        </header>
      ) : null}
      {timed ? <TimerBar fraction={fraction} urgent={urgent} /> : null}

      {timed ? (
        <>
          <h1 key={game.index} className="f-prompt f-prompt-big">
            {title}
          </h1>
          <p className="f-lead">{t.chain.lead}</p>
          <div className="answered">
            <span className="label">{t.chain.ready(game.ready.length, connected.length)}</span>
            <span className="chips">
              {state.players
                .filter((p) => game.ready.includes(p.id))
                .map((p) => (
                  <Chip key={p.id} player={p} />
                ))}
            </span>
          </div>
        </>
      ) : null}

      {game.phase === 'show' && game.chain ? (
        <>
          {/* Earlier entries stay on top as a strip, the newest one is large enough for the whole room. */}
          <div key={game.index} className="c-row">
            {game.chain.entries.slice(0, -1).map((e, i) => (
              <Entry key={i} entry={e} author={byId.get(e.authorId)} />
            ))}
          </div>
          {newest ? (
            <div key={`${game.index}.${game.chain.entries.length}`} className="c-stage">
              <Entry entry={newest} author={byId.get(newest.authorId)} newest />
            </div>
          ) : null}
          {game.chain.works ? <p className="f-lead c-works bounce-in">{t.chain.works}</p> : null}
        </>
      ) : null}

      {game.phase === 'final' ? (
        <>
          {game.nothing ? (
            <h1 className="q-text">{t.chain.nothing}</h1>
          ) : (
            <>
              <Confetti colors={state.players.map((p) => p.color)} />
              <h1 className="q-text bounce-in">{t.common.winners(winners.map((w) => w.name))}</h1>
            </>
          )}
          <Standings rows={game.standings} records={recordIds} />
          <div className="final-actions">
            <button className="btn btn-big" onClick={() => void toLobby()}>
              {t.common.toLobby}
            </button>
            {error ? <p className="hint">{error}</p> : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
