import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AssociationsModule } from '../associations/associations.module';
import { CanaquizController } from './canaquiz.controller';
import { CanaquizService } from './canaquiz.service';
import {
  CanaquizClock,
  CanaquizEvents,
  LoggingCanaquizEvents,
  SystemCanaquizClock,
} from './canaquiz-events';
import { CanaquizEnabledGuard } from './canaquiz-enabled.guard';
import { CanaquizGameController } from './canaquiz-game.controller';
import { CanaquizGameService } from './canaquiz-game.service';
import { QuizAnswer } from './entities/quiz-answer.entity';
import { QuizGame } from './entities/quiz-game.entity';
import { QuizPlayer } from './entities/quiz-player.entity';
import { QuizQuestion } from './entities/quiz-question.entity';
import { Quiz } from './entities/quiz.entity';

/** CanaQuiz: quizzes anyone can author and run live; docs/wiki/frontend/modules/canaquiz.md. */
@Module({
  imports: [
    TypeOrmModule.forFeature([Quiz, QuizQuestion, QuizGame, QuizPlayer, QuizAnswer]),
    AssociationsModule,
  ],
  controllers: [CanaquizController, CanaquizGameController],
  providers: [
    CanaquizService,
    CanaquizGameService,
    CanaquizEnabledGuard,
    { provide: CanaquizClock, useClass: SystemCanaquizClock },
    { provide: CanaquizEvents, useClass: LoggingCanaquizEvents },
  ],
})
export class CanaquizModule {}
