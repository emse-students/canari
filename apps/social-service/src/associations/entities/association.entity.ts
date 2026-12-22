import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  VirtualColumn,
} from 'typeorm';
import { isBdeAssociationSql } from '../../spaces/bde';
import type { LydiaReadinessCause } from '../lydia-readiness';

/** TypeORM entity representing a student association with optional payout account (Lydia). */
@Entity('associations')
export class Association {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  name: string;

  @Column({ unique: true })
  @Index()
  slug: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  /** Public-facing markdown body (optional). */
  @Column({ type: 'text', nullable: true })
  bioMarkdown: string | null;

  @Column({ type: 'varchar', nullable: true })
  logoUrl: string | null;

  /** Media-service UUID for GET /api/media/public/:id (opaque blob in Garage). */
  @Column({ type: 'uuid', nullable: true })
  logoMediaId: string | null;

  /** Lydia Business `vendor_token`. */
  @Column({ type: 'varchar', nullable: true })
  lydiaAccountId: string | null;

  @Column({ default: false })
  lydiaOnboardingComplete: boolean;

  /**
   * Why `lydiaOnboardingComplete` last changed (migration 118): `webhook-validated`, `admin`,
   * `request-refused` (Lydia's error 5 or 104 on a real `request/do`) or `request-blocked` (error 2701).
   * Written ONLY by `AssociationsService.setLydiaReadiness`, in the statement that flips the flag.
   */
  @Column({ type: 'varchar', length: 32, nullable: true, insert: false, update: false })
  lydiaReadinessCause: LydiaReadinessCause | null;

  /** When `lydiaReadinessCause` was written (migration 118). */
  @Column({ type: 'timestamptz', nullable: true, insert: false, update: false })
  lydiaReadinessAt: Date | null;

  /**
   * Lydia's own sentence for the refusal behind `lydiaReadinessCause` (migration 207), DISPLAYED to
   * the managers and never classified on. Null when ready, or when none was recorded. No token.
   */
  @Column({ type: 'varchar', length: 300, nullable: true, insert: false, update: false })
  lydiaReadinessDetail: string | null;

  /** The refusal cause an unproven VALIDATED cleared (migration 207); bounds the notice cycle. */
  @Column({ type: 'varchar', length: 20, nullable: true, insert: false, update: false })
  lydiaClearedRefusal: string | null;

  /**
   * The durable "enrolment in flight" marker (migration 118): set atomically BEFORE
   * `business/create`, cleared by the link or a typed refusal, left set by an unconfirmed create so
   * a second Business cannot be created until a global admin clears it. Raw SQL writes only.
   */
  @Column({ type: 'timestamptz', nullable: true, insert: false, update: false })
  lydiaEnrolmentStartedAt: Date | null;

  /**
   * The Responsable step's "in flight" marker (migration 118): claimed atomically before
   * `business/addcashier` (`AssociationsService.claimLydiaResponsable`), cleared by the record, a
   * typed refusal, the unlink or a global admin. Raw SQL writes only.
   */
  @Column({ type: 'timestamptz', nullable: true, insert: false, update: false })
  lydiaResponsableStartedAt: Date | null;

  /**
   * The random token written with that claim (migration 119): only a release or a record carrying
   * it clears the claim. Never returned to a client. Raw SQL writes only.
   */
  @Column({ type: 'uuid', nullable: true, insert: false, update: false, select: false })
  lydiaCashierClaimToken: string | null;

  /**
   * The vendor token `business/create` answered while the enrolment is in flight, recorded BEFORE
   * the key check and the link (migration 118): the one unknown token a `BUSINESS_VALIDATED` may be
   * retried for. Cleared by the link and every release of the marker. Raw SQL writes only.
   */
  @Column({ type: 'varchar', length: 256, nullable: true, insert: false, update: false })
  lydiaEnrolmentVendorToken: string | null;

  /**
   * The Lydia Business private token, ENCRYPTED (`common/secret-box.ts`, migration 100), that
   * verifies this association's `request/do` callbacks. Never reaches a browser: captured at
   * `business/create` (enrolment lot 1), answered decrypted to core-service alone. Kept out of every
   * TypeORM SELECT/INSERT/UPDATE (so no association read names it before migration 100 runs, and
   * no entity serialisation can ever carry it) - read and written by raw SQL only
   * (`AssociationsService.setLydiaAccountId`, `lydiaCallbackKey`).
   */
  @Column({ type: 'text', nullable: true, select: false, insert: false, update: false })
  lydiaBusinessKeyCiphertext?: string | null;

  /**
   * Lydia Business dashboard URL, returned once by `business/create` and never re-issuable -
   * stored so the treasurer can still reach it after
   * the creating session ends.
   */
  @Column({ type: 'varchar', nullable: true })
  lydiaDashboardUrl: string | null;

  /**
   * Parent association whose payout account receives this association's payments when
   * delegation is approved. Distinct from `parentAssociationId` (a promo list's owning BDE):
   * this one is purely financial routing + accounting access. Null when no delegation is set.
   * @see paymentDelegationStatus
   */
  @Column({ type: 'uuid', nullable: true })
  @Index()
  paymentParentAssociationId: string | null;

  /**
   * Lifecycle of the payment delegation link: `pending` (this association requested it, awaiting
   * the parent's approval) or `approved` (routing + accounting access are live). Null when no
   * delegation is set. A rejection/cancellation clears this and `paymentParentAssociationId`.
   */
  @Column({ type: 'varchar', length: 20, nullable: true })
  paymentDelegationStatus: 'pending' | 'approved' | null;

