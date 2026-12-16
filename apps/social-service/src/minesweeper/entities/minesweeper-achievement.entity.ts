import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { MinesweeperScore } from './minesweeper-score.entity';

/**
 * One achievement EARNED by one player (migration 217): the primary key (player, id, tier) makes the award
 * idempotent. Nothing is stored for a loss. `scoreId` is the verified ranked win that credited it; the database
 * sets it NULL when that score is removed, and the service (under the player's lock) re-credits the row to another
 * win that still justifies it, keeping `earnedAt`, or revokes it. Only the service writes the table.
 */
@Entity('minesweeper_achievements')
export class MinesweeperAchievement {
  @PrimaryColumn({
    type: 'varchar',
    length: 255,
    primaryKeyConstraintName: 'minesweeper_achievements_pkey',
  })
  userId!: string;

  @PrimaryColumn({
    type: 'varchar',
    length: 32,
    primaryKeyConstraintName: 'minesweeper_achievements_pkey',
  })
  achievement!: string;

  @PrimaryColumn({
    type: 'smallint',
    default: () => '0',
    primaryKeyConstraintName: 'minesweeper_achievements_pkey',
  })
  tier!: number;

  @Index('IDX_minesweeper_achievements_score')
  @Column({ type: 'uuid', nullable: true })
  scoreId!: string | null;

  /** Names the foreign key the migration declares (ON DELETE SET NULL), so the ORM schema and the chain agree. */
  @ManyToOne(() => MinesweeperScore, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({
    name: 'scoreId',
    foreignKeyConstraintName: 'minesweeper_achievements_scoreId_fkey',
  })
  score?: MinesweeperScore | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  earnedAt!: Date;
}
