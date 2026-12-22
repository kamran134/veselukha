import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLieGame, lieItemsSchema, loadLieItems, tidyLie, type LieItem } from '../server/games/lie';
import type { Game } from '../server/games/types';
import type { LieHostView, LiePlayerView } from '../shared/protocol';
import { FakeClock, LIE_OPTS, P, fakeLies, makeCtx } from './helpers';

type LieGame = Game<LieHostView, LiePlayerView>;

const IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];

const item = (over: Partial<LieItem> = {}): LieItem => ({
  id: 'x',
  text: 'Кот ___.',
  answer: 'мурлычет',
  decoys: ['лает', 'квакает', 'кукарекает'],
  ...over,
});

function setup(n = 4, rounds = 3, items: LieItem[] = fakeLies(12), lang: 'ru' | 'az' = 'ru') {
  const clock = new FakeClock();
  const list = IDS.slice(0, n).map((id) => P(id));
  const { ctx } = makeCtx(clock, list);
  const game = createLieGame(ctx, { ...LIE_OPTS(items, rounds), lang });
  game.start();
  return { clock, game, list };
}

const host = (g: LieGame) => g.hostView();
const view = (g: LieGame, id: string) => g.playerView(id);
const lie = (g: LieGame, id: string, text: string) => g.handleInput(id, { type: 'lie', text });
const vote = (g: LieGame, voter: string, text: string) => {
  const option = host(g).options.find((o) => o.text === text);
  expect(option, `option ${text}`).toBeDefined();
  return g.handleInput(voter, { type: 'vote', id: option!.id });
};
const options = (g: LieGame) => host(g).options.map((o) => o.text).sort();
/** The number of the current statement, from its text. */
const statement = (g: LieGame) => /\d+/.exec(host(g).prompt!)![0];
const truth = (g: LieGame) => `Правдивый${statement(g)}`;

describe('tidyLie', () => {
  it('drops trailing punctuation and wrapping quotes and upper-cases the first letter', () => {
    expect(tidyLie('  «на   луне».  ', 'ru')).toBe('На луне');
    expect(tidyLie('"кот!";', 'ru')).toBe('Кот');
    expect(tidyLie('„кот…“,', 'ru')).toBe('Кот');
    expect(tidyLie('«Война» и «мир»', 'ru')).toBe('«Война» и «мир»');
    expect(tidyLie('что?', 'ru')).toBe('Что?');
    expect(tidyLie('«».', 'ru')).toBe('');
    expect(tidyLie('...', 'ru')).toBe('');
    expect(tidyLie('😀', 'ru')).toBe('😀');
  });

  it('knows the Azerbaijani dotted i', () => {
    expect(tidyLie('inək', 'az')).toBe('İnək');
    expect(tidyLie('ildırım', 'az')).toBe('İldırım');
    expect(tidyLie('inek', 'ru')).toBe('Inek');
  });
});

describe('lie input', () => {
  it('refuses the truth, its aliases and one typo in a long truth', () => {
    const { game } = setup(3, 1, [item({ aliases: ['мурчит'] })]);
    for (const text of ['мурлычет', ' «Мурлычет!» ', 'МУРЧИТ', 'мурлычит', 'мурлычетт']) {
      expect(lie(game, 'a', text)).toEqual({ ok: false, error: 'is_truth' });
    }
    expect(lie(game, 'a', 'мурлыкал')).toEqual({ ok: true });
    expect(view(game, 'a').myLie).toBe('Мурлыкал');
    expect(lie(game, 'a', 'спит')).toEqual({ ok: false, error: 'already_answered' });
  });

  it('allows a near miss of a short truth or of one with digits', () => {
    const short = setup(3, 1, [item({ answer: 'спит' })]);
    expect(lie(short.game, 'a', 'спиц')).toEqual({ ok: true });
    const digits = setup(3, 1, [item({ answer: '1932 год' })]);
    expect(lie(digits.game, 'a', '1933 год')).toEqual({ ok: true });
  });

  it('validates the payload', () => {
    const { game } = setup();
    for (const payload of [null, {}, { type: 'lie' }, { type: 'lie', text: '  ' }, { type: 'lie', text: '...' }, { type: 'lie', text: 'x'.repeat(61) }, { type: 'lie', text: 'a\u0007' }, { type: 'vote', id: -1 }]) {
      expect(game.handleInput('a', payload)).toEqual({ ok: false, error: 'bad_input' });
    }
    expect(lie(game, 'zzz', 'да')).toEqual({ ok: false, error: 'not_allowed' });
    expect(game.handleInput('a', { type: 'vote', id: 0 })).toEqual({ ok: false, error: 'wrong_phase' });
    expect(lie(game, 'a', 'x'.repeat(60))).toEqual({ ok: true });
  });

  it('rejects the vote for an own option and a second vote', () => {
    const { game } = setup(3, 1, [item()]);
    lie(game, 'a', 'спит');
    lie(game, 'b', 'ест');
    lie(game, 'c', 'ест.');
    expect(vote(game, 'a', 'Спит')).toEqual({ ok: false, error: 'own_answer' });
    expect(vote(game, 'b', 'Ест')).toEqual({ ok: false, error: 'own_answer' });
    expect(vote(game, 'c', 'Ест')).toEqual({ ok: false, error: 'own_answer' });
    expect(game.handleInput('a', { type: 'vote', id: 99 })).toEqual({ ok: false, error: 'bad_input' });
    expect(vote(game, 'a', 'Ест')).toEqual({ ok: true });
    expect(vote(game, 'a', 'Мурлычет')).toEqual({ ok: false, error: 'already_answered' });
  });
});

