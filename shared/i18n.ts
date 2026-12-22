export const LANGS = ['ru', 'az'] as const;
export type Lang = (typeof LANGS)[number];
export const DEFAULT_LANG: Lang = 'ru';

export function isLang(v: unknown): v is Lang {
  return (LANGS as readonly unknown[]).includes(v);
}

export const GAME_TEXT: Record<Lang, Record<'quiz' | 'draw' | 'funny', { title: string; description: string }>> = {
  ru: {
    quiz: { title: 'Викторина', description: '10 вопросов: чем быстрее верный ответ, тем больше очков' },
    draw: { title: 'Рисовалка', description: 'Рисуем по заданию, остальные угадывают' },
    funny: { title: 'Смешные ответы', description: 'Придумайте самый смешной ответ, а все проголосуют' },
  },
  az: {
    quiz: { title: 'Viktorina', description: '10 sual: düzgün cavab nə qədər tez olsa, xal bir o qədər çoxdur' },
    draw: { title: 'Çək və tap', description: 'Hərə öz sözünü çəkir, qalanları tapır' },
    funny: { title: 'Gülməli cavablar', description: 'Ən gülməli cavabı fikirləşin, hamı səs verəcək' },
  },
};

export const THEME_NAMES: Record<Lang, Record<string, string>> = {
  ru: { 'theme:default': 'Классика', 'theme:night': 'Ночь', 'theme:mint': 'Мята', 'theme:sunset': 'Закат' },
  az: { 'theme:default': 'Klassik', 'theme:night': 'Gecə', 'theme:mint': 'Nanə', 'theme:sunset': 'Qürub' },
};

/** Case-insensitive key for names: unlike plain `toLowerCase`, treats İ, I, ı and i as one letter. */
export function foldName(s: string): string {
  return s.normalize('NFC').toLowerCase().replace(/\u0307/g, '').replace(/ı/g, 'i');
}
