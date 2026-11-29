import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * The last round of the iPhone's periodic mail-check push that a replica CLAIMED (migration 060;
 * `utils/mail-check.ts`, `claimMailCheckRound`). ONE row (`id = 1`): the claim is a compare-and-set
 * on it, so of every replica ticking in one round exactly one sends it, and a process restarted inside
 * a round does not send it again. It names no account and no device.
 */
@Entity('mail_check_round')
export class MailCheckRound {
  /** Always 1: the table holds one row. */
  @PrimaryColumn({ type: 'smallint' })
  id: number;

  /**
   * The round last claimed: the database clock's epoch seconds divided by the period
   * (`MAIL_CHECK_PERIOD_SECONDS`), floored. A bigint, read as a string by the driver.
   */
  @Column({ type: 'bigint' })
  round: string;
}
