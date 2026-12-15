import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { QuizGame } from './quiz-game.entity';
import { QuizPlayer } from './quiz-player.entity';

/** A player's answer to one question: at most one row per (game, question, player). */
@Entity('quiz_answers')
@Index('quiz_answers_game_question_player', ['gameId', 'questionIndex', 'playerId'], {
  unique: true,
})
export class QuizAnswer {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'quiz_answers_pkey' })
  id: string;

  @Column({ type: 'uuid' })
  gameId: string;

  @ManyToOne(() => QuizGame, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'gameId', foreignKeyConstraintName: 'quiz_answers_gameId_fkey' })
  game?: QuizGame;

  @Column({ type: 'int' })
  questionIndex: number;

  @Column({ type: 'uuid' })
  playerId: string;

  @ManyToOne(() => QuizPlayer, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'playerId', foreignKeyConstraintName: 'quiz_answers_playerId_fkey' })
  player?: QuizPlayer;

  @Column({ type: 'jsonb' })
  answer: Record<string, unknown>;

  /** Null for a poll (no right answer). */
  @Column({ type: 'boolean', nullable: true })
  correct: boolean | null;

  @Column({ type: 'int', default: 0 })
  points: number;

  /** Server time from the question's opening to the answer's receipt. */
  @Column({ type: 'int' })
  elapsedMs: number;

  @Column({ type: 'timestamptz' })
  answeredAt: Date;

  /** Set when the host hid this typed text: it reaches no list and no result (the points stay). */
  @Column({ type: 'timestamptz', nullable: true })
  textHiddenAt: Date | null;
}