describe('lie options', () => {
  it('pads with decoys up to four options and skips a decoy somebody wrote', () => {
    const none = setup(3, 1, [item()]);
    none.clock.advance(60_000);
    expect(options(none.game)).toEqual(['Квакает', 'Кукарекает', 'Лает', 'Мурлычет']);

    const same = setup(3, 1, [item()]);
    lie(same.game, 'a', 'лает');
    same.clock.advance(60_000);
    expect(options(same.game)).toEqual(['Квакает', 'Кукарекает', 'Лает', 'Мурлычет']);

    const full = setup(4, 1, [item()]);
    for (const [i, id] of ['a', 'b', 'c', 'd'].entries()) lie(full.game, id, `ложь ${i}`);
    expect(options(full.game)).toEqual(['Ложь 0', 'Ложь 1', 'Ложь 2', 'Ложь 3', 'Мурлычет']);
  });

  it('keeps answers without letters apart from each other', () => {
    const { game } = setup(3, 1, [item()]);
    lie(game, 'a', '😀');
    lie(game, 'b', '?!?');
    lie(game, 'c', '😀.');
    expect(host(game).phase).toBe('vote');
    expect(options(game)).toEqual(expect.arrayContaining(['😀', '?!?', 'Мурлычет']));
    expect(options(game)).toHaveLength(4);
    expect(vote(game, 'c', '😀')).toEqual({ ok: false, error: 'own_answer' });
  });

  it('upper-cases in the language of the room, also the truth and decoys', () => {
    const { game } = setup(3, 1, [item({ answer: 'inək', decoys: ['it', 'ilan', 'at'] })], 'az');
    lie(game, 'a', 'ipək');
    // The truth typed in capitals: `I` is another letter than `i`, but matching folds them.
    expect(lie(game, 'b', 'INƏK')).toEqual({ ok: false, error: 'is_truth' });
    expect(view(game, 'a').myLie).toBe('İpək');
  });
});

describe('lie phases and scoring', () => {
  it('goes write -> vote -> reveal -> scoreboard and from the last reveal straight to final', () => {
    const { clock, game } = setup(3, 2);
    expect(host(game)).toMatchObject({ phase: 'write', index: 1, total: 2, durationMs: 60_000, doubled: false });
    clock.advance(60_000);
    expect(host(game)).toMatchObject({ phase: 'vote', durationMs: 30_000 });
    clock.advance(30_000);
    expect(host(game)).toMatchObject({ phase: 'reveal', durationMs: 14_000 });
    clock.advance(14_000);
    expect(host(game)).toMatchObject({ phase: 'scoreboard', prompt: null, durationMs: 5_000 });
    clock.advance(5_000);
    expect(host(game)).toMatchObject({ phase: 'write', index: 2, doubled: true });
    clock.advance(60_000 + 30_000 + 14_000);
    expect(host(game)).toMatchObject({ phase: 'final', remainingMs: 0 });
    expect(game.isFinished()).toBe(true);
    expect(clock.pending()).toBe(0);
  });

  it('pays the truth, every author of a merged lie, and doubles the last round', () => {
    const { clock, game } = setup(5, 2);
    for (let round = 1; round <= 2; round++) {
      lie(game, 'a', 'общая');
      lie(game, 'b', 'Общая!');
      lie(game, 'c', 'своя');
      clock.advance(60_000);
      expect(vote(game, 'c', 'Общая')).toEqual({ ok: true });
      expect(vote(game, 'd', 'Общая')).toEqual({ ok: true });
      expect(vote(game, 'e', truth(game))).toEqual({ ok: true });
      expect(vote(game, 'a', truth(game))).toEqual({ ok: true });
      clock.advance(30_000);
      const mult = round;
      const rows = host(game).reveal!.options;
      expect(rows.at(-1)).toMatchObject({ kind: 'truth', voterIds: ['a', 'e'], points: 200 * mult });
      expect(rows.find((o) => o.text === 'Общая')).toMatchObject({ kind: 'lie', authorIds: ['a', 'b'], voterIds: ['c', 'd'], points: 200 * mult });
      expect(rows.slice(0, -1).map((o) => o.voterIds.length)).toEqual([...rows.slice(0, -1).map((o) => o.voterIds.length)].sort());
      expect(view(game, 'a').reveal).toEqual({ foundTruth: true, fooled: 2, gained: 400 * mult });
      expect(view(game, 'b').reveal).toEqual({ foundTruth: false, fooled: 2, gained: 200 * mult });
      expect(view(game, 'd').reveal).toEqual({ foundTruth: false, fooled: 0, gained: 0 });
      clock.advance(14_000 + (round === 1 ? 5_000 : 0));
    }
    expect(game.scores()).toEqual({ a: 1200, b: 600, c: 0, d: 0, e: 600 });
  });

  it('ends both phases early for the connected players, also those who wrote nothing', () => {
    const { game, list } = setup(4);
    lie(game, 'a', 'раз');
    lie(game, 'b', 'два');
    lie(game, 'c', 'три');
    expect(host(game).phase).toBe('write');
    list[3] = P('d', false);
    game.onPlayerConnectionChange();
    expect(host(game).phase).toBe('vote');
    list[3] = P('d');
    vote(game, 'a', 'Два');
    vote(game, 'b', 'Три');
    vote(game, 'c', 'Раз');
    expect(host(game).phase).toBe('vote');
    expect(vote(game, 'd', 'Раз')).toEqual({ ok: true });
    expect(host(game).phase).toBe('reveal');
  });

  it('pauses and resumes', () => {
    const { clock, game } = setup();
    clock.advance(10_000);
    game.pause();
    expect(lie(game, 'a', 'да')).toEqual({ ok: false, error: 'paused' });
    clock.advance(100_000);
    expect(host(game)).toMatchObject({ phase: 'write', remainingMs: 50_000 });
    game.resume();
    clock.advance(50_000);
    expect(host(game).phase).toBe('vote');
  });
});

