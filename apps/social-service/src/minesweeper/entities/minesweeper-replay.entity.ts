import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';
import type { TimedMove } from '../minesweeper.timings';

/**
 * The timed move log of one verified win, kept for a moderator to replay (`replay` in the service).
 * One row per score and `ON DELETE CASCADE` from it (migration 175): removing a score, or erasing
 * the account that owns it, removes the replay with it.
 */
@Entity('minesweeper_replays')
export class MinesweeperReplay {
  @PrimaryColumn({ type: 'uuid' })
  scoreId!: string;

  /**
   * Every dig and flag in order, `t` in ms from the first dig, in `movePacking.ts`'s text form (migration 204).
   * Null only on a row an older image wrote between that migration and this build.
   */
  @Column({ type: 'text', nullable: true })
  packedMoves!: string | null;

  /**
   * The log as jsonb, from before migration 204: kept on every row written before it (so an older image still
   * reads them) and no longer written. To be dropped by a later migration.
   */
  @Column({ type: 'jsonb', nullable: true })
  moves!: TimedMove[] | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
