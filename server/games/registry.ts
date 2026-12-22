import { GAME_TEXT, type Lang } from '../../shared/i18n';
import type { GameInfo } from '../../shared/protocol';
import { createDrawGame } from './draw';
import { createFunnyGame } from './funny';
import { createQuizGame } from './quiz';
import type { Game, GameContext, GameOptions } from './types';

interface GameDefinition extends Omit<GameInfo, 'title' | 'description'> {
  id: keyof (typeof GAME_TEXT)[Lang];
  create?: (ctx: GameContext, options: GameOptions) => Game;
}

const GAMES: GameDefinition[] = [
  {
    id: 'quiz',
    enabled: true,
    minPlayers: 2,
    create: (ctx, options) => createQuizGame(ctx, options.quiz),
  },
  {
    id: 'draw',
    enabled: true,
    minPlayers: 3,
    create: (ctx, options) => createDrawGame(ctx, options.draw),
  },
  {
    id: 'funny',
    enabled: true,
    minPlayers: 3,
    create: (ctx, options) => createFunnyGame(ctx, options.funny),
  },
];

export function listGames(lang: Lang): GameInfo[] {
  return GAMES.map(({ id, enabled, minPlayers }) => ({ id, ...GAME_TEXT[lang][id], enabled, minPlayers }));
}

export function findGame(id: string): GameDefinition | undefined {
  return GAMES.find((g) => g.id === id);
}
