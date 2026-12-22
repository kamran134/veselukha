import type { Lang } from '../shared/i18n';
import type { CustomGame } from '../shared/protocol';

/** Texts the server sends to a room, in the room's language. The admin page is Russian only. */
export interface ServerText {
  /** Category shown for the host's own quiz questions. */
  ownCategory: string;
  tooManyLines(max: number): string;
  lineTooLong(max: number): string;
  badCharacters: string;
  quizFormat: string;
  repeatedOptions: string;
  repeatedQuestion: string;
  repeatedPrompt: string;
  wordFormat(max: number): string;
  tooManyAliases(max: number): string;
  repeatedWord: string;
  noLetters: string;
  tooFew(game: CustomGame, min: number): string;
}

const RU_NOUN: Record<CustomGame, string> = { quiz: 'вопросов', funny: 'заданий', draw: 'слов', who: 'вопросов' };
const AZ_NOUN: Record<CustomGame, string> = { quiz: 'sual', funny: 'tapşırıq', draw: 'söz', who: 'sual' };

export const SERVER_TEXT: Record<Lang, ServerText> = {
  ru: {
    ownCategory: 'Своё',
    tooManyLines: (max) => `Слишком много строк: не больше ${max}.`,
    lineTooLong: (max) => `Строка длиннее ${max} символов.`,
    badCharacters: 'В строке есть недопустимые символы.',
    quizFormat: 'Нужен формат: Вопрос | правильный ответ | неверный | неверный | неверный.',
    repeatedOptions: 'Варианты ответа не должны повторяться.',
    repeatedQuestion: 'Такой вопрос уже есть выше.',
    repeatedPrompt: 'Такое задание уже есть выше.',
    wordFormat: (max) => `Слово — от 1 до ${max} символов, только буквы, пробелы и дефисы. Формат: слово или слово, синоним, синоним.`,
    tooManyAliases: (max) => `Синонимов не больше ${max}.`,
    repeatedWord: 'Такое слово уже есть выше.',
    noLetters: 'В слове нет букв.',
    tooFew: (game, min) => `Для режима «Только свои» нужно минимум ${min} ${RU_NOUN[game]}.`,
  },
  az: {
    ownCategory: 'Öz sualımız',
    tooManyLines: (max) => `Sətirlər həddən artıq çoxdur: ən çoxu ${max}.`,
    lineTooLong: (max) => `Sətir ${max} simvoldan uzundur.`,
    badCharacters: 'Sətirdə yolverilməz simvollar var.',
    quizFormat: 'Format belə olmalıdır: Sual | düzgün cavab | səhv | səhv | səhv.',
    repeatedOptions: 'Cavab variantları təkrarlanmamalıdır.',
    repeatedQuestion: 'Bu sual yuxarıda artıq var.',
    repeatedPrompt: 'Bu tapşırıq yuxarıda artıq var.',
    wordFormat: (max) => `Söz 1-${max} simvol olmalıdır, yalnız hərflər, boşluq və defis. Format: söz və ya söz, sinonim, sinonim.`,
    tooManyAliases: (max) => `Sinonimlər ən çoxu ${max} ola bilər.`,
    repeatedWord: 'Bu söz yuxarıda artıq var.',
    noLetters: 'Sözdə hərf yoxdur.',
    tooFew: (game, min) => `«Yalnız özünküləriniz» rejimi üçün ən azı ${min} ${AZ_NOUN[game]} lazımdır.`,
  },
};
