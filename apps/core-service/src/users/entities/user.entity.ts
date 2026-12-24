import { Entity, Column, PrimaryColumn } from 'typeorm';
import type { Campus, CursusEntry, Post } from '../miconnect-profile';
import type { StoredMailClass } from '../mail-class';

/** TypeORM entity representing a Canari user, keyed by their OIDC subject. */
@Entity('users')
export class User {
  /** OIDC `sub` - not necessarily a UUID string. */
  @PrimaryColumn({ type: 'varchar', length: 255 })
  id!: string;

  @Column({ type: 'varchar', nullable: true })
  displayName?: string | null;

  @Column({ type: 'varchar', nullable: true })
  firstName?: string | null;

  @Column({ type: 'varchar', nullable: true })
  lastName?: string | null;

  @Column({ type: 'int', nullable: true })
  promo?: number | null;

  @Column({ type: 'varchar', nullable: true })
  formation?: string | null;

  /**
   * MiConnect profile, replaced wholesale by the OIDC callback at every sign-in (WP3). `promo` and
   * `formation` above are derived from the first `cursus` entry until every consumer reads it.
   */
  @Column({ type: 'varchar', length: 36, nullable: true })
  miconnectUuid?: string | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  campus?: Campus | null;

  @Column({ type: 'jsonb', default: () => `'[]'::jsonb` })
  cursus?: CursusEntry[];

  @Column({ type: 'text', array: true, default: () => `'{}'` })
  posts?: Post[];

  /**
   * The `alumni_linked` claim of the last sign-in (D44, migration 028): `null` is unknown (the
   * provider did not say), never "not linked". Served to its owner only, for the reminder banner.
   */
  @Column({ type: 'boolean', nullable: true })
  alumniLinked?: boolean | null;

  /**
   * The class of the school address MiConnect sent at the last sign-in GRANTED `school_mail`
   * (migration 032; any other sign-in leaves it): `student`, `staff`, `none` - that sign-in carried
   * no school address, so the account can never have one (`NO_SCHOOL_MAIL`, mail-client D10) - or
   * `null`: no granted sign-in has reached it yet. Never the address (charter principle 1). Read by
   * the mail relay's admission (`InternalMailController`) and by the sign-in answer.
   */
  @Column({ type: 'varchar', length: 16, nullable: true })
  mailClass?: StoredMailClass | null;

  /**
   * A KEYED DIGEST of that same school address (migration 040, `school-mail-digest.ts`), written by
   * the same sign-ins: how a mail sender is matched to a member without Canari keeping the address.
   * Never served to any client - only the match it answers (`UsersService.mailSendersOf`).
   */
  @Column({ type: 'varchar', length: 64, nullable: true })
  schoolMailDigest?: string | null;

  @Column({ type: 'text', nullable: true })
  bio?: string | null;

  /**
   * Legacy plaintext personal notepad. Read-only now: it exists so a note written
   * before the notepad was encrypted can be handed back once, re-encrypted by the
   * client and cleared. Never exposed in public projections.
   */
  @Column({ type: 'text', nullable: true })
  notes?: string | null;

  /**
   * Personal notepad as opaque AES-256-GCM ciphertext (base64), encrypted and
   * decrypted by the client. Same shape as an association's `notesCiphertext`.
   */
  @Column({ type: 'text', nullable: true })
  notesCiphertext?: string | null;

  /**
   * Per-user key for {@link notesCiphertext}, 32 bytes hex, generated on first
   * use and served only to the owner. It is kept server-side BY DESIGN, so a
   * forgotten PIN never costs the user their notes (charter principle 2); it is
   * NOT zero-knowledge, and the notes are protected only as far as the database
   * and this service are.
   */
  @Column({ type: 'varchar', nullable: true })
  notesKey?: string | null;

  @Column({ type: 'boolean', default: false })
  admin?: boolean;

  /**
   * WHEN A PLATFORM ADMIN SUSPENDED THIS ACCOUNT, or null for a live one (migration 051). The ONE
   * durable fact `/api/auth/verify`, the refresh, the sign-in and the restore read to refuse it
   * (docs/wiki/services/account-suspension.md). Cleared with {@link suspensionReason} by a lift.
   */
  @Column({ type: 'timestamptz', nullable: true })
  suspendedAt?: Date | null;

  /** The text the suspended person is shown (the admin wrote it for them); null when not suspended. */
  @Column({ type: 'text', nullable: true })
  suspensionReason?: string | null;

  @Column({ type: 'timestamp', default: () => 'CURRENT_TIMESTAMP' })
  createdAt?: Date;

  @Column({
    type: 'timestamp',
    default: () => 'CURRENT_TIMESTAMP',
    onUpdate: 'CURRENT_TIMESTAMP',
  })
  updatedAt?: Date;
}
