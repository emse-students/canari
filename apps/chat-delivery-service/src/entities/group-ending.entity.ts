import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

/** Why a person's conversation ended, as the delivery service knows it. */
export type GroupEndingReason = 'deleted' | 'excluded';

/**
 * One POSITIVE fact that a conversation ended for a person (migration 066): the group was deleted
 * (tombstoned) while they were a member, or their seat was removed (an exclusion, or their own
 * leave - the reader drops the second through their dismissal marker).
 *
 * **WHY IT EXISTS.** `GET mls/users/:userId/groups` lists live groups only, so a device that boots
 * and finds a conversation gone cannot tell "ended while the app was closed" from "the list was
 * incomplete". The native banner of such a conversation stood until swiped. This table is the
 * server-side record of the ending itself, served once per catch-up through
 * `GET mls/users/:userId/ended-groups` and consumed with a per-device cursor
 * ({@link EndedFeedCursor}).
 *
 * `id` is a SEQUENCE, never a clock: the cursor is "the highest id this device consumed". Not owned
 * by the group (it must outlive the tombstone's cleared rows) and not a membership: it carries no
 * content, only who, which conversation and why. Deleted with the account; pruned once every device
 * of the person has consumed it.
 */
@Entity('dm_group_endings')
@Index('IDX_dm_group_endings_user', ['userId', 'id'])
export class GroupEnding {
  /** Monotonic sequence; a bigint, read as a string by the driver. */
  @PrimaryGeneratedColumn('increment', {
    type: 'bigint',
    primaryKeyConstraintName: 'PK_dm_group_endings',
  })
  id: string;

  /** The person whose conversation ended. */
  @Column({ type: 'varchar', length: 255 })
  userId: string;

  /** The conversation. Text, not a foreign key: the row outlives the group's owned rows. */
  @Column({ type: 'varchar', length: 255 })
  groupId: string;

  /** `deleted` or `excluded`. */
  @Column({ type: 'varchar', length: 16 })
  reason: GroupEndingReason;

  /** Diagnostic only - nothing is decided on it. */
  @CreateDateColumn()
  createdAt: Date;
}
