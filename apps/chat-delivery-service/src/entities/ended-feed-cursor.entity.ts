import { Entity, PrimaryColumn, Column, UpdateDateColumn } from 'typeorm';

/** Both key columns: the person and the device, one constraint name for the composite key. */
const KEY = {
  type: 'varchar',
  length: 255,
  primaryKeyConstraintName: 'PK_dm_ended_feed_cursors',
} as const;

/**
 * One device's cursor into its person's endings feed (migration 066): the highest
 * `dm_group_endings.id` the device CONSUMED. It moves only when the device acknowledges
 * (`POST mls/users/:userId/ended-groups/ack`), never when the feed is merely read, so an answer
 * that is lost on the way is served again.
 *
 * Created on a device's FIRST read at the person's current head: a new device holds no banner, so
 * it is owed none of the past.
 */
@Entity('dm_ended_feed_cursors')
export class EndedFeedCursor {
  @PrimaryColumn(KEY)
  userId: string;

  @PrimaryColumn(KEY)
  deviceId: string;

  /** The highest consumed ending id; a bigint, read as a string by the driver. */
  @Column({ type: 'bigint', default: 0 })
  ackedThrough: string;

  /** Diagnostic only. */
  @UpdateDateColumn()
  updatedAt: Date;
}
