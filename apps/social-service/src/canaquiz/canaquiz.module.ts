import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AssociationsModule } from '../associations/associations.module';
import { CanaquizController } from './canaquiz.controller';
import { CanaquizService } from './canaquiz.service';
import { CanaquizEnabledGuard } from './canaquiz-enabled.guard';
import { QuizQuestion } from './entities/quiz-question.entity';
import { Quiz } from './entities/quiz.entity';

/** CanaQuiz: quizzes anyone can author and (from slice 3) run live; docs/wiki/frontend/modules/canaquiz.md. */
@Module({
  imports: [TypeOrmModule.forFeature([Quiz, QuizQuestion]), AssociationsModule],
  controllers: [CanaquizController],
  providers: [CanaquizService, CanaquizEnabledGuard],
})
export class CanaquizModule {}
