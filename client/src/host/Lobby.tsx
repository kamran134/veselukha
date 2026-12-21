import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { MAX_PLAYERS, type HostState } from '../../../shared/protocol';
import { errorText } from '../errors';
import { request } from '../socket';
import { Chip, playersWord } from '../ui';
import { RecordsModal } from './RecordsModal';
import { SettingsModal } from './SettingsModal';

export function Lobby({ state }: { state: HostState }) {
  const [qr, setQr] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const [records, setRecords] = useState(false);

  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(state.joinUrl, { margin: 1, width: 480, color: { dark: '#231F2B', light: '#FFFFFF' } })
      .then((url) => alive && setQr(url))
      .catch(() => alive && setQr(null));
    return () => {
      alive = false;
    };
  }, [state.joinUrl]);

  const connectedCount = state.players.filter((p) => p.connected).length;
  const address = state.joinUrl.replace(/^https?:\/\//, '').replace(/\/\?code=.*$/, '');

  const start = async (gameId: string) => {
    const r = await request('game:start', { gameId });
    setError(r.ok ? null : errorText(r.error));
  };

  return (
    <div className="lobby">
      <section className="lobby-join card">
        <p className="label">Заходите с телефона</p>
        <p className="address">{address}</p>
        <p className="label">и введите код</p>
        <div className="code">{state.code}</div>
        {qr ? <img className="qr" src={qr} alt={`QR-код для входа в комнату ${state.code}`} /> : null}
      </section>

      <section className="lobby-main">
        <div className="lobby-head">
          <h1 className="logo">Веселуха</h1>
          <span className="lobby-buttons">
            <button type="button" className="btn btn-small" onClick={() => setRecords(true)}>
              🏆 Рекорды
            </button>
            <button type="button" className="btn btn-small" onClick={() => setSettings(true)}>
              ⚙ Настройки
            </button>
          </span>
        </div>
        <div className="card">
          <p className="label">
            Игроки: {state.players.length} из {MAX_PLAYERS}
          </p>
          <div className="chips">
            {state.players.length === 0 ? <span className="muted">Пока никого. Ждём первых гостей…</span> : null}
            {state.players.map((p) => (
              <Chip key={p.id} player={p} />
            ))}
          </div>
        </div>
        <div className="games">
          {state.games.map((g) => (
            <div key={g.id} className={`game-card${g.enabled ? '' : ' game-off'}`}>
              <h2>{g.title}</h2>
              <p className="game-desc">{g.description}</p>
              {g.id in state.custom && state.custom[g.id as keyof typeof state.custom] ? (
                <p className="custom-note">
                  свои: {state.custom[g.id as keyof typeof state.custom]!.count},{' '}
                  {state.custom[g.id as keyof typeof state.custom]!.mode === 'mix' ? 'вместе со стандартными' : 'только свои'}
                </p>
              ) : null}
              {g.enabled ? (
                <>
                  <button className="btn btn-big" disabled={!g.canStart} onClick={() => void start(g.id)}>
                    Начать
                  </button>
                  {connectedCount < g.minPlayers ? (
                    <p className="need">
                      Нужно минимум {g.minPlayers} {playersWord(g.minPlayers)}
                    </p>
                  ) : null}
                </>
              ) : (
                <span className="soon">скоро</span>
              )}
            </div>
          ))}
        </div>
        <p className="hint">
          {error ??
            (state.games.some((g) => g.enabled && connectedCount >= g.minPlayers)
              ? 'Всё готово! Нажмите «Начать» здесь или на телефоне VIP.'
              : 'Ждём игроков. Начать может и экран, и первый игрок (VIP).')}
        </p>
      </section>
      {records ? <RecordsModal onClose={() => setRecords(false)} /> : null}
      {settings ? <SettingsModal state={state} onClose={() => setSettings(false)} /> : null}
    </div>
  );
}
