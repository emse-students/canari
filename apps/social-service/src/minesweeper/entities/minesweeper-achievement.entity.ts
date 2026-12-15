import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * One achievement EARNED by one player (migration 216): the primary key (player, id, tier) makes the award
 * idempotent. Nothing is stored for a loss. `scoreId` is the verified ranked win that earned it; the database
 * deletes the row with that score. The service reconciles the others against the surviving scores.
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
