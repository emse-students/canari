import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { DECLARABLE_IDS } from '../minesweeper.achievements';

/**
 * An achievement the phone declares. The server checks the id is declarable and, for the ones tied to a game, that the
 * ranked challenge exists, is the caller's and was started (`MinesweeperAchievementsService.declare`).
 */
export class DeclareAchievementDto {
  @IsIn([...DECLARABLE_IDS])
  id!: string;

  @IsOptional()
  @IsUUID()
  challengeId?: string;
}
