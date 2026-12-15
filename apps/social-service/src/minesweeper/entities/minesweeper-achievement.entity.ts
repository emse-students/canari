import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * One achievement EARNED by one player (migration 217): the primary key (player, id, tier) makes the award
 * idempotent. Nothing is stored for a loss. `scoreId` is the verified ranked win that credited it; the database
 * sets it NULL when that score is removed, and the service (under the player's lock) re-credits the row to another
 * win that still justifies it, keeping `earnedAt`, or revokes it. Only the service writes the table.
 */
@Entity('minesweeper_achievements')
export class MinesweeperAchievement {
  @PrimaryColumn({ type: 'varchar', length: 255 })
  userId!: string;

  @PrimaryColumn({ type: 'varchar', length: 32 })
  achievement!: string;

  @PrimaryColumn({ type: 'smallint', default: 0 })
  tier!: number;

  @Index()
  @Column({ type: 'uuid', nullable: true })
  scoreId!: string | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  earnedAt!: Date;
}
