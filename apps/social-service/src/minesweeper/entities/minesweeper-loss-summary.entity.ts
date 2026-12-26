import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * What a LOST or LEFT ranked game leaves on the server (migration 254): the phone's summary, never the moves. One row
 * per challenge, so a summary sent twice is stored once. Read only for the player's own stats screen.
 */
@Entity('minesweeper_loss_summaries')
export class MinesweeperLossSummary {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'minesweeper_loss_summaries_pkey',
  })
  challengeId!: string;

  @Index('idx_minesweeper_loss_summaries_user')
  @Column({ type: 'varchar', length: 255 })
  userId!: string;

  @Column({ type: 'int' })
  durationMs!: number;

  /** Safe cells opened. */
  @Column({ type: 'int' })
  cellsOpened!: number;

  /** Mines the player flagged right. */
  @Column({ type: 'int' })
  minesFound!: number;

  /** Flags the player put on the board (lifts are not subtracted). */
  @Column({ type: 'int' })
  flagsPlaced!: number;

  /** The share of the safe cells opened, a whole percent below 100: computed by the server, never taken from the phone. */
  @Column({ type: 'smallint' })
  clearedPercent!: number;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;
}
