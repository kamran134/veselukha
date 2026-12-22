import type { PublicPlayer } from '../../shared/protocol';
import { useT } from './i18n';

export const OPTION_STYLES = [
  { shape: '▲', cls: 'opt-a' },
  { shape: '●', cls: 'opt-b' },
  { shape: '■', cls: 'opt-c' },
  { shape: '◆', cls: 'opt-d' },
] as const;

export function Chip({ player, extra }: { player: Pick<PublicPlayer, 'name' | 'color'> & { connected?: boolean; vip?: boolean }; extra?: string }) {
  return (
    <span className={`chip${player.connected === false ? ' chip-off' : ''}`} style={{ borderColor: player.color }}>
      <i className="dot" style={{ background: player.color }} />
      {player.name}
      {player.vip ? <b className="vip">VIP</b> : null}
      {extra ? <b className="extra">{extra}</b> : null}
    </span>
  );
}

export function TimerBar({ fraction, urgent }: { fraction: number; urgent?: boolean }) {
  return (
    <div className="timer" role="progressbar" aria-hidden="true">
      <div className={`timer-fill${urgent ? ' urgent' : ''}`} style={{ transform: `scaleX(${fraction})` }} />
    </div>
  );
}

export function Reconnecting({ closedByServer }: { closedByServer?: boolean }) {
  const t = useT();
  return (
    <div className="overlay" role="alert">
      <div className="overlay-box">
        {closedByServer ? (
          <>
            <p>{t.connection.otherWindow}</p>
            <button className="btn" onClick={() => location.reload()}>
              {t.connection.connectHere}
            </button>
          </>
        ) : (
          <>
            <div className="spinner" />
            <p>{t.connection.reconnecting}</p>
          </>
        )}
      </div>
    </div>
  );
}

/** Shown for a game this version of the client does not know (the server was updated). */
export function ReloadNotice() {
  const t = useT();
  return (
    <div className="center">
      <button type="button" className="btn btn-big" onClick={() => location.reload()}>
        {t.common.reload}
      </button>
    </div>
  );
}

/** Number of hidden letters in a word pattern such as "___ __". */
export function letterCount(pattern: string | null): number {
  return (pattern ?? '').split('_').length - 1;
}
