import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MinesweeperAchievement } from './entities/minesweeper-achievement.entity';
import { MinesweeperBan } from './entities/minesweeper-ban.entity';
import { MinesweeperChallenge } from './entities/minesweeper-challenge.entity';
import { MinesweeperLossSummary } from './entities/minesweeper-loss-summary.entity';
import { MinesweeperMedalPrefs } from './entities/minesweeper-medal-prefs.entity';
import { MinesweeperReplay } from './entities/minesweeper-replay.entity';
import { MinesweeperScore } from './entities/minesweeper-score.entity';
import { MinesweeperController } from './minesweeper.controller';
import { MinesweeperAchievementsService } from './minesweeper.achievements.service';
import {
  MinesweeperFactsScheduler,
  MinesweeperRarityScheduler,
} from './minesweeper.facts.scheduler';
import { MinesweeperMedalsService } from './minesweeper.medals.service';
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
      MinesweeperMedalPrefs,
      MinesweeperLossSummary,
    ]),
  ],
  controllers: [MinesweeperController],
  providers: [
    MinesweeperService,
    MinesweeperAchievementsService,
    MinesweeperMedalsService,
    MinesweeperPlayerService,
    MinesweeperFactsScheduler,
    MinesweeperRarityScheduler,
  ],
})
export class MinesweeperModule {}
