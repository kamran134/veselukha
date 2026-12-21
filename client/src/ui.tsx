import type { PublicPlayer } from '../../shared/protocol';

export const OPTION_STYLES = [
  { letter: 'А', shape: '▲', cls: 'opt-a' },
  { letter: 'Б', shape: '●', cls: 'opt-b' },
  { letter: 'В', shape: '■', cls: 'opt-c' },
  { letter: 'Г', shape: '◆', cls: 'opt-d' },
] as const;

/** "минимум N игрока/игроков" style plural for the number of players. */
export function playersWord(n: number): string {
  const last = n % 10;
  const teen = n % 100 >= 11 && n % 100 <= 14;
  return !teen && last >= 2 && last <= 4 ? 'игрока' : 'игроков';
}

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
  return (
    <div className="overlay" role="alert">
      <div className="overlay-box">
        {closedByServer ? (
          <>
            <p>Комната открыта в другом окне.</p>
            <button className="btn" onClick={() => location.reload()}>
              Подключиться здесь
            </button>
          </>
        ) : (
          <>
            <div className="spinner" />
            <p>Переподключаемся…</p>
          </>
        )}
      </div>
    </div>
  );
}

/** Number of hidden letters in a word pattern such as "___ __". */
export function letterCount(pattern: string | null): number {
  return (pattern ?? '').split('_').length - 1;
}
