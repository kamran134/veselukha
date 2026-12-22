import { LANGS, type Lang } from '../../shared/i18n';
import { useLang, useT } from './i18n';

const NAMES: Record<Lang, string> = { ru: 'Русский', az: 'Azərbaycanca' };

export function LangSwitch({ onPick }: { onPick: (lang: Lang) => void }) {
  const lang = useLang();
  const t = useT();
  return (
    <span className="lang-switch" role="group" aria-label={t.common.language}>
      {LANGS.map((l) => (
        <button key={l} type="button" lang={l} className={l === lang ? 'on' : ''} aria-label={NAMES[l]} aria-pressed={l === lang} onClick={() => onPick(l)}>
          {l.toUpperCase()}
        </button>
      ))}
    </span>
  );
}
