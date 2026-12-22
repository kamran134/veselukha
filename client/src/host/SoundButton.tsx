import { useT } from '../i18n';
import { resumeAudio, setMuted, useSoundUi } from './fx';

export function SoundButton() {
  const t = useT();
  const { muted, suspended } = useSoundUi();
  const waiting = suspended && !muted;
  return (
    <div className="sound-fx">
      {waiting ? (
        <button type="button" className="sound-pill" onClick={resumeAudio}>
          {t.host.soundEnable}
        </button>
      ) : null}
      <button
        type="button"
        className={`sound-btn${waiting ? ' sound-wait' : ''}`}
        aria-label={muted ? t.host.soundOff : t.host.soundOn}
        onClick={() => {
          setMuted(!muted);
          if (muted) resumeAudio();
          else if (suspended) resumeAudio();
        }}
      >
        {muted ? '🔇' : '🔊'}
      </button>
    </div>
  );
}
