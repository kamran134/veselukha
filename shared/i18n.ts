export const LANGS = ['ru', 'az'] as const;
export type Lang = (typeof LANGS)[number];
export const DEFAULT_LANG: Lang = 'ru';

export function isLang(v: unknown): v is Lang {
  return (LANGS as readonly unknown[]).includes(v);
}

/** Every game, in the order of the lobby and the records tabs. */
export const GAME_IDS = ['quiz', 'draw', 'funny', 'who', 'lie', 'spy', 'chain', 'top'] as const;
export type GameId = (typeof GAME_IDS)[number];

export const GAME_TEXT: Record<Lang, Record<GameId, { title: string; description: string }>> = {
  ru: {
    quiz: { title: 'Викторина', description: '10 вопросов: чем быстрее верный ответ, тем больше очков' },
    draw: { title: 'Рисовалка', description: 'Рисуем по заданию, остальные угадывают' },
    funny: { title: 'Смешные ответы', description: 'Придумайте самый смешной ответ, а все проголосуют' },
    who: { title: 'Кто из нас?', description: 'Голосуем, про кого из компании этот вопрос' },
    lie: { title: 'Правдоподобная ложь', description: 'Придумайте ложь и отыщите правду среди выдумок' },
    spy: { title: 'Самозванец', description: 'Один не знает слово. Вычислите его по подсказкам' },
    chain: { title: 'Испорченный телефон', description: 'Фраза, рисунок, снова фраза: смотрим, что получилось' },
    top: { title: 'Первое, что в голову', description: 'Две команды и живой ведущий: назовите самые популярные ответы' },
  },
  az: {
    quiz: { title: 'Viktorina', description: '10 sual: düzgün cavab nə qədər tez olsa, xal bir o qədər çoxdur' },
    draw: { title: 'Çək və tap', description: 'Hərə öz sözünü çəkir, qalanları tapır' },
    funny: { title: 'Gülməli cavablar', description: 'Ən gülməli cavabı fikirləşin, hamı səs verəcək' },
    who: { title: 'Hansımız?', description: 'Sual kimə aiddir? Səs verib seçirik' },
    lie: { title: 'Ağ yalan', description: 'Yalan uydurun və uydurmaların arasından həqiqəti tapın' },
    spy: { title: 'Casus', description: 'Bir nəfər sözü bilmir. İpuclarına görə onu tapın' },
    chain: { title: 'Xarab telefon', description: 'Cümlə, rəsm, yenə cümlə: görək nə alınacaq' },
    top: { title: 'Ağla ilk gələn', description: 'İki komanda və canlı aparıcı: ən məşhur cavabları tapın' },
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
