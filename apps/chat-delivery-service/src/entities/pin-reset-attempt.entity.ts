import { Entity, PrimaryColumn, Column, CreateDateColumn } from 'typeorm';

/**
 * THE FATE OF ONE "FORGOT PIN" RESET ATTEMPT, decided once and kept (migration 060).
 *
 * A client that lost the answer to `POST pin-reset` used to decide what the server did from the
 * account's salt alone: the same salt rolled its local state back, another one committed. Two things
 * no salt can say: whether the request is still IN FLIGHT and may land after the rollback (the PIN
 * then deleted under a device that had just put its state back), and whether a changed salt came
 * from THIS attempt or from another device's reset. The client now names each attempt (`attempt`, 64
 * hex: the first 32 are the salt fingerprint it was asked against, the last 32 a random nonce) and the
 * server keeps one row per attempt:
 *
 * - `applied` - written in the SAME transaction that deletes the account's verifier, so the row
 *   exists exactly when this attempt reset the PIN;
 * - `fenced` - written by `POST pin-reset-fence` when the client settles an attempt that had not
 *   applied: from then on that attempt is refused if it ever arrives.
 *
 * The primary key decides the race between the two: whichever insert commits first is the fate.
 * Durable state, never a clock. Deleted with the account.
 */
@Entity('pin_reset_attempt')
export class PinResetAttempt {
  /** The account the attempt was made for. */
  @PrimaryColumn({ type: 'varchar', length: 255 })
  userId: string;

  /** The client's attempt id: salt fingerprint prefix (32 hex) + random nonce (32 hex). */
  @PrimaryColumn({ type: 'char', length: 64 })
  attempt: string;

  /** `applied` (this attempt reset the PIN) or `fenced` (it never may). */
  @Column({ type: 'varchar', length: 8 })
  state: 'applied' | 'fenced';

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
