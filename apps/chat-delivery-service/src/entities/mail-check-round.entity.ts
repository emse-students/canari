import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * The last slot of the iPhone's periodic mail-check push that a replica CLAIMED (migration 061;
 * `utils/mail-check.ts`, `claimMailCheckSlot`). ONE row (`id = 1`): the claim is a compare-and-set
 * on it, so of every replica ticking in one slot exactly one sends it, and a process restarted inside
 * a slot does not send it again. It names no account and no device.
 */
@Entity('mail_check_round')
export class MailCheckRound {
  /** Always 1: the table holds one row. */
  @PrimaryColumn({ type: 'smallint' })
  id: number;

  /**
   * The slot last claimed: the database clock's epoch seconds divided by the slot's length
   * (`MAIL_CHECK_SLOT_SECONDS`, ten), floored. Its round and its index in it follow (`mailCheckSlotParts`).
   * A bigint, read as a string by the driver.
   */
  @Column({ type: 'bigint' })
  slot: string;
}
