import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { QuizGame } from './quiz-game.entity';

/**
 * Someone playing a game. `userId` is null for a guest (slice 3), who has only a pseudonym; `points`
 * and `streak` are the running totals, written when a scored question closes.
 */
@Entity('quiz_players')
@Index('quiz_players_game_user', ['gameId', 'userId'], {
  unique: true,
  where: '"userId" IS NOT NULL',
})
export class QuizPlayer {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'quiz_players_pkey' })
  id: string;

  @Column({ type: 'uuid' })
  @Index('quiz_players_game')
  gameId: string;

  @ManyToOne(() => QuizGame, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'gameId', foreignKeyConstraintName: 'quiz_players_gameId_fkey' })
  game?: QuizGame;

  @Column({ type: 'varchar', length: 255, nullable: true })
  userId: string | null;

  @Column({ type: 'varchar', length: 30 })
  pseudonym: string;

  @Column({ type: 'int', default: 0 })
  points: number;

  /** Consecutive correct answers on scored questions; a wrong or missing one resets it. */
  @Column({ type: 'int', default: 0 })
  streak: number;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  joinedAt: Date;

  /** Set when the host removed the player from the lobby; the row stays so the phone can say so. */
  @Column({ type: 'timestamptz', nullable: true })
  removedAt: Date | null;

  /** Set when the host hid this pseudonym: it reaches no other client, ranking or result. */
  @Column({ type: 'timestamptz', nullable: true })
  nameHiddenAt: Date | null;

  /** A GUEST's character spec (a member's is read from the account), validated at join. */
  @Column({ type: 'jsonb', nullable: true })
  character: Record<string, number> | null;
}
