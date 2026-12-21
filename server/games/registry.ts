import type { GameInfo } from '../../shared/protocol';
import { createDrawGame } from './draw';
import { createFunnyGame } from './funny';
import { createQuizGame } from './quiz';
import type { Game, GameContext, GameOptions } from './types';

interface GameDefinition extends GameInfo {
  create?: (ctx: GameContext, options: GameOptions) => Game;
}

const GAMES: GameDefinition[] = [
  {
    id: 'quiz',
    title: 'Викторина',
    description: '10 вопросов: чем быстрее верный ответ, тем больше очков',
    enabled: true,
    minPlayers: 2,
    create: (ctx, options) => createQuizGame(ctx, options.quiz),
  },
  {
    id: 'draw',
    title: 'Рисовалка',
    description: 'Рисуем по заданию, остальные угадывают',
    enabled: true,
    minPlayers: 3,
    create: (ctx, options) => createDrawGame(ctx, options.draw),
  },
  {
    id: 'funny',
    title: 'Смешные ответы',
    description: 'Придумайте самый смешной ответ, а все проголосуют',
    enabled: true,
    minPlayers: 3,
    create: (ctx, options) => createFunnyGame(ctx, options.funny),
  },
];

export function listGames(): GameInfo[] {
  return GAMES.map(({ id, title, description, enabled, minPlayers }) => ({ id, title, description, enabled, minPlayers }));
}

export function findGame(id: string): GameDefinition | undefined {
  return GAMES.find((g) => g.id === id);
}
