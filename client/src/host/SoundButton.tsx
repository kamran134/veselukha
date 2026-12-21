import { resumeAudio, setMuted, useSoundUi } from './fx';

export function SoundButton() {
  const { muted, suspended } = useSoundUi();
  const waiting = suspended && !muted;
  return (
    <div className="sound-fx">
      {waiting ? (
        <button type="button" className="sound-pill" onClick={resumeAudio}>
          Включить звук
        </button>
      ) : null}
      <button
        type="button"
        className={`sound-btn${waiting ? ' sound-wait' : ''}`}
        aria-label={muted ? 'Звук выключен' : 'Звук включён'}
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