  /**
   * WHICH request a pending delegation is (migration 191): written by `requestPaymentDelegation` in
   * the transaction that writes the receiver's `delegation_requested` bell rows, which name it. NULL
   * on a request made before it existed - not told yet, claimed by the backfill
   * (`delegation-request-notice.ts`). `select: false`: only the notice reads it.
   */
  @Column({ type: 'timestamptz', nullable: true, select: false })
  paymentDelegationRequestedAt: Date | null;

  /**
   * True when this association is the BDE of at least one space, so its members may use the BDE-only
   * flags (VALIDATE_EVENTS, MANAGE_ASSO, MODERATE). READ-ONLY and derived from `spaces`
   * ("bdeAssociationId"): it is designated on the spaces page, never stored here (WP6c).
   */
  @VirtualColumn({ query: (alias) => `SELECT ${isBdeAssociationSql(alias)}` })
  isBDE: boolean;

  /**
   * Hex-encoded 32-byte master key for the association's document vault.
   * Derived per-document via HKDF(vaultKey, salt=docId). Null until the first
   * document is uploaded (generated lazily).
   */
  @Column({ type: 'varchar', length: 64, nullable: true })
  documentVaultKey: string | null;

  /**
   * Maximum total bytes the association may store in its document vault.
   * Default 500 MiB; adjustable by global admins.
   */
  @Column({ type: 'bigint', default: 524288000 })
  documentQuotaBytes: number;

  /**
   * Shared admin notepad, encrypted client-side with the document vault key
   * (AES-256-GCM, packed IV+ciphertext, base64). The server only stores opaque
   * ciphertext. Null/empty until first written.
   */
  @Column({ type: 'text', nullable: true })
  notesCiphertext: string | null;

  /** Hex color for calendar display (e.g. "#e83e8c"). Null → frontend falls back to generateAvatarColor. */
  @Column({ type: 'varchar', length: 7, nullable: true })
  color: string | null;

  /**
   * The colour of this BDE's NEUTRAL ("Campus") agenda events (owner, 2026-11-14), `#rrggbb`. Null
   * -> the derived Campus accent. Written only on a BDE (`AssociationsService.update`), carried on
   * a neutral row's payload (`neutralEventColor`), never on any other.
   */
  @Column({ type: 'varchar', length: 7, nullable: true })
  neutralEventColor: string | null;

  /**
   * Discriminates a regular association from a promo "list" and an institution. A list keeps the
   * shop, its cotisation, paid forms and the vault, but holds NO Lydia account of its own: it
   * collects only through an accepted payment delegation (`paymentParentAssociationId`). An
   * institution sells nothing. The table is `TYPE_EXCLUDED_FLAGS`, read by `collection-policy.ts`
   * (owner, 2026-11-02).
   */
  @Column({ type: 'varchar', length: 20, default: 'association' })
  type: 'association' | 'list' | 'institution';

  /** Lists only: the promotion year the list belongs to (e.g. 2027). Null for associations. */
  @Column({ type: 'int', nullable: true })
  promo: number | null;

  /**
   * THE GOVERNING PARENT (WP-D1, reform 2.2): the BDE this association or list depends on, or null
   * (the platform admin's). A BDE and an institution never have one, and a parent is always an
   * association governing at least one space - asked by `SpacesService.setParent` and enforced by
   * migration 131's triggers. Written by the platform admin only, journaled (`dependency_journal`).
   * ADDITIVE in WP-D1: nothing reads it for governance until WP-D2.
   */
  @Column({ type: 'uuid', nullable: true })
  parentAssociationId: string | null;

  /**
   * A DISPLAY-ONLY label (G3, migration 129): the body a list was made "for" when that body governs
   * no space (the BDS, the BDA) - shown as "liste pour le BDS" and granting no right. Distinct from
   * the governing parent above, which never names a body that governs nothing.
   */
  @Column({ type: 'uuid', nullable: true })
  displayParentAssociationId: string | null;

  /**
   * Lists only: optional second theme name. Some lists run two themes at once
   * (two names + two logos); this holds the second name. Null otherwise.
   */
  @Column({ type: 'varchar', length: 255, nullable: true })
  name2: string | null;

  /** Lists only: optional second theme logo (media-service UUID). Null otherwise. */
  @Column({ type: 'uuid', nullable: true })
  logoMediaId2: string | null;

  /** When true, the association is archived: shown under "Anciennes", hidden from "Mes associations". */
  @Column({ default: false })
  archived: boolean;

  /**
   * When this association's last live was ANNOUNCED (migration 139, WP-1b): the 6-hour limit on
   * live announcements reads and writes it in segment 0's claim (`LivesService.confirm`), because a
   * live row is deleted at its end. `select: false`: an internal clock, never served.
   */
  @Column({ type: 'timestamptz', nullable: true, select: false })
  lastLiveAnnouncedAt: Date | null;

  /** Public contact e-mail, shown on the trombinoscope export and the association page. */
  @Column({ type: 'varchar', length: 255, nullable: true })
  contactEmail: string | null;

  /** Whether the association takes membership dues, revealing the Cotisations admin tab. */
  @Column({ default: false })
  cotisationEnabled: boolean;

  /**
   * Validity mode of the cotisation: `lifetime` (buy once, never expires) or `dated`
   * (renewed every academic year, expiring 31 August). Null while `cotisationEnabled` is false.
   */
  @Column({ type: 'varchar', length: 20, nullable: true })
  cotisationMode: 'lifetime' | 'dated' | null;

  /** Deadline for the current `dated` cotisation period. Null for `lifetime` mode or when disabled. */
  @Column({ type: 'timestamptz', nullable: true })
  cotisationExpiresAt: Date | null;

  @Column({ type: 'varchar', length: 255 })
  @Index()
  createdBy: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
