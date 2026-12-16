import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { DECLARE_EVENTS } from '../minesweeper.achievements';

/**
 * A fact the phone reports (`DECLARE_EVENTS`): the server maps it to the achievement it settles, checks it is
 * declarable and, for the ones tied to a game, that the ranked challenge exists, is the caller's and was started
 * (`MinesweeperAchievementsService.declare`).
 */
export class DeclareAchievementDto {
  @IsIn(Object.keys(DECLARE_EVENTS))
  event!: string;

  @IsOptional()
  @IsUUID()
  challengeId?: string;
}
