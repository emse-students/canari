import { Check, Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** Who erased a bio: the platform admin, or a BDE moderator of one of the person's spaces. */
export type BioErasureActorRole = 'platform-admin' | 'bde-moderator';

/** The place a moderator acted from: what acted, never who. `null` when none was captured. */
export type BioErasurePlace = { kind: string; name: string | null } | null;

/**
 * One moderator's erasure of a bio (owner, 2026-11-15, decision 16; migration `035_bio_erasures.sql`).
 *
 * RECORDED AND RECOVERABLE (lead, 2026-11-30): the erased text is kept so a wrongful erasure can be put
 * back by hand - FOR 90 DAYS (`BioErasureRetentionService`), then the text is blanked and the row stays. Written
 * in the same transaction as `users.bio = NULL`. It lives as long as the target's
 * account and goes with it (`bio_erasures_target`); the actor's id is blanked when THEIR account goes.
 * No foreign key: `users.id` is the OIDC subject.
 */
@Entity('bio_erasures')
@Index('IDX_bio_erasures_target_at', ['targetUserId', 'erasedAt'])
// Migration 042 orders the owed rows `lastTriedAt NULLS FIRST`; a `TYPEORM_SYNCHRONIZE=1` boot cannot express
// NULLS FIRST (as `post-notification.entity.ts` cannot say DESC) and builds the plain ascending index.
@Index('IDX_bio_erasures_untold', ['lastTriedAt', 'erasedAt'], { where: '"toldAt" IS NULL' })
@Check('CHK_bio_erasures_actor_role', `"actorRole" IN ('platform-admin', 'bde-moderator')`)
export class BioErasure {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 255 })
  targetUserId!: string;

  @Column({ type: 'varchar', length: 255 })
  actorUserId!: string;

  @Column({ type: 'varchar', length: 32 })
  actorRole!: BioErasureActorRole;

  /**
   * The text that was erased, whole - for 90 days (`BioErasureRetentionService`), then '' (the row stays).
   * Personal data: also deleted with the target's account.
   */
  @Column({ type: 'text' })
  erasedBio!: string;

  /** Why it was erased; required. */
  @Column({ type: 'text' })
  reason!: string;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  erasedAt!: Date;

  /**
   * When social-service answered that the person was told (migration `042`); NULL while the notice is
   * owed. The durable state of the retry: `BioErasureNoticeService` asks for every NULL row, and the
   * question is idempotent on `id`.
   */
  @Column({ type: 'timestamptz', nullable: true })
  toldAt!: Date | null;

  /**
   * The kind of place the moderator acted from (`platform`, `bde`, `institution`, `moderation`), read when
   * the authority was proven and kept so the notice never re-resolves it. NULL: none was captured.
   */
  @Column({ type: 'varchar', length: 16, nullable: true })
  placeKind!: string | null;

  /** The BDE's or institution's name, with {@link placeKind}. */
  @Column({ type: 'text', nullable: true })
  placeName!: string | null;

  /**
   * Whether the moderator was told, by the dialog, that the person reads the reason. FALSE (the default,
   * and what an older build or core writes) sends the notice WITHOUT the reason: consent is a fact of the
   * act, not an assumption of the telling.
   */
  @Column({ type: 'boolean', default: false })
  reasonShown!: boolean;

  /** How many times the telling failed; the sweep escalates after a few. */
  @Column({ type: 'int', default: 0 })
  attempts!: number;

  /** When the telling was last tried; the sweep takes the least recently tried first. */
  @Column({ type: 'timestamptz', nullable: true })
  lastTriedAt!: Date | null;
}
