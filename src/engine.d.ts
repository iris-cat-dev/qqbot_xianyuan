import type { Game, GameOptions } from './domain';

export * from './domain';
export * from './host';

export function createGame(options: GameOptions): Game;
