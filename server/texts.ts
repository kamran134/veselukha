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
  lieFormat: string;
  lieTooLong(max: number): string;
  spyFormat(min: number, max: number, word: number): string;
  repeatedWordInLine: string;
  repeatedCategory: string;
  topFormat(question: number, answer: number): string;
  phraseTooLong(max: number): string;
  tooFew(game: CustomGame, min: number): string;
}

const RU_NOUN: Record<CustomGame, string> = { quiz: 'вопросов', funny: 'заданий', draw: 'слов', who: 'вопросов', lie: 'вопросов', spy: 'категорий', chain: 'фраз', top: 'вопросов' };
const AZ_NOUN: Record<CustomGame, string> = { quiz: 'sual', funny: 'tapşırıq', draw: 'söz', who: 'sual', lie: 'sual', spy: 'kateqoriya', chain: 'ifadə', top: 'sual' };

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
    lieFormat: 'Нужен формат: Утверждение с пропуском ___ | правда | ложь | ложь | ложь.',
    lieTooLong: (max) => `Ответ не длиннее ${max} символов.`,
    spyFormat: (min, max, word) => `Нужен формат: категория: слово, слово, … — от ${min} до ${max} слов, каждое не длиннее ${word} символов.`,
    repeatedWordInLine: 'Слова в строке не должны повторяться.',
    repeatedCategory: 'Такая категория уже есть выше.',
    topFormat: (question, answer) => `Нужен формат: вопрос | 6 ответов через |, от самого популярного. Вопрос не длиннее ${question} символов, ответ — ${answer}.`,
    phraseTooLong: (max) => `Фраза не длиннее ${max} символов.`,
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
    lieFormat: 'Format belə olmalıdır: ___ boşluğu olan cümlə | həqiqət | yalan | yalan | yalan.',
    lieTooLong: (max) => `Cavab ən çoxu ${max} simvol ola bilər.`,
    spyFormat: (min, max, word) => `Format belə olmalıdır: kateqoriya: söz, söz, … — ${min}-${max} söz, hər biri ən çoxu ${word} simvol.`,
    repeatedWordInLine: 'Sətirdəki sözlər təkrarlanmamalıdır.',
    repeatedCategory: 'Bu kateqoriya yuxarıda artıq var.',
    topFormat: (question, answer) => `Format belə olmalıdır: sual | ən məşhurundan başlayaraq 6 cavab, | ilə ayrılmış. Sual ən çoxu ${question}, cavab ən çoxu ${answer} simvol.`,
    phraseTooLong: (max) => `İfadə ən çoxu ${max} simvol ola bilər.`,
    tooFew: (game, min) => `«Yalnız özünküləriniz» rejimi üçün ən azı ${min} ${AZ_NOUN[game]} lazımdır.`,
  },
};
