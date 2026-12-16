import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { DECLARE_EVENTS } from '../minesweeper.achievements';

/**
 * An event the phone declares. The wire names the EVENT (`DECLARE_EVENTS`), never an achievement, and a refusal does not
 * list the events. The server checks that, for the ones tied to a game, the ranked challenge exists, is the caller's and
 * was started (`MinesweeperAchievementsService.declare`).
 */
export class DeclareAchievementDto {
  @IsIn(Object.keys(DECLARE_EVENTS), { message: 'event is not a declarable event' })
  event!: string;

  @IsOptional()
  @IsUUID()
  challengeId?: string;
}
