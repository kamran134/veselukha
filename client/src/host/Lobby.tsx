import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import type { Lang } from '../../../shared/i18n';
import { MAX_PLAYERS, type HostState } from '../../../shared/protocol';
import { errorText } from '../errors';
import { chooseLang, setLang, useT } from '../i18n';
import { LangSwitch } from '../LangSwitch';
import { request } from '../socket';
import { Chip } from '../ui';
import { RecordsModal } from './RecordsModal';
import { SettingsModal } from './SettingsModal';

export function Lobby({ state }: { state: HostState }) {
  const t = useT();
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

  const pickLang = async (lang: Lang) => {
    chooseLang(lang);
    const r = await request('host:setLang', { lang });
    if (r.ok) return setError(null);
    setLang(state.lang ?? 'ru'); // the room kept its language
    setError(errorText(r.error));
  };

  return (
    <div className="lobby">
      <section className="lobby-join card">
        <p className="label">{t.lobby.fromPhone}</p>
        <p className="address">{address}</p>
        <p className="label">{t.lobby.enterCode}</p>
        <div className="code">{state.code}</div>
        {qr ? <img className="qr" src={qr} alt={t.lobby.qrAlt(state.code)} /> : null}
      </section>

      <section className="lobby-main">
        <div className="lobby-head">
          <h1 className="logo">{t.brand}</h1>
          <span className="lobby-buttons">
            <LangSwitch onPick={(lang) => void pickLang(lang)} />
            <button type="button" className="btn btn-small" onClick={() => setRecords(true)}>
              🏆 {t.lobby.records}
            </button>
            <button type="button" className="btn btn-small" onClick={() => setSettings(true)}>
              ⚙ {t.lobby.settings}
            </button>
          </span>
        </div>
        <div className="card">
          <p className="label">
            {t.common.players(state.players.length, MAX_PLAYERS)}
          </p>
          <div className="chips">
            {state.players.length === 0 ? <span className="muted">{t.lobby.nobody}</span> : null}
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
                  {t.lobby.own(state.custom[g.id as keyof typeof state.custom]!.count, state.custom[g.id as keyof typeof state.custom]!.mode === 'mix')}
                </p>
              ) : null}
              {g.enabled ? (
                <>
                  <button className="btn btn-big" disabled={!g.canStart} onClick={() => void start(g.id)}>
                    {t.common.start}
                  </button>
                  {connectedCount < g.minPlayers ? (
                    <p className="need">
                      {t.common.needPlayers(g.minPlayers)}
                    </p>
                  ) : null}
                </>
              ) : (
                <span className="soon">{t.common.soon}</span>
              )}
            </div>
          ))}
        </div>
        <p className="hint">
          {error ??
            (state.games.some((g) => g.enabled && connectedCount >= g.minPlayers)
              ? t.lobby.ready
              : t.lobby.waiting)}
        </p>
      </section>
      {records ? <RecordsModal onClose={() => setRecords(false)} /> : null}
      {settings ? <SettingsModal state={state} onClose={() => setSettings(false)} /> : null}
    </div>
  );
}
