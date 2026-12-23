import { GAME_TEXT, type GameId, type Lang } from '../../shared/i18n';
import type { GameInfo } from '../../shared/protocol';
import { createChainGame } from './chain';
import { createDrawGame } from './draw';
import { createFunnyGame } from './funny';
import { createLieGame } from './lie';
import { createQuizGame } from './quiz';
import { createSpyGame } from './spy';
import { createTopGame } from './top';
import type { Game, GameContext, GameOptions } from './types';
import { createWhoGame } from './who';

interface GameDefinition extends Omit<GameInfo, 'title' | 'description'> {
  id: GameId;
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
  {
    id: 'who',
    enabled: true,
    minPlayers: 3,
    create: (ctx, options) => createWhoGame(ctx, options.who),
  },
  {
    id: 'lie',
    enabled: true,
    minPlayers: 3,
    create: (ctx, options) => createLieGame(ctx, options.lie),
  },
  {
    id: 'spy',
    enabled: true,
    minPlayers: 3,
    create: (ctx, options) => createSpyGame(ctx, options.spy),
  },
  {
    id: 'chain',
    enabled: true,
    minPlayers: 3,
    create: (ctx, options) => createChainGame(ctx, options.chain),
  },
  {
    id: 'top',
    enabled: true,
    minPlayers: 5,
    create: (ctx, options) => createTopGame(ctx, options.top),
  },
];

export function listGames(lang: Lang): GameInfo[] {
  return GAMES.map(({ id, enabled, minPlayers }) => ({ id, ...GAME_TEXT[lang][id], enabled, minPlayers }));
}

export function findGame(id: string): GameDefinition | undefined {
  return GAMES.find((g) => g.id === id);
}