describe('lie secrecy', () => {
  it('shows no lies or truth while writing and nothing about kinds or authors while voting', () => {
    const { game } = setup(4, 1, [item()]);
    lie(game, 'a', 'секрет-а');
    lie(game, 'b', 'секрет-б');
    const all = () => [host(game), ...['a', 'b', 'c', 'd'].map((id) => view(game, id))];
    for (const [i, v] of all().entries()) {
      const json = JSON.stringify(v).toLowerCase();
      expect(json).not.toContain('мурлычет');
      expect(json).not.toContain('лает');
      if (i !== 1) expect(json).not.toContain('секрет-а');
      if (i !== 2) expect(json).not.toContain('секрет-б');
    }
    expect(host(game).submitted).toEqual(['a', 'b']);

    lie(game, 'c', 'секрет-в');
    lie(game, 'd', 'секрет-г');
    for (const v of all()) {
      const json = JSON.stringify({ ...v, standings: [] });
      expect(json).not.toMatch(/"(kind|authorIds|voterIds|points)"/);
      expect(json).not.toMatch(/truth|decoy/);
      for (const option of v.options) {
        expect(Object.keys(option).sort()).toEqual('role' in option ? [] : 'mine' in option ? ['id', 'mine', 'text'] : ['id', 'text']);
      }
    }
    // The host view names no player next to an option.
    expect(JSON.stringify(host(game).options)).not.toMatch(/"[abcd]"/);
    expect(view(game, 'a').options.filter((o) => o.mine).map((o) => o.text)).toEqual(['Секрет-а']);
    vote(game, 'a', 'Мурлычет');
    expect(view(game, 'b')).toMatchObject({ myVote: null, reveal: null });
    expect(host(game)).toMatchObject({ voted: ['a'], reveal: null });
  });
});

describe('lie content', () => {
  it.each(['ru', 'az'])('has a valid %s list', (lang) => {
    const list = loadLieItems(path.resolve(import.meta.dirname, `../server/content/lie.${lang}.json`));
    expect(list.length).toBeGreaterThanOrEqual(5);
    for (const i of list) for (const s of [i.answer, ...i.decoys]) expect(Array.from(s).length).toBeLessThanOrEqual(60);
    expect(lieItemsSchema.safeParse([...list, list[0]]).success).toBe(false);
    if (lang === 'az') expect(JSON.stringify(list)).not.toMatch(/[А-Яа-яЁё]/);
  });

  it('rejects a statement without exactly one gap and a decoy equal to the truth', () => {
    expect(lieItemsSchema.safeParse([item()]).success).toBe(true);
    for (const bad of [item({ text: 'без пропуска' }), item({ text: '___ и ___' }), item({ decoys: ['Мурлычет!', 'б', 'в'] }), item({ decoys: ['а', 'б'] })]) {
      expect(lieItemsSchema.safeParse([bad]).success).toBe(false);
    }
  });
});
