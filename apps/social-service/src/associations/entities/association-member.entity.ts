import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, Index, Unique } from 'typeorm';

/**
 * Permission flags for association members.
 * Each flag is an independent capability - combine with bitwise OR.
 */
export enum AssociationPermissionFlag {
  /** Post content on behalf of the association (not as an individual). */
  POST_AS_ASSO = 1 << 0,
  /** Submit event proposals to the BDE validation queue. */
  PROPOSE_EVENT = 1 << 1,
  /** Manage members and their permission flags. */
  MANAGE_MEMBERS = 1 << 2,
  /** Access, upload and delete private association documents. */
  MANAGE_DOCUMENTS = 1 << 3,
  /** Create/edit/delete forms and view their submissions. */
  MANAGE_FORMS = 1 << 4,
  /** Validate, modify and delete events from any association (BDE only). */
  VALIDATE_EVENTS = 1 << 5,
  /**
   * Create new associations and administer ANY association as if a member with
   * full management rights - dashboard, members, documents, forms, products
   * (BDE only). Includes deleting an association or list that depends on that BDE
   * (owner, 2026-11-02, E3); toggling BDE status stays global-admin-only.
   */
  MANAGE_ASSO = 1 << 6,
  /** Hide, delete, pin, unmask posts, mute users, review reports: in the BDE's spaces (BDE only). */
  MODERATE = 1 << 7,
  /** Create, edit and delete boutique products. */
  MANAGE_PRODUCTS = 1 << 8,
  /** Start or resume the association's payout-account onboarding (Lydia, the active provider). */
  MANAGE_PAYOUT_ACCOUNT = 1 << 9,
  /** Create, edit and delete partnership cards, and view/add their codes. */
  MANAGE_PARTNERSHIPS = 1 << 10,
  /** Create, edit and delete bookable spaces (rooms, slots) and manage their bookings. */
  MANAGE_BOOKINGS = 1 << 11,
  /**
   * Edit the association's public profile: name, description, bio, logos, colour, category,
   * contact e-mail and, for a list, its promo and second theme (its fields of `PATCH :id` -
   * `UPDATE_FIELD_RIGHTS` - and the logo routes). Split from `MANAGE_MEMBERS` on 2026-11-02 (owner): managing the roster is not
   * editing the page; migration 124 gave it to every member who held `MANAGE_MEMBERS` then.
   */
  EDIT_PROFILE = 1 << 12,
}

/**
 * Every flag the enum defines, OR-ed together - the widest legal `permissions` bitmask.
 *
 * Derived from the enum rather than written down, because the literal that preceded it had to be
 * raised by hand on every new flag and was not: `@Max(511)` became `@Max(1023)` for
 * MANAGE_PAYOUT_ACCOUNT (bit 9) and then stayed at 1023 when MANAGE_PARTNERSHIPS (bit 10) landed,
 * so the server rejected the admin preset outright. This constant is the ONLY bound the member
 * DTOs may use; adding a flag to the enum above moves it with no second edit.
 *
 * TypeScript reverse-maps numeric enums, so `Object.values` yields the names too - hence the
 * numeric filter.
 */
export const ALL_PERMISSION_FLAGS = Object.values(AssociationPermissionFlag)
  .filter((value): value is AssociationPermissionFlag => typeof value === 'number')
  .reduce<number>((mask, flag) => mask | flag, 0);

/**
 * Flags a cross-association super-admin (a BDE member holding `MANAGE_ASSO`) does NOT inherit on
 * an association they are not a member of.
 *
 * `MANAGE_ASSO` grants administration - members, documents, forms, products - and these two are
 * not administration:
 * - `MANAGE_PAYOUT_ACCOUNT` points an association's payouts at a bank account, so it stays with
 *   the association's own people and the platform admin.
 * - `POST_AS_ASSO` speaks in the association's name, which is an identity rather than a right over
 *   its data.
 *
 * It is about INHERITANCE, never about granting (owner, 2026-11-02): the BDE role does not
 * EXERCISE these two through `mayAct`, but a super-admin may still WRITE a membership row carrying
 * them - itself included, since a BDE officer is often another association's president. Only an
 * explicit row carries them, and every such super-admin write is logged for audit
 * (`member-flag-ceiling.ts`).
 *
 * This is the ONLY place the exception is written. It was previously an omission at two call sites
 * (`canPostAs`, `canManagePayoutAccount`), which is indistinguishable from a forgotten check.
 */
export const SUPER_ADMIN_EXCLUDED_FLAGS =
  AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT | AssociationPermissionFlag.POST_AS_ASSO;

/** The three kinds of entity an `associations` row can be (`Association.type`). */
export type AssociationKind = 'association' | 'list' | 'institution';

