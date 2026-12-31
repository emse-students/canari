import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';

import { Quiz } from './quiz.entity';
import type { ValidQuestion } from '../canaquiz-question';
import type { CanaquizGameMode, CanaquizGameStatus } from '../canaquiz-game.constants';

/** A question frozen into a game: the quiz's question with its time limit resolved. */
export type GameQuestion = Omit<ValidQuestion, 'timeLimitSec'> & { timeLimitSec: number | null };

/**
 * One run of a quiz (migration 211). The state machine and the server-held timer live here; the
 * questions are a snapshot, so editing the quiz never changes a game in progress.
 */
@Entity('quiz_games')
@Index('quiz_games_live_code', ['code'], { unique: true, where: `"status" <> 'finished'` })
export class QuizGame {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'quiz_games_pkey' })
  id: string;

  @Column({ type: 'uuid' })
  @Index('quiz_games_quiz')
  quizId: string;

  /** The RESTRICT the migration declares (a quiz is soft-deleted, so a played game keeps its quiz). */
  @ManyToOne(() => Quiz, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'quizId', foreignKeyConstraintName: 'quiz_games_quizId_fkey' })
  quiz?: Quiz;

  @Column({ type: 'varchar', length: 255 })
  hostId: string;

  @Column({ type: 'varchar', length: 6 })
  code: string;

  @Column({ type: 'varchar', length: 20, default: 'projector_phones' })
  mode: CanaquizGameMode;

  @Column({ type: 'varchar', length: 20, default: 'lobby' })
  status: CanaquizGameStatus;

  /** The step of an open brainstorm question (collect, group, vote); null for every other question (migration 267). */
  @Column({ type: 'varchar', length: 8, nullable: true })
  phase: 'collect' | 'group' | 'vote' | null;

  /** The question in play; -1 in the lobby. */
  @Column({ type: 'int', default: -1 })
  currentIndex: number;

  @Column({ type: 'timestamptz', nullable: true })
  questionOpenedAt: Date | null;

  /** Null for a slide, which has no timer. */
  @Column({ type: 'timestamptz', nullable: true })
  questionClosesAt: Date | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  questions: GameQuestion[];

  /** The host's choice at launch: a visitor with no account may join with the code (migration 214). */
  @Column({ type: 'boolean', default: false })
  guestsAllowed: boolean;

  /** The host's choice at launch: every player picks a pseudonym, a member is not shown by their name. */
  @Column({ type: 'boolean', default: false })
  pseudonyms: boolean;

  /** The host closed the lobby: no NEW player joins, one already in the game may still rejoin. */
  @Column({ type: 'boolean', default: false })
  joinsClosed: boolean;

  /** What the 30-day results sweep (slice 4) keys on, with `createdAt` for a game never finished. */
  @Column({ type: 'timestamptz', nullable: true })
  finishedAt: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  @Index('quiz_games_created')
  createdAt: Date;

  /** Written by the service from its clock on every transition: the staleness of a forgotten game. */
  @Column({ type: 'timestamptz', default: () => 'now()' })
  updatedAt: Date;
}
