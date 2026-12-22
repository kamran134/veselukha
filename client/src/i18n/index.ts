import { useSyncExternalStore } from 'react';
import { DEFAULT_LANG, isLang, type Lang } from '../../../shared/i18n';
import { az } from './az';
import { ru, type Dict } from './ru';

const LANG_KEY = 'veselukha.lang';
const DICTS: Record<Lang, Dict> = { ru, az };

function readStored(): string | null {
  try {
    return localStorage.getItem(LANG_KEY);
  } catch {
    return null; // storage is blocked
  }
}

/** `?lang=` (the QR code of a room), then the stored choice, then the browser languages. */
export function detectLang(search: string, stored: string | null, browser: readonly string[]): Lang {
  const fromUrl = new URLSearchParams(search).get('lang');
  if (isLang(fromUrl)) return fromUrl;
  if (isLang(stored)) return stored;
  return browser.map((l) => l.toLowerCase().split('-')[0]).find(isLang) ?? DEFAULT_LANG;
}

let current: Lang = DEFAULT_LANG;
const listeners = new Set<() => void>();

/** Switches the interface of this page. The room's language is applied through this too. */
export function setLang(lang: Lang): void {
  current = lang;
  document.documentElement.lang = lang;
  document.title = DICTS[lang].brand;
  for (const l of listeners) l();
}

/** The person's own choice: also remembered for the next visit. */
export function chooseLang(lang: Lang): void {
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    /* works for this page only */
  }
  setLang(lang);
}

export function initLang(): void {
  setLang(detectLang(location.search, readStored(), navigator.languages ?? []));
}

export const getLang = (): Lang => current;

/** The current dictionary, for code outside components. */
export const t = (): Dict => DICTS[current];

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useLang(): Lang {
  return useSyncExternalStore(subscribe, getLang);
}

/** The current dictionary; the component renders again when the language changes. */
export function useT(): Dict {
  return DICTS[useLang()];
}
