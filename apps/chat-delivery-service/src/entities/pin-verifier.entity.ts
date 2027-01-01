import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Unique } from 'typeorm';

/**
 * Stores a cryptographic verifier derived from the user's local PIN or biometric
 * secret. The verifier is used during device sync to confirm that the new device
 * is being authorised by the legitimate account owner without transmitting the
 * raw PIN. There is at most one row per user; it is replaced on PIN change.
 */
@Entity()
@Unique(['userId'])
export class PinVerifier {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** User this PIN verifier belongs to. */
  @Column({ type: 'varchar', length: 255 })
  userId: string;

  /**
   * What the account's PIN is checked against, in the form {@link verifierScheme} names: empty for
   * the placeholder, a marker, the client's verifier, or its peppered Argon2id.
   */
  @Column()
  verifier: string;

  /** The form of {@link verifier}: `raw` or `argon2id-v1` (`utils/pin-verifier-hash.ts`). */
  @Column({ type: 'varchar', length: 16, default: 'raw' })
  verifierScheme: string;

  /** Per-user random salt for PBKDF2-based PIN verifier derivation. */
  @Column({ type: 'varchar', length: 32, nullable: true })
  salt: string | null;

  @CreateDateColumn()
  registeredAt: Date;
}
