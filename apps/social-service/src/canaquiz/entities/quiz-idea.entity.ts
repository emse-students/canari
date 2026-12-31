import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { QuizGame } from './quiz-game.entity';
import { QuizPlayer } from './quiz-player.entity';

/**
 * One idea of a brainstorm question (migration 267). `groupId` is the group the idea sits in: drawn by
 * the server when the collect step closes, moved by the host in the group step. A hidden idea reaches
 * no list, no vote and no result.
 */
@Entity('quiz_ideas')
@Index('quiz_ideas_game_question', ['gameId', 'questionIndex'])
export class QuizIdea {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'quiz_ideas_pkey' })
  id: string;

  @Column({ type: 'uuid' })
  gameId: string;

  @ManyToOne(() => QuizGame, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'gameId', foreignKeyConstraintName: 'quiz_ideas_gameId_fkey' })
  game?: QuizGame;

  @Column({ type: 'int' })
  questionIndex: number;

  @Column({ type: 'uuid' })
  @Index('quiz_ideas_player')
  playerId: string;

  @ManyToOne(() => QuizPlayer, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'playerId', foreignKeyConstraintName: 'quiz_ideas_playerId_fkey' })
  player?: QuizPlayer;

  @Column({ type: 'varchar', length: 100 })
  text: string;

  @Column({ type: 'int', default: 0 })
  groupId: number;

  @Column({ type: 'timestamptz', nullable: true })
  hiddenAt: Date | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt: Date;
}
