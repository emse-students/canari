import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MinesweeperAchievement } from './entities/minesweeper-achievement.entity';
import { MinesweeperBan } from './entities/minesweeper-ban.entity';
import { MinesweeperChallenge } from './entities/minesweeper-challenge.entity';
import { MinesweeperReplay } from './entities/minesweeper-replay.entity';
import { MinesweeperScore } from './entities/minesweeper-score.entity';
import { MinesweeperController } from './minesweeper.controller';
import { MinesweeperAchievementsService } from './minesweeper.achievements.service';
import { MinesweeperFactsScheduler } from './minesweeper.facts.scheduler';
import { MinesweeperPlayerService } from './minesweeper.player.service';
import { MinesweeperService } from './minesweeper.service';

/** Ranked Minesweeper challenges, verified scores, and leaderboard. */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      MinesweeperChallenge,
      MinesweeperScore,
      MinesweeperBan,
      MinesweeperReplay,
      MinesweeperAchievement,
    ]),
  ],
  controllers: [MinesweeperController],
  providers: [
    MinesweeperService,
    MinesweeperAchievementsService,
    MinesweeperPlayerService,
    MinesweeperFactsScheduler,
  ],
})
export class MinesweeperModule {}
