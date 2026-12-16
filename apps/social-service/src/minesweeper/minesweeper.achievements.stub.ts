import type { MinesweeperAchievementsService } from './minesweeper.achievements.service';

/**
 * An achievements service that awards nothing, for the specs that exercise something else of
 * `MinesweeperService` (the real one is covered by `minesweeper.achievements.spec.ts`).
 */
export const noAchievements = {
  judgeNewWin: async () => [],
  reconcile: async () => [],
  lockPlayer: async () => undefined,
  view: async () => ({ earned: [], lockedSecrets: 0, total: 0 }),
  declare: async () => [],
} as unknown as MinesweeperAchievementsService;
