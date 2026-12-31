import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { QuizGame } from './quiz-game.entity';
import { QuizPlayer } from './quiz-player.entity';

/** One vote of a player for a group of a brainstorm question (migration 267), at most 3 per player. */
@Entity('quiz_idea_votes')
@Index('quiz_idea_votes_player_group', ['gameId', 'questionIndex', 'playerId', 'groupId'], {
  unique: true,
})
export class QuizIdeaVote {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'quiz_idea_votes_pkey' })
  id: string;

  @Column({ type: 'uuid' })
  gameId: string;

  @ManyToOne(() => QuizGame, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'gameId', foreignKeyConstraintName: 'quiz_idea_votes_gameId_fkey' })
  game?: QuizGame;

  @Column({ type: 'int' })
  questionIndex: number;

  @Column({ type: 'uuid' })
  @Index('quiz_idea_votes_player')
  playerId: string;

  @ManyToOne(() => QuizPlayer, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'playerId', foreignKeyConstraintName: 'quiz_idea_votes_playerId_fkey' })
  player?: QuizPlayer;

  @Column({ type: 'int' })
  groupId: number;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt: Date;
}