/**
 * FLAGS NO TIER HOLDS ON AN ENTITY OF A GIVEN KIND - the platform administrator included (owner,
 * 2026-11-02). Read by `mayAct` / `mayActOnAny` (so every route a flag guards refuses with no edit
 * of its own) and by `writablePermissions` (so a member row is never written with them).
 *
 * - A LIST keeps its shop, its cotisation and every paid feature, but holds NO Lydia account of its
 *   own: it collects only through a payment delegation to an association that accepted
 *   (`collection-policy.ts`). So it never holds `MANAGE_PAYOUT_ACCOUNT`.
 * - An INSTITUTION collects nothing at all (owner, 2026-10-31, confirmed 2026-11-02): neither the
 *   shop nor the payout account.
 *
 * Exhaustive over `AssociationKind`, so a new kind does not compile until it is placed here. This is
 * the ONLY place the per-kind exclusion is written; `collection-policy.ts` derives each kind's way
 * of collecting from it, and the client mirrors it (`TYPE_EXCLUDED_FLAGS` in
 * `frontend/src/lib/associations/api.ts`, asserted by `permissions.test.ts`).
 */
export const TYPE_EXCLUDED_FLAGS: Readonly<Record<AssociationKind, number>> = {
  association: 0,
  list: AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT,
  institution:
    AssociationPermissionFlag.MANAGE_PRODUCTS | AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT,
};

/** Every flag some kind excludes: a flag outside it never needs the entity's kind to be read. */
export const ANY_TYPE_EXCLUDED_FLAGS = Object.values(TYPE_EXCLUDED_FLAGS).reduce(
  (mask, flags) => mask | flags,
  0
);

/** The flags `kind` excludes; an unknown kind (a row nobody listed) excludes every one of them. */
export function typeExcludedFlags(kind: string): number {
  return Object.prototype.hasOwnProperty.call(TYPE_EXCLUDED_FLAGS, kind)
    ? TYPE_EXCLUDED_FLAGS[kind as AssociationKind]
    : ANY_TYPE_EXCLUDED_FLAGS;
}

/**
 * Base admin flags granted to association admins.
 * = POST_AS_ASSO | PROPOSE_EVENT | MANAGE_MEMBERS | MANAGE_DOCUMENTS | MANAGE_FORMS |
 *   MANAGE_PRODUCTS | MANAGE_PARTNERSHIPS | MANAGE_BOOKINGS | EDIT_PROFILE
 * = 7455
 *
 * Intentionally excludes:
 * - MANAGE_PAYOUT_ACCOUNT (1 << 9): sensitive financial flag, granted separately via
 *   ASSOCIATION_ADMIN_PRESET in the frontend or via migration 004. Admins who should
 *   manage the payout-account onboarding must be explicitly granted this flag.
 * - VALIDATE_EVENTS / MANAGE_ASSO / MODERATE: BDE-only flags with no effect in
 *   non-BDE associations (read through `spaces/bde.ts`: the BDE of a space;
 *   VALIDATE_EVENTS follows the spaces an event reaches, MANAGE_ASSO the associations it is the
 *   PARENT of (WP-D2). MODERATE has two halves (`bde-moderation.ts`): what is published in the
 *   name of an association it is the parent of, AND the people of every space it governs, with
 *   their personal posts (`bdeModeratesUserSql`). In an INSTITUTION, MODERATE is not inert: it
 *   moderates that institution's own content and no person, governing a space or not (owner,
 *   2026-11-15, decisions 3 and 4; `institutionModeratesOwnSql`).
 */
export const ALL_CORE_FLAGS =
  AssociationPermissionFlag.POST_AS_ASSO |
  AssociationPermissionFlag.PROPOSE_EVENT |
  AssociationPermissionFlag.MANAGE_MEMBERS |
  AssociationPermissionFlag.MANAGE_DOCUMENTS |
  AssociationPermissionFlag.MANAGE_FORMS |
  AssociationPermissionFlag.MANAGE_PRODUCTS |
  AssociationPermissionFlag.MANAGE_PARTNERSHIPS |
  AssociationPermissionFlag.MANAGE_BOOKINGS |
  AssociationPermissionFlag.EDIT_PROFILE; // = 7455

/** TypeORM entity representing a user's membership in an association. */
@Entity('association_members')
@Unique(['associationId', 'userId'])
export class AssociationMember {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  @Index()
  associationId: string;

  @Column({ type: 'varchar', length: 255 })
  @Index()
  userId: string;

  @Column({ type: 'varchar', default: 'Membre' })
  role: string;

  /**
   * Bitmask of `AssociationPermissionFlag` values.
   * 0 = simple member (read-only access); any flag > 0 = some admin right.
   */
  @Column({ type: 'integer', default: 0 })
  permissions: number;

  /** Display position in the public members list. Lower values appear first. */
  @Column({ type: 'integer', default: 0 })
  sortOrder: number;

  @CreateDateColumn()
  createdAt: Date;
}

/**
 * Whether a permission bitmask makes its holder part of the "bureau" (the board): the members who
 * MANAGE THE ROSTER (`MANAGE_MEMBERS`). Owner, 2026-12-22: holding ANY right (a lone PROPOSE_EVENT)
 * said nothing about who runs the association now that rights are fine-grained. The ONE predicate
 * behind the roster `isAdmin` field - the cartography's default bureau and the public showcase's
 * board badge; never an `> 0` test per call site. It is a display notion: no server check reads it.
 */
export function isBoardMember(permissions: number | null | undefined): boolean {
  return ((permissions ?? 0) & AssociationPermissionFlag.MANAGE_MEMBERS) !== 0;
}
