import { loadAdminQueueCounts } from '$lib/admin/adminQueueCounts.svelte';
import { apiFetch } from '$lib/utils/apiFetch';
import { chunkForLeafBudget, fitsLeafBudget } from '$lib/utils/jsonLeafBudget';
import {
  chunkPartnershipCodes,
  PartnershipCodesPartialError,
} from '$lib/associations/partnershipCodes';
import { Log } from '$lib/utils/Log';
import { nextSessionPerEvent } from '$lib/calendar/eventKey';
import type { EventSliceLine } from '$lib/associations/eventSlices';
import { getToken } from '$lib/stores/auth';
import { coreUrl, mediaUrl, socialUrl, withTrueImageName } from '$lib/utils/apiUrl';
import { imageSrcOrNull } from '$lib/utils/imageSrc';
import {
  setAssociationSuperAdmin,
  setContentModerator,
  setEventValidator,
} from '$lib/stores/userState.svelte';
import { downloadDecryptedFile } from '$lib/utils/fileDownload';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { readApiJson } from '$lib/utils/apiJson';
import { registerPerReaderCache, SharedCache } from '$lib/utils/sharedCache';
import { connectivity } from '$lib/stores/connectivity.svelte';
// Type-only: `carte/publish` transitively imports this module, so a value import would cycle.
import type { Form } from '$lib/forms/api';
import type { PublishedCarte } from '$lib/carte/publish';
import type { PriceMatrix } from '$lib/pricing/priceMatrix';
import type { InstitutionReach, ReachSpace } from '$lib/posts/institutionReach';
import type { RecurrenceRule } from '$lib/calendar/recurrence';
import type { Campus, Formation } from '$lib/profile/miconnectProfile';
import { assertWithinRequestBudget } from '$lib/utils/mediaRequestLimits';
import { downloadSheetMedia, type SheetMediaRef } from '$lib/calendar/monthMedia';

/**
 * Permission flags for association members (mirrors the backend enum).
 * Combine flags with bitwise OR; test with `(permissions & flag) !== 0`.
 */
export enum AssociationPermissionFlag {
  POST_AS_ASSO = 1 << 0,
  PROPOSE_EVENT = 1 << 1,
  MANAGE_MEMBERS = 1 << 2,
  MANAGE_DOCUMENTS = 1 << 3,
  MANAGE_FORMS = 1 << 4,
  VALIDATE_EVENTS = 1 << 5,
  MANAGE_ASSO = 1 << 6,
  MODERATE = 1 << 7,
  MANAGE_PRODUCTS = 1 << 8,
  MANAGE_PAYOUT_ACCOUNT = 1 << 9,
  MANAGE_PARTNERSHIPS = 1 << 10,
  MANAGE_BOOKINGS = 1 << 11,
  /**
   * The public profile: name, texts, logos, colour, category, contact; a list's promo and second
   * theme - never its parent (`updateFields.ts`), plus the logo routes.
   */
  EDIT_PROFILE = 1 << 12,
}

/**
 * Non-BDE flags granted to association admins (excludes the payout account).
 * Mirrors backend `ALL_CORE_FLAGS`.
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
  AssociationPermissionFlag.EDIT_PROFILE;

/** Default admin preset when adding a member (core flags + payout account). */
export const ASSOCIATION_ADMIN_PRESET =
  ALL_CORE_FLAGS | AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT;

/**
 * A member who speaks for the association without administering it: publishes in its name and
 * proposes its events. What an institution's members need (D20, WP6e), since being personnel gives
 * no right to publish through one.
 */
export const PUBLISHER_PRESET =
  AssociationPermissionFlag.POST_AS_ASSO | AssociationPermissionFlag.PROPOSE_EVENT;

/** Returns true if `permissions` includes `flag`. */
export function hasPermissionFlag(permissions: number, flag: AssociationPermissionFlag): boolean {
  return (permissions & flag) !== 0;
}

/**
 * Whether a member holds ANY right on an association: the "may open its management area" test,
 * shared by the association page's Manage link and both edit pages' redirect. NOT the board
 * (`AssociationMember.isAdmin`, MANAGE_MEMBERS only): a member holding just PROPOSE_EVENT manages
 * something and must get in.
 */
export function holdsAnyRight(permissions: number | null | undefined): boolean {
  return (permissions ?? 0) > 0;
}

/**
 * Flags a cross-association super-admin (a BDE member holding `MANAGE_ASSO`) does NOT inherit on
 * an association they are not a member of. Mirrors the backend `SUPER_ADMIN_EXCLUDED_FLAGS`, which
 * carries the reasoning: `MANAGE_ASSO` grants administration, and neither an association's bank
 * account nor its voice is administration.
 */
export const SUPER_ADMIN_EXCLUDED_FLAGS =
  AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT | AssociationPermissionFlag.POST_AS_ASSO;

/**
 * FLAGS NOBODY HOLDS ON AN ENTITY OF A GIVEN KIND, the platform administrator included - the client
 * mirror of the backend `TYPE_EXCLUDED_FLAGS` (`association-member.entity.ts`), which carries the
 * reasoning (owner, 2026-11-02): a LIST keeps its shop and collects through a payment delegation,
 * so it never holds a payout account of its own; an INSTITUTION collects nothing. Asserted equal to
 * the server's values by `permissions.test.ts`.
 */
export const TYPE_EXCLUDED_FLAGS: Readonly<Record<Association['type'], number>> = {
  association: 0,
  list: AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT,
  institution:
    AssociationPermissionFlag.MANAGE_PRODUCTS | AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT,
};

/**
 * Flags that only mean anything inside a BDE association - the server enforces `a.isBDE = true`
 * in every query that honours them, so granting one elsewhere is inert. Exported so the members
 * editor hides them from non-BDE associations without re-listing them by hand.
 */
export const BDE_ONLY_FLAGS: ReadonlySet<AssociationPermissionFlag> = new Set([
  AssociationPermissionFlag.VALIDATE_EVENTS,
  AssociationPermissionFlag.MANAGE_ASSO,
  AssociationPermissionFlag.MODERATE,
]);

/**
 * May the current user exercise `flag` on one association? The client mirror of the server's
 * `AssociationsService.mayAct`, and the ONLY shape any screen should use to gate an association
 * control.
 *
 * Three tiers, widest first: the platform administrator, who holds the right ONLY for a platform act
 * (`platformAct`: archiving, the Lydia account) - everywhere else they must be seated like anyone,
 * with the flag (owner, 2026-12-24, elevation); the cross-association super-admin, minus
 * `SUPER_ADMIN_EXCLUDED_FLAGS` and minus the entity's own reads (`membersOnly`: documents, vault,
 * notes, exports, form answers); then the user's own bitmask in that association.
 * `memberPermissions` is undefined for a non-member - and never for the caller's own row, which
 * `listMembers` always returns in full.
 *
 * It exists because the same three-line expression was written out six times on the association
 * edit page alone, once WITHOUT the super-admin tier - which is how a control the API accepts came
 * to be hidden from the person allowed to use it.
 */
export function mayActOnAssociation(
  flag: AssociationPermissionFlag,
  ctx: {
    isGlobalAdmin: boolean;
    isSuperAdmin: boolean;
    memberPermissions?: number;
    /** The entity's kind: a flag its kind excludes (`TYPE_EXCLUDED_FLAGS`) is held by nobody. */
    assoType?: Association['type'];
    /** A platform-level act the admin keeps without a seat (the server's `platformAct`). */
    platformAct?: boolean;
    /** The entity's own members' reads: neither the admin nor the BDE tier passes unseated. */
    membersOnly?: boolean;
  }
): boolean {
  if (ctx.assoType && (TYPE_EXCLUDED_FLAGS[ctx.assoType] & flag) !== 0) return false;
  if (ctx.isGlobalAdmin && ctx.platformAct && !ctx.membersOnly) return true;
  if (ctx.isSuperAdmin && !ctx.membersOnly && (flag & SUPER_ADMIN_EXCLUDED_FLAGS) === 0)
    return true;
  return hasPermissionFlag(ctx.memberPermissions ?? 0, flag);
}

/** Every flag the enum defines, OR-ed together. Mirrors the backend `ALL_PERMISSION_FLAGS`. */
export const ALL_PERMISSION_FLAGS = Object.values(AssociationPermissionFlag)
  .filter((value): value is AssociationPermissionFlag => typeof value === 'number')
  .reduce<number>((mask, flag) => mask | flag, 0);

/**
 * The flags an institution's own managers never write (lead, 2026-12-02): granted, revoked and
 * removed with their holder by the platform administrator alone - the mirror of the server's
 * `INSTITUTION_PLATFORM_ADMIN_FLAGS`. On an institution governing a space they reach beyond it.
 */
export const INSTITUTION_PLATFORM_ADMIN_FLAGS =
  AssociationPermissionFlag.VALIDATE_EVENTS |
  AssociationPermissionFlag.MANAGE_ASSO |
  AssociationPermissionFlag.MODERATE;

/** The refusal of a non-admin member write on an institution touching one of those flags. */
export const INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY = 'INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY';

/** The refusal of a member write that changes a flag the writer does not hold itself. */
export const MEMBER_FLAGS_BEYOND_GRANTER = 'MEMBER_FLAGS_BEYOND_GRANTER';

/**
 * The flags the viewer may grant OR revoke on a member of one association - the client mirror of
 * the server's `grantCeiling` (`member-flag-ceiling.ts`), so the editor never offers a box the
 * server would refuse. Every flag for the platform administrator AND for this association's BDE
 * super-admin (owner, 2026-11-02: a BDE officer may seat themself with full rights in an association
 * they also run - `SUPER_ADMIN_EXCLUDED_FLAGS` is about what the tier EXERCISES, not what it may
 * write into a row); otherwise the viewer's own row.
 */
export function grantableFlags(ctx: {
  isGlobalAdmin: boolean;
  isSuperAdmin: boolean;
  memberPermissions?: number;
}): number {
  if (ctx.isGlobalAdmin || ctx.isSuperAdmin) return ALL_PERMISSION_FLAGS;
  return (ctx.memberPermissions ?? 0) & ALL_PERMISSION_FLAGS;
}

/**
 * Whether a viewer who may change `grantable` may remove a member holding `held`: removing is a
 * revocation of everything held (the server's `removeMember` judges `held -> 0` against the same
 * ceiling, and an institution's BDE-only flags against the platform admin), so a member holding
 * any flag outside `grantable` is not offered the button the server would refuse.
 */
export function mayRemoveMember(held: number, grantable: number): boolean {
  return (held & ~grantable) === 0;
}

/**
 * The user's BDE association granting `flag`, or undefined. The id matters as much as the verdict:
 * a BDE-wide right is exercised through the route of the BDE association that carries it, so the
 * caller needs to know WHICH one.
 */
export function findBdeAssociationWithFlag(
  myAssociations: Association[],
  flag: AssociationPermissionFlag
): Association | undefined {
  return myAssociations.find((a) => a.isBDE && hasPermissionFlag(a.permissions ?? 0, flag));
}

/** Whether any of the user's BDE associations grants `flag`. */
export function holdsBdeFlag(
  myAssociations: Association[],
  flag: AssociationPermissionFlag
): boolean {
  return !!findBdeAssociationWithFlag(myAssociations, flag);
}

/**
 * Does the user moderate SOMEWHERE - the client mirror of the server's door
 * (`MODERATES_SOMEWHERE_SQL`, `apps/social-service/src/spaces/bde-moderation.ts`): `MODERATE` in a
 * BDE of type `association`, or in an INSTITUTION, whose own moderators moderate its content (owner,
 * 2026-11-15, decision 4) whether or not it governs a space. An institution governing a space is no
 * BDE here (decision 3). What each act may reach is the server's answer on that act.
 */
export function holdsModerationDoor(myAssociations: Association[]): boolean {
  return myAssociations.some(
    (a) =>
      hasPermissionFlag(a.permissions ?? 0, AssociationPermissionFlag.MODERATE) &&
      (a.type === 'institution' || (a.type === 'association' && a.isBDE))
  );
}

/**
 * Does the members editor offer BDE-only flag `flag` on an entity of kind `kind` (`isBDE`: it
 * governs a space)? Each flag where the server honours it: `VALIDATE_EVENTS` wherever a space is
 * governed (an institution keeps its agenda right, owner 2026-11-03); `MANAGE_ASSO` in a BDE of type
 * `association` only (reform 2.3); `MODERATE` there AND in any institution, whose own moderators
 * moderate its content (owner, 2026-11-15, decision 4).
 */
export function offersBdeOnlyFlag(
  kind: Association['type'],
  isBDE: boolean,
  flag: AssociationPermissionFlag
): boolean {
  const bde = isBDE && kind === 'association';
  if (flag === AssociationPermissionFlag.VALIDATE_EVENTS) return isBDE;
  if (flag === AssociationPermissionFlag.MODERATE) return bde || kind === 'institution';
  return bde;
}

export interface AssociationMember {
  id: string;
  associationId: string;
  userId: string;
  /**
   * Set on the rows of a review account, only for a caller allowed to see them (the platform admin):
   * no public roster carries one, so the carte leaves them out.
   */
  reviewAccount?: boolean;
  displayName: string | null;
  /** Given name from the users mirror, when the mirror has one. */
  firstName: string | null;
  /** Family name from the users mirror - the key any roster ordered like a directory sorts on. */
  lastName: string | null;
  role: string;
  /** True if the member is on the board: holds MANAGE_MEMBERS (the bureau). NOT "holds any right" - read `permissions` for that. */
  isAdmin: boolean;
  /** Full bitmask - only present when the caller holds MANAGE_MEMBERS. */
  permissions?: number;
  /** Display position - lower values appear first. */
  sortOrder?: number;
  createdAt: string;
}

export interface Association {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  bioMarkdown: string | null;
  logoUrl: string | null;
  /**
   * Whether the Lydia Business is validated. The account itself (the `vendor_token`, the dashboard
   * URL) is NOT on this type: it is read by MANAGE_PAYOUT_ACCOUNT holders alone, through
   * `getAssociationPayoutAccount`.
   */
  lydiaOnboardingComplete: boolean;
  /**
   * Whether its payments can be taken NOW, through its own Lydia Business or the one of the
   * association it delegates to (APPROVED) - served by the member reads (`withPaymentsReady`). The
   * ONE field a "can this entity take a payment" check reads (`canTakePayments`); never the row's
   * own `lydiaOnboardingComplete`, which a delegating entity does not have.
   */
  paymentsReady?: boolean;
  /** True if this is the BDE association (unlocks BDE-only permission flags). */
  isBDE: boolean;
  /** Maximum vault storage in bytes (default 500 MiB). */
  documentQuotaBytes: number;
  createdBy: string;
  memberCount?: number;
  /**
   * Its audience rules, served by the directory and "my associations" reads: what the shared label
   * (`disambiguate.ts`) separates two homonyms by. Absent on a read that does not carry it.
   */
  reach?: AudienceRule[];
  role?: string;
  /** Bitmask of AssociationPermissionFlag (from `/api/associations/me/list`). */
  permissions?: number;
  /** True if the calling user has at least one permission in this association. */
  isAdmin?: boolean;
  /** Hex color for calendar display (e.g. "#e83e8c"). Null → frontend uses generateAvatarColor fallback. */
  color?: string | null;
  /**
   * A BDE's chosen colour for its neutral ("Campus") agenda events, or null (derived accent). NEVER in
   * a member read (it would name the BDE a masked event hides): only `PATCH :id`'s answer to its
   * writer carries it, and {@link getNeutralEventColour} reads it.
   */
  neutralEventColor?: string | null;
  /** Discriminates a regular association from a promo list. */
  type: 'association' | 'list' | 'institution';
  /** Lists only: the promotion year the list belongs to. */
  promo?: number | null;
  /**
   * The GOVERNING parent (reform 2.2, WP-D1): the BDE this entity depends on. An association or a
   * list has at most one, a BDE and an institution none; set on `/admin/spaces` (Dependencies).
   */
  parentAssociationId?: string | null;
  /**
   * Lists only: the association a list is SHOWN under when it is not its governing parent (G3: a
   * list "for the BDS" depends on the BDE). Display only - nothing governs through it.
   */
  displayParentAssociationId?: string | null;
  /** Lists only: the name shown as the list's parent - the label when set, else the parent. */
  parentName?: string | null;
  /** Lists only: optional second theme name (some lists run two themes). */
  name2?: string | null;
  /** Lists only: optional second theme logo (media-service UUID). */
  logoMediaId2?: string | null;
  /** True when archived: shown under "Anciennes", hidden from "Mes associations". */
  archived: boolean;
  /** Public contact e-mail, shown on the trombinoscope and the association page. */
  contactEmail?: string | null;
  /** Reveals the Cotisations admin tab and cotisation config. */
  cotisationEnabled?: boolean;
  /** Validity mode of the cotisation: buy-once (`lifetime`) or renewed yearly (`dated`). Null when disabled. */
  cotisationMode?: 'lifetime' | 'dated' | null;
  /** Deadline for the current `dated` period (31/08 of the academic year). Null for `lifetime` or when disabled. */
  cotisationExpiresAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * The `code` of the creation refused because no free slug could be derived from the name
 * (social-service `SLUG_EXHAUSTED`): a name with no Latin letter or digit folds to `asso`, and the
 * server walks at most fifty suffixes. Read from `SocialApiError.code`, never from the message.
 */
export const ASSOCIATION_SLUG_EXHAUSTED = 'ASSOCIATION_SLUG_EXHAUSTED';

export interface CreateAssociationPayload {
  name: string;
  /** Never sent by the app: the server derives it from the name (a technical id is never typed). */
  slug?: string;
  description?: string;
  bioMarkdown?: string;
  logoUrl?: string;
  contactEmail?: string;
  /** 'association' (default), 'list' or 'institution' (global admins only, WP6e). */
  type?: 'association' | 'list' | 'institution';
  /** Lists only: the promotion year. */
  promo?: number;
  /**
   * The BDE the new entity depends on (WP-D1): one where the creator holds `MANAGE_ASSO`, required
   * when it holds it in several (`DEPENDENCY_PARENT_CHOICE_REQUIRED`). A named association that
   * governs no space becomes the list's display label (G3) and the parent falls back to the default.
   */
  parentAssociationId?: string;
  /** Lists only: optional second theme name. */
  name2?: string;
  /** Lists only: optional second theme logo (media-service UUID). */
  logoMediaId2?: string;
}

export interface UpdateAssociationPayload {
  name?: string;
  description?: string | null;
  bioMarkdown?: string | null;
  logoUrl?: string;
  /** Global admin only - sets the document vault quota in bytes. */
  documentQuotaBytes?: number;
  /** Hex color for calendar display. Pass `""` or `null` to revert to auto-generated color. */
  color?: string | null;
  /** A BDE only: the colour of its neutral ("Campus") agenda events; `""` or `null` clears it. */
  neutralEventColor?: string | null;
  /** Archive/unarchive the association. */
  archived?: boolean;
  /** Public contact e-mail. Pass `""` or `null` to clear. */
  contactEmail?: string | null;
  /** Lists only: the promotion year. */
  promo?: number | null;
  /** Lists only: optional parent association. Platform admin only (`UPDATE_FIELD_RIGHTS`). */
  parentAssociationId?: string | null;
  /** Lists only: optional second theme name. Pass `""` to clear. */
  name2?: string | null;
  /** Lists only: optional second theme logo. Pass `""`/null to clear. */
  logoMediaId2?: string | null;
  /** Reveals the Cotisations admin tab (requires MANAGE_PRODUCTS server-side). */
  cotisationEnabled?: boolean;
  /** Validity mode of the cotisation. Required when enabling; pass `null` to clear when disabling. */
  cotisationMode?: 'lifetime' | 'dated' | null;
  /** Deadline for the current `dated` period, as an ISO string. Pass `null` to clear. */
  cotisationExpiresAt?: string | null;
}

export type AssociationCalendarEventStatus = 'pending' | 'validated' | 'rejected';

/**
 * Visual kind of a calendar entry.
 * - `event`: a normal event card occupying an event slot.
 * - `break`: a no-course / vacation / holiday period, drawn as a full-day background band behind
 *   events and not occupying an event slot (purely graphical).
 */
export type AssociationCalendarEventKind = 'event' | 'break';

/**
 * Who a reader is told an event is from (owner, 2026-11-08): `association` is the owner as always;
 * `neutral` is the generic "Campus" label and nothing else - a BDE files it, stays its owner on the
 * server, and the server masks the owner fields (`associationId` `''`, no name, no logo, no
 * `createdBy`) for every reader who does not manage that BDE's agenda. The label is drawn from THIS
 * field, never from the blanks (`eventOwners`).
 */
export type AssociationCalendarEventPresentation = 'association' | 'neutral';

/** Lean summary of an association co-owning a calendar event. */
export interface CalendarEventCoOwner {
  associationId: string;
  name: string;
  slug: string;
  /** Hex color (e.g. "#e83e8c") or null → frontend falls back to generateAvatarColor. */
  color: string | null;
  logoUrl: string | null;
}

/** Where a co-organiser stands (D39). Only `accepted` ones are on `coOwners` and on the agenda. */
export type CoOrganiserStatus = 'accepted' | 'pending' | 'refused';

/** One co-organiser of an event with its state, from `GET .../events/:eventId/co-organisers`. */
export interface CalendarEventCoOrganiserState extends CalendarEventCoOwner {
  status: CoOrganiserStatus;
  /** The proposal behind the state (null only for a row with none). */
  proposalId: string | null;
}

export interface AssociationCalendarEvent {
  id: string;
  associationId: string;
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string | null;
  createdBy: string;
  createdAt: string;
  /** Visual kind: `event` (card) or `break` (full-day background band). */
  kind: AssociationCalendarEventKind;
  /** `neutral`: shown as "Campus", with no association (see the type). */
  presentation: AssociationCalendarEventPresentation;
  status: AssociationCalendarEventStatus;
  validatedAt: string | null;
  validatedBy: string | null;
  rejectedAt: string | null;
  rejectedBy: string | null;
  /** Optional message from the BDE explaining the rejection. */
  rejectionReason: string | null;
  /**
   * One line per space slice (reform 4.3), served only to the people who propose the event; absent
   * for an ordinary reader or from a server older than WP-E.
   */
  slices?: EventSliceLine[];
  /** Same-association form (optional). */
  linkedFormId: string | null;
  /** The organiser's "Inscription" (owner, 2026-12-24); absent from an older server = none. */
  participationMode?: 'none' | 'simple' | 'form';
  /** The seat limit of "simple" mode, or null. */
  participantLimit?: number | null;
  /**
   * Opaque digest the SERVER computes of what deleting the event would cascade to (registrations and
   * per-session changes). An owed delete names it, and the server refuses the delete if it moved.
   * Absent from an older server or a saved copy of one.
   */
  registrationMarker?: string;
  /** Poster/banner image URL (public, served via media-service). */
  imageUrl: string | null;
  /** The ACCEPTED co-organisers (D39); one asked and not yet answering is not here. */
  coOwners: CalendarEventCoOwner[];
  /**
   * The spaces and the public an institution chose for this event (owner, 2026-11-13), served to
   * every reader like a post's; `null` (or absent, from an older server) when it carries none.
   */
  reach?: InstitutionReach | null;
  /**
   * THE REPETITION of a recurring event (owner, 2026-12-24), `null`/absent on a single one. A series
   * is ONE event with ONE id (linking, validating, deleting and the form all take it); read with
   * `occurrences`, each row of it is one SESSION (see `occurrenceKey`).
   */
  recurrence?: RecurrenceRule | null;
  /**
   * Present on a session of a series read with `occurrences`: `t<ms>` of its ORIGINAL instant, the
   * identity a session keeps when it is moved (and the personal layer's). A list keys its rows by
   * {@link eventKey}, never by `id` alone: every session shares the series id.
   */
  occurrenceKey?: string;
  /** The session's original instant, ISO; `startsAt` is where it is NOW (they differ once it is moved). */
  originalStartsAt?: string;
  /** The session was moved or reworded by an exception. */
  occurrenceChanged?: boolean;
  /** A move of this session waits for the BDE (shown to who may see pending work; the session keeps its original time for everyone else). */
  movePending?: boolean;
  /** A move of this session was refused: it stays at its original time. */
  moveRejected?: boolean;
  moveRejectionReason?: string | null;
  /**
   * The series as STORED (its first session and its own title): what an editor opened on a session
   * seeds its form from, so saving never rewrites the series with one session's values.
   */
  series?: {
    startsAt: string;
    endsAt: string | null;
    title: string;
    description: string | null;
  };
}

/** Row from `GET /api/associations/calendar/feed` (aggregated agenda). */
export interface AssociationCalendarFeedEvent extends AssociationCalendarEvent {
  associationName: string;
  associationSlug: string;
  /** Hex color set on the association, or null (frontend falls back to generateAvatarColor). */
  associationColor: string | null;
  /**
   * The colour the owning BDE chose for its NEUTRAL ("Campus") events (owner, 2026-11-14): present
   * on a neutral row only, kept even when the owner is masked; null/absent -> the derived accent.
   */
  neutralEventColor?: string | null;
  /** Logo URL of the association (same-origin `/api/media/public/:id` path), or null. */
  associationLogoUrl: string | null;
  /**
   * The server's signature of THIS event's `.ics` link (validated events only, 2026-11-02): the
   * link is refused without it. Absent means no "add to my calendar" link.
   */
  icsSig?: string;
}

export interface AssociationLinkCandidates {
  forms: { id: string; title: string; updatedAt: string }[];
}

export interface CreateAssociationCalendarEventPayload {
  /**
   * The event's id, minted by the device (an OWED create): the server writes the row under it, so a
   * resend is one event. Absent on a direct create: the server mints it.
   */
  id?: string;
  title: string;
  description?: string;
  startsAt: string;
  endsAt?: string;
  /** `event` (default) or `break` (a full-day background band). */
  kind?: AssociationCalendarEventKind;
  linkedFormId?: string;
  /** BDE / global admin only: create on behalf of another association. */
  targetAssocId?: string;
  /** Associations ASKED to co-organise this event (D39, max 10): each decides. */
  coOwnerIds?: string[];
  /** A BDE's agenda managers only; a neutral event has no co-organiser and no linked form. */
  presentation?: AssociationCalendarEventPresentation;
  /** MANDATORY when the owner is an institution, refused otherwise (owner, 2026-11-13). */
  reach?: InstitutionReach;
  /** Makes the event a series; `startsAt` is its first session, `until` is mandatory. */
  recurrence?: RecurrenceRule;
  /** The organiser's "Inscription" (owner, 2026-12-24): omitted = none. */
  participationMode?: 'none' | 'simple' | 'form';
  /** The seat limit of "simple" mode. */
  participantLimit?: number | null;
}

/** What an owed event edit started from (the server's `EVENT_EDIT_STALE` guard): the changed fields only. */
export interface EventEditBase {
  title?: string;
  description?: string | null;
  startsAt?: string;
  endsAt?: string | null;
  kind?: AssociationCalendarEventKind;
}

export interface UpdateAssociationCalendarEventPayload {
  /** Set by an edit kept offline: an event no longer holding these values refuses it (409). */
  base?: EventEditBase;
  title?: string;
  description?: string;
  startsAt?: string;
  endsAt?: string;
  /** `event` or `break` (a full-day background band). */
  kind?: AssociationCalendarEventKind;
  /** Omitted unless the surface may decide it (`canSetPresentation`). */
  presentation?: AssociationCalendarEventPresentation;
  /** An institution's reach, replaced both ways; omitted leaves it as stored (organiser side). */
  reach?: InstitutionReach;
  /** The organiser's "Inscription"; omitted leaves it as stored (an older client never resets it). */
  participationMode?: 'none' | 'simple' | 'form';
  /** The seat limit of "simple" mode; `null` removes it, omitted leaves it as stored. */
  participantLimit?: number | null;
  linkedFormId?: string | null;
  /**
   * The repetition, replaced (a rule) or removed (`null`). A change sends a validated series back to
   * validation and forgets its exceptions. Organiser side only.
   */
  recurrence?: RecurrenceRule | null;
  /**
   * The co-organisers the form now names, accepted and pending included (D39): a new one is asked,
   * a pending one left out is withdrawn, an accepted one left out is ended. Omit to leave unchanged
   * - and omitted it MUST be when the current states could not be read, or a pending one the form
   * never knew about would be withdrawn.
   */
  coOwnerIds?: string[];
}

/** Validated agenda events for linking from a publication (wide date window). */
export async function listLinkableValidatedCalendarEvents(
  associationId: string
): Promise<AssociationCalendarEvent[]> {
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth() - 12, 1).toISOString();
  const to = new Date(now.getFullYear(), now.getMonth() + 24, 0, 23, 59, 59, 999).toISOString();
  // `occurrences` read, then ONE row per series (its next session): a post links to an EVENT (the id), never a session,
  // and the explicit mode keeps this working when the server stops defaulting to `next`.
  const sessions = await listAssociationCalendarEvents(associationId, {
    from,
    to,
    occurrences: true,
  });
  const events = nextSessionPerEvent(sessions, now.getTime());
  // A post is published in the association's name, so it never links a neutral event - the server
  // refuses one (`CALENDAR_NEUTRAL_LINKED_POST`), and offering it would be offering a refusal.
  return events.filter((ev) => ev.presentation !== 'neutral');
}

/** Media API base for resolving `/api/media/…` paths (Tauri needs an absolute URL). */
export function mediaPublicBaseUrl(): string {
  return mediaUrl();
}

/**
 * Resolve association logo URL for `<img src>` (handles relative `/api/…` paths). A value that is
 * neither a path nor an http(s) URL resolves to `null` (see `imageSrcOrNull`).
 */
export function associationLogoSrc(logoUrl: string | null | undefined): string | null {
  const u = imageSrcOrNull(logoUrl);
  if (u === null) return null;
  if (u.startsWith('/')) {
    return `${mediaPublicBaseUrl()}${withTrueImageName(u)}`;
  }
  return u;
}

/**
 * A refusal the SERVER classified, carrying the machine code it sent beside the sentence.
 *
 * WHY THE CODE AND NOT THE SENTENCE. Every refusal from this service used to arrive as an
 * `Error` whose message was the server's own English prose, and a screen that wanted to say
 * something to a student had nothing else to show - so it showed that. "No codes left for this
 * partnership" reached a French page that way (user, 2026-09-10). The sentence is written for a
 * developer reading a log and is not translated, will never be translated, and must not be.
 *
 * The code is. It is the same convention the delivery service already uses for `DEVICE_REVOKED`,
 * and it obeys the standing rule that a distinction carried in prose is a distinction exactly one
 * call site will make: classify at the THROW, as data, and let each screen map the codes it knows
 * to its own words.
 *
 * `code` is `null` for a refusal that carries no code, which is most of them today - 184 other
 * places still render `.message`, measured 2026-09-10 and recorded in the backlog. A screen must
 * therefore treat an unknown or absent code as "something went wrong" in its own language, never
 * by falling back to printing `message`.
 */
export class SocialApiError extends ApiRefusalError {
  /**
   * `status` IS REQUIRED, BECAUSE IT WAS THROWN AWAY AND THAT COST A SCREEN ITS ONLY DISCRIMINATOR.
   * `code` is null for most refusals - a guard's bare `ForbiddenException` carries none - so a
   * caller holding one of these could not tell "you are not allowed" from "the server broke"
   * from "the date is wrong", and every one of them read as the same generic line. The status is
   * the coarse answer that is always present; the code is the precise one that usually is not.
   * See {@link describeApiRefusal} for the sentence each becomes. Extending {@link ApiRefusalError}
   * is what lets `refusalStatus` / `refusalCode` read it without importing this module.
   */
  constructor(
    message: string,
    code: string | null,
    status: number,
    /**
     * The allowed amount range an `AMOUNT_OUT_OF_RANGE` refusal carries, in cents (`maxCents` null
     * = no upper bound). Typed numbers so the UI words the range itself instead of echoing prose.
     */
    readonly amountBounds: AmountBounds | null = null,
    /**
     * How many people still hold the cotisation tier a `TIER_HAS_HOLDERS` refusal would not delete
     * ({@link holderCountOf}), so the screen words the number itself.
     */
    readonly holderCount: number | null = null,
    /**
     * The question a form save's coded 400 is about (`itemId` in the body: every `PRODUCT_GRID_*`
     * definition refusal names its grid), so the editor draws the refusal under that question
     * instead of only in the page banner. Null when the body names none.
     */
    readonly itemId: string | null = null,
    /**
     * The associations a carte publish refused `CARTE_ROSTER_MISSING` names (`associationIds`): their
     * rosters were sent empty while they have members, so the editor re-reads exactly those. Null
     * when the body names none ({@link associationIdsOf}).
     */
    readonly associationIds: string[] | null = null,
    /**
     * How many people asked to be told of a form's opening and would be pushed by the move a
     * `FORM_OPENING_NOTIFIES` refusal stopped ({@link askerCountOf}), so the editor words the number.
     */
    readonly askerCount: number | null = null,
    /**
     * Whether that move pushes them right away (the new opening is now or past) or at the new
     * opening ({@link openingImmediateOf}); the sentence must say which. Null when the body says none.
     */
    readonly openingImmediate: boolean | null = null
  ) {
    super(status, code, message);
    this.name = 'SocialApiError';
  }
}

/**
 * The body `code` of social-service's 409 when a manager deletes a cotisation tier people still
 * hold: its `holderCount` rides beside it. They are moved to another tier (or revoked) first.
 */
export const TIER_HAS_HOLDERS = 'TIER_HAS_HOLDERS';

/**
 * The body `code` of social-service's 409 when a manager deletes a cotisation tier while one of its
 * payments may still land (at most about 35 minutes after it was opened).
 */
export const TIER_CHECKOUT_OPEN = 'TIER_CHECKOUT_OPEN';

/** Reads the `associationIds` string array a refusal body carries; `null` when it carries none. */
export function associationIdsOf(body: unknown): string[] | null {
  if (!body || typeof body !== 'object') return null;
  const { associationIds } = body as Record<string, unknown>;
  if (!Array.isArray(associationIds)) return null;
  const ids = associationIds.filter((id): id is string => typeof id === 'string');
  return ids.length > 0 ? ids : null;
}

/** Reads the whole, positive `holderCount` a `TIER_HAS_HOLDERS` body carries; `null` otherwise. */
export function holderCountOf(body: unknown): number | null {
  if (!body || typeof body !== 'object') return null;
  const { holderCount } = body as Record<string, unknown>;
  return typeof holderCount === 'number' && Number.isInteger(holderCount) && holderCount > 0
    ? holderCount
    : null;
}

/** Reads the whole, positive `askers` a `FORM_OPENING_NOTIFIES` body carries; `null` otherwise. */
export function askerCountOf(body: unknown): number | null {
  if (!body || typeof body !== 'object') return null;
  const { askers } = body as Record<string, unknown>;
  return typeof askers === 'number' && Number.isInteger(askers) && askers > 0 ? askers : null;
}

/** Reads the `immediate` flag a `FORM_OPENING_NOTIFIES` body carries; `null` otherwise. */
export function openingImmediateOf(body: unknown): boolean | null {
  if (!body || typeof body !== 'object') return null;
  const { immediate } = body as Record<string, unknown>;
  return typeof immediate === 'boolean' ? immediate : null;
}

/** The allowed range of an `AMOUNT_OUT_OF_RANGE` refusal, in cents (`maxCents` null = unbounded). */
export interface AmountBounds {
  minCents: number;
  maxCents: number | null;
}

/**
 * Reads the allowed range an amount refusal carries beside its `code`, from an already-parsed body.
 * THE ONE READER: every helper that builds a {@link SocialApiError} from a refusal (`socialRefusal`
 * here, the forms and bookings ones) passes its body through this, so no surface loses the bounds
 * and falls back to the server's English sentence. `null` when the body carries no integer range.
 */
export function amountBoundsOf(body: unknown): AmountBounds | null {
  if (!body || typeof body !== 'object') return null;
  const { minCents, maxCents } = body as Record<string, unknown>;
  if (typeof minCents !== 'number' || !Number.isInteger(minCents)) return null;
  if (maxCents === null) return { minCents, maxCents: null };
  if (typeof maxCents !== 'number' || !Number.isInteger(maxCents)) return null;
  return { minCents, maxCents };
}

/**
 * Types a refused response at the THROW: the status always, the server's `code` when its JSON body
 * carries one. Every non-`request` call here (multipart uploads through a bare `fetch`, the xlsx
 * export, the provider lookup) threw `new Error('... ' + res.status)` instead, which spelt the
 * number into a sentence nobody could read back - so a refused logo upload and a refused card icon
 * were indistinguishable from a dead network. Use it as `throw await socialRefusal(res)`.
 */
export async function socialRefusal(res: Response): Promise<SocialApiError> {
  const raw = await res.text().catch(() => '');
  let message = raw || res.statusText;
  let code: string | null = null;
  let amountBounds: AmountBounds | null = null;
  let holderCount: number | null = null;
  let associationIds: string[] | null = null;
  let askerCount: number | null = null;
  let openingImmediate: boolean | null = null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      'message' in parsed &&
      typeof (parsed as Record<string, unknown>).message === 'string'
    ) {
      message = (parsed as Record<string, string>).message;
    }
    // Nest serialises `throw new XException({ code, message })` as the body itself, so the code
    // sits beside the message rather than under an envelope.
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as Record<string, unknown>).code === 'string'
    ) {
      code = (parsed as Record<string, string>).code;
    }
    // An amount refusal carries its allowed range beside the code, as numbers.
    amountBounds = amountBoundsOf(parsed);
    // A tier delete refused for its holders carries how many, as a number.
    holderCount = holderCountOf(parsed);
    // A carte publish refused for a roster sent empty names the associations, as ids.
    associationIds = associationIdsOf(parsed);
    // A form edit moving the opening earlier names how many people it would push.
    askerCount = askerCountOf(parsed);
    openingImmediate = openingImmediateOf(parsed);
  } catch {
    // Ignore JSON parse failure: message is the raw error text and there is no code to read
  }
  return new SocialApiError(
    message,
    code,
    res.status,
    amountBounds,
    holderCount,
    null,
    associationIds,
    askerCount,
    openingImmediate
  );
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const base = socialUrl();
  const res = await apiFetch(`${base}${path}`, init as any);
  if (!res.ok) throw await socialRefusal(res);
  // A successful response is not always JSON: DELETEs and void POSTs answer 204, or 200 with an
  // empty body. `res.json()` on those throws "unexpected end of data", turning a call that WORKED
  // into a visible error - and, worse, skipping whatever the caller does after it (a revoked
  // cotisant stayed listed because the row removal never ran).
  if (res.status === 204) return undefined as T;
  const raw = await res.text();
  return (raw ? JSON.parse(raw) : undefined) as T;
}

// ── Public ────────────────────────────────────────────────────────────────

/** Lists associations. Pass `type` to restrict to regular associations or promo lists. */
/**
 * The association directory, held for five minutes and shared by every screen that draws it.
 *
 * FOURTEEN CALL SITES READ THIS LIST and every one of them asked the server again on mount -
 * `/associations`, `/directory`, `/lists`, `/shop`, `/calendar`, the admin screens, the co-owner
 * picker, the post composer. Switching between two of those tabs was two identical round trips to
 * redraw a list that had not changed, and on a narrow link that round trip IS the tab switch.
 *
 * FIVE MINUTES IS NOT THE MECHANISM THAT KEEPS IT RIGHT - {@link invalidateAssociationDirectory}
 * is, called by every write below that can change what this returns. The TTL is the floor under a
 * change made somewhere this client cannot see (another member's browser, a moderator), which is
 * the only case it has to cover.
 *
 * PER READER SINCE D37: the directory scope depends on WHO asks (their spaces, their memberships),
 * so a list held across a sign-in would show the previous account's directory.
 */
const associationDirectory = new SharedCache<Association[]>(5 * 60_000, { perReader: true });

/** What the server lists (D37): the reader's directory, or the whole catalogue. */
type DirectoryScope = 'directory' | 'all';

/** The association map's filter: associations whose rules reach a space matching it. */
export interface AssociationDirectoryFilter {
  campus?: Campus;
  formation?: Formation;
}

const directoryKey = (
  scope: DirectoryScope,
  type?: 'association' | 'list' | 'institution',
  filter: AssociationDirectoryFilter = {}
) => `${scope}|${type ?? 'all'}|${filter.campus ?? '*'}|${filter.formation ?? '*'}`;

function loadDirectory(
  scope: DirectoryScope,
  type?: 'association' | 'list' | 'institution',
  filter: AssociationDirectoryFilter = {}
): Promise<Association[]> {
  return associationDirectory.load(directoryKey(scope, type, filter), () => {
    const qs = new URLSearchParams({ scope });
    if (type) qs.set('type', type);
    if (filter.campus) qs.set('campus', filter.campus);
    if (filter.formation) qs.set('formation', filter.formation);
    return request<Association[]>(`/api/associations?${qs.toString()}`);
  });
}

/**
 * THE WHOLE CATALOGUE, for every screen that PICKS an association rather than browsing them - a
 * co-organiser, a list's parent, a delegation, a past role, the shop's names, the admin pages. It
 * asks `scope=all` by name: the server's default is the reader's directory (D37).
 */
export async function listAssociations(
  type?: 'association' | 'list' | 'institution'
): Promise<Association[]> {
  return loadDirectory('all', type);
}

/**
 * THE READER'S DIRECTORY (D37): the associations whose audience reaches one of the reader's spaces,
 * plus the ones they belong to, plus the ones a nominative read grant of theirs reaches. Only the
 * three directory pages (`/associations`, `/lists`, `/institutions`) read it -
 * a hidden association is not listed there, and its page stays reachable by its link.
 */
export async function listAssociationDirectory(
  type?: 'association' | 'list' | 'institution',
  filter: AssociationDirectoryFilter = {}
): Promise<Association[]> {
  return loadDirectory('directory', type, filter);
}

/**
 * Drops the held directory, every type at once.
 *
 * EVERY TYPE, BECAUSE ONE ASSOCIATION IS IN SEVERAL OF THEM: the untyped listing contains both
 * bands, and a `type` can itself be edited. Dropping only the key the caller happens to know would
 * leave the other two disagreeing with it, which is worse than the request it saved.
 */
export function invalidateAssociationDirectory(): void {
  associationDirectory.invalidate();
}

export async function getAssociation(id: string): Promise<Association> {
  return request<Association>(`/api/associations/${encodeURIComponent(id)}`);
}

/** The catalogue snapshots that already had their ONE re-read after a miss (see below). */
const catalogueReread = new WeakSet<Association[]>();
/** Ids already reported missing this session: one line per id, never one per card. */
const catalogueMissLogged = new Set<string>();

/**
 * One association out of the SHARED, CACHED catalogue ({@link listAssociations}), or `null` when it
 * is not in it. For a screen that shows MANY associations by id (a feed of live cards): the
 * catalogue is one request for all of them, where {@link getAssociation} is one distinct address
 * per association.
 *
 * A MISS RE-READS THE CATALOGUE AT MOST ONCE PER SNAPSHOT: an association created after the cache
 * filled must not wait out its five minutes. Every card that misses on the same snapshot shares that
 * one re-read (the cache's single flight), and a miss after it stays `null`, logged once per id.
 */
export async function getAssociationFromCatalogue(id: string): Promise<Association | null> {
  let list = await listAssociations();
  let found = list.find((a) => a.id === id) ?? null;
  if (!found) {
    if (!catalogueReread.has(list)) {
      catalogueReread.add(list);
      invalidateAssociationDirectory();
    }
    list = await listAssociations();
    catalogueReread.add(list);
    found = list.find((a) => a.id === id) ?? null;
  }
  if (!found && !catalogueMissLogged.has(id)) {
    catalogueMissLogged.add(id);
    console.warn(`[ASSOCIATIONS] ${id.slice(0, 8)} is not in the catalogue, even re-read`);
  }
  return found;
}

export async function getAssociationBySlug(slug: string): Promise<Association> {
  return request<Association>(`/api/associations/slug/${encodeURIComponent(slug)}`);
}

/** The association page in one answer (`GET associations/slug/:slug/page`). */
export interface AssociationPage {
  association: Association;
  members: AssociationMember[];
  products: AssociationProduct[];
  partnerships: PartnershipCard[];
  /** Whether the reader follows it; always false for a caller with no session. */
  following: boolean;
}

/**
 * The association page's reads in ONE request: the association by slug, its roster, its shop, its
 * partnership cards and the reader's follow state. They used to be two serial levels, the second
 * keyed by the id the first returned: one round trip a weak link pays in full.
 */
export async function getAssociationPageBySlug(slug: string): Promise<AssociationPage> {
  try {
    return await request<AssociationPage>(
      `/api/associations/slug/${encodeURIComponent(slug)}/page`
    );
  } catch (err) {
    // A 404 is an unknown slug OR an estate that predates this route (legacy-compatibility.md,
    // "association page in one read"): say which suspect it is before it surfaces as "not found".
    // There is no fallback to the four old reads - a fallback is a signal, never a path.
    if (err instanceof ApiRefusalError && err.status === 404) {
      Log.w(
        'associations.page',
        '[LEGACY] GET slug/:slug/page answered 404: an unknown slug, or an estate older than the route',
        { slug }
      );
    }
    throw err;
  }
}

export async function listMembers(associationId: string): Promise<AssociationMember[]> {
  return request<AssociationMember[]>(
    `/api/associations/${encodeURIComponent(associationId)}/members`
  );
}

/**
 * Events of an association, INCLUDING the ones it only co-owns - which is why every row carries its
 * own owner identity and the caller must never stamp `associationId` onto them as the owner.
 */
export async function listAssociationCalendarEvents(
  associationId: string,
  opts: {
    from?: string;
    to?: string;
    includePending?: boolean;
    includeRejected?: boolean;
    /**
     * REQUIRED, never defaulted: one row per SESSION of a recurring event (key them by `eventKey`).
     * Every caller names its mode so the server's default can change without breaking one.
     */
    occurrences: boolean;
  }
): Promise<AssociationCalendarFeedEvent[]> {
  const q = new URLSearchParams();
  if (opts.occurrences) q.set('occurrences', '1');
  if (opts.from) q.set('from', opts.from);
  if (opts.to) q.set('to', opts.to);
  if (opts.includePending) q.set('includePending', 'true');
  if (opts.includeRejected) q.set('includeRejected', 'true');
  const qs = q.toString();
  return request<AssociationCalendarFeedEvent[]>(
    `/api/associations/${encodeURIComponent(associationId)}/events${qs ? `?${qs}` : ''}`
  );
}

/** Aggregated public agenda for a date range (optional `associationId` filter). */
export async function listAggregatedCalendarFeed(opts: {
  from: string;
  to: string;
  associationId?: string;
  /** D40: keep the events a space of this campus / formation reaches. */
  campus?: Campus | null;
  formation?: Formation | null;
  /** Opt-in: includes pending events (honoured only for proposers/BDE/admin). Never passed for the PDF export. */
  includePending?: boolean;
  /**
   * REQUIRED, never defaulted: one row per SESSION of a recurring event (key them by `eventKey`).
   * Every caller names its mode so the server's default can change without breaking one.
   */
  occurrences: boolean;
}): Promise<AssociationCalendarFeedEvent[]> {
  const q = new URLSearchParams();
  if (opts.occurrences) q.set('occurrences', '1');
  q.set('from', opts.from);
  q.set('to', opts.to);
  if (opts.associationId?.trim()) q.set('associationId', opts.associationId.trim());
  if (opts.campus) q.set('campus', opts.campus);
  if (opts.formation) q.set('formation', opts.formation);
  if (opts.includePending) q.set('includePending', 'true');
  return request<AssociationCalendarFeedEvent[]>(`/api/associations/calendar/feed?${q.toString()}`);
}

/**
 * Signed in - ONE agenda event by id, as the reader's own agenda would show it (a notification or
 * push names an event this way). The server's agenda rules decide: an event the reader may not see
 * and one that is gone are the same 404.
 */
export async function getCalendarEventById(
  eventId: string,
  /** One session of a series (`t<ms>`); without it a series answers its next session. */
  occurrenceKey?: string
): Promise<AssociationCalendarFeedEvent> {
  const q = occurrenceKey ? `?occurrence=${encodeURIComponent(occurrenceKey)}` : '';
  return request<AssociationCalendarFeedEvent>(
    `/api/associations/calendar/events/${encodeURIComponent(eventId)}${q}`
  );
}

/**
 * The spaces (formation x campus) the signed-in reader's agenda reaches: the options of the agenda's
 * space filter. A reading aid for a view setting - it grants and refuses nothing.
 */
export async function listAgendaReachedSpaces(): Promise<{ formation: string; campus: string }[]> {
  return request<{ formation: string; campus: string }[]>('/api/associations/calendar/spaces');
}

/** The selection a subscription link is asked for: a side left empty is "any". */
export interface AgendaFeedSelection {
  campus?: Campus | '' | null;
  formation?: Formation | '' | null;
  associationId?: string;
}

/**
 * Asks the server for the reader's SUBSCRIPTION LINK for a selection (owner, 2026-11-14, "Respecter
 * les publics"): the token names a row bound to the reader's account, and the feed it opens is the
 * reader's own agenda, re-read at every poll - never more than they see. The same selection answers
 * the same token until the reader revokes. Bounded like the selector (403
 * `AGENDA_SELECTION_FORBIDDEN` outside the reader's own spaces). Needs a session.
 */
export async function requestAgendaSubscription(selection: AgendaFeedSelection): Promise<string> {
  const body: Record<string, string> = {};
  if (selection.campus) body.campus = selection.campus;
  if (selection.formation) body.formation = selection.formation;
  if (selection.associationId?.trim()) body.associationId = selection.associationId.trim();
  const res = await request<{ token: string }>('/api/associations/calendar/subscription', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return res.token;
}

/**
 * Revokes EVERY subscription link of the reader: each link they handed out stops answering, and
 * the next {@link requestAgendaSubscription} answers a new one. Resolves to how many were revoked.
 */
export async function revokeAgendaSubscriptions(): Promise<number> {
  const res = await request<{ revoked: number }>('/api/associations/calendar/subscriptions', {
    method: 'DELETE',
  });
  return res.revoked;
}

/**
 * The path of a subscription link: the token ALONE (the server refuses it beside a selection or a
 * `sig`), and no window - the server serves its rolling one, so a link saved today still shows the
 * coming months a year from now.
 */
export function agendaSubscriptionIcsPath(token: string): string {
  return `/api/associations/calendar/feed.ics?${new URLSearchParams({ token }).toString()}`;
}

/** Absolute URL of a subscription link (`agendaSubscriptionIcsPath`), for a calendar app. */
export function agendaSubscriptionIcsAbsoluteUrl(token: string): string {
  return absoluteSocialUrl(agendaSubscriptionIcsPath(token));
}

/** Path + query of ONE event's `.ics` link (its window, its id and the server's signature of it). */
export function aggregatedCalendarFeedIcsPath(opts: {
  from: string;
  to: string;
  /** Narrows the feed to this one event - the link that adds a single evening to a calendar. */
  eventId: string;
  /** The server's signature of that event's link (`icsSig`); the link is refused without it. */
  sig: string;
}): string {
  const q = new URLSearchParams();
  q.set('from', opts.from);
  q.set('to', opts.to);
  q.set('eventId', opts.eventId.trim());
  q.set('sig', opts.sig.trim());
  return `/api/associations/calendar/feed.ics?${q.toString()}`;
}

/** `path` made absolute: `socialUrl()` when set (Tauri / split API), else this page's origin. */
function absoluteSocialUrl(path: string): string {
  const base = socialUrl();
  if (base) return `${base}${path}`;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${path}`;
  }
  return path;
}

export async function createAssociationCalendarEvent(
  associationId: string,
  payload: CreateAssociationCalendarEventPayload
): Promise<AssociationCalendarEvent> {
  return request<AssociationCalendarEvent>(
    `/api/associations/${encodeURIComponent(associationId)}/events`,
    { method: 'POST', body: JSON.stringify(payload) }
  );
}

/**
 * The spaces an institution's EVENT may target (owner, 2026-11-13): its audience's, the statement
 * the write checks a reach against. `associationId` is the event's owner; 403 for a caller who files
 * none of its events, 400 `institution_reach_not_offered` when it is not an institution.
 */
export async function getEventReachOptions(
  associationId: string
): Promise<{ spaces: ReachSpace[] }> {
  return request<{ spaces: ReachSpace[] }>(
    `/api/associations/${encodeURIComponent(associationId)}/events/reach-options`
  );
}

export async function updateAssociationCalendarEvent(
  associationId: string,
  eventId: string,
  payload: UpdateAssociationCalendarEventPayload
): Promise<AssociationCalendarEvent> {
  return request<AssociationCalendarEvent>(
    `/api/associations/${encodeURIComponent(associationId)}/events/${encodeURIComponent(eventId)}`,
    { method: 'PATCH', body: JSON.stringify(payload) }
  );
}

/**
 * Every co-organiser of an event with its state (D39): `accepted` co-organises (rights and reach),
 * `pending` was asked and has not answered, `refused` said no and is not asked again. For the
 * event's editors only (the same right as editing it through `associationId`).
 */
export async function listEventCoOrganisers(
  associationId: string,
  eventId: string
): Promise<CalendarEventCoOrganiserState[]> {
  return request<CalendarEventCoOrganiserState[]>(
    `/api/associations/${encodeURIComponent(associationId)}/events/${encodeURIComponent(eventId)}/co-organisers`
  );
}

/**
 * Which side the signed-in caller writes an event from (owner decision E2): `organiser`, or
 * `partner` - an accepted co-organiser, who edits the text and the poster and may withdraw, but
 * never changes the date or the partner list and never deletes. The SERVER's answer, from the rule
 * it enforces on the write, so the form hides exactly what the write would refuse.
 */
export type EventWriteSide = 'organiser' | 'partner';

/** `GET .../events/:eventId/write-side`: the side the caller writes the event from through `associationId`. */
export async function getEventWriteSide(
  associationId: string,
  eventId: string
): Promise<{ side: EventWriteSide }> {
  return request<{ side: EventWriteSide }>(
    `/api/associations/${encodeURIComponent(associationId)}/events/${encodeURIComponent(eventId)}/write-side`
  );
}

/**
 * What an owed (offline) event delete was confirmed on: the event as the member saw it and the
 * registration marker the SERVER served with it (never a device time). The server refuses it (409
 * `EVENT_DELETE_STALE`) when the event changed or the marker moved. A direct delete sends none.
 */
export interface EventDeleteBase {
  title: string;
  description?: string | null;
  startsAt: string;
  endsAt?: string | null;
  kind?: string;
  marker: string;
}

export async function deleteAssociationCalendarEvent(
  associationId: string,
  eventId: string,
  base?: EventDeleteBase
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/api/associations/${encodeURIComponent(associationId)}/events/${encodeURIComponent(eventId)}`,
    base
      ? {
          method: 'DELETE',
          body: JSON.stringify({ base }),
          headers: { 'Content-Type': 'application/json' },
        }
      : { method: 'DELETE' }
  );
}

/** What `PUT .../occurrences/:key` takes: the difference of one session (or it and the following) from the series. */
export interface CalendarOccurrenceChange {
  scope: 'one' | 'following';
  cancelled?: boolean;
  title?: string;
  description?: string;
  /** Wall-clock minutes the session moves by (negative = earlier), at most a week. */
  shiftMinutes?: number;
  /** Wall-clock minutes the session lasts. */
  durationMinutes?: number;
}

const occurrenceUrl = (associationId: string, eventId: string, key: string) =>
  `/api/associations/${encodeURIComponent(associationId)}/events/${encodeURIComponent(eventId)}/occurrences/${encodeURIComponent(key)}`;

/**
 * Changes one session of a series, or it and the following ones (owner, 2026-12-24). A MOVE of a
 * validated series waits for the BDE, alone; a cancel or a reword does not.
 */
export async function setCalendarOccurrence(
  associationId: string,
  eventId: string,
  key: string,
  change: CalendarOccurrenceChange
): Promise<AssociationCalendarEvent> {
  const event = await request<AssociationCalendarEvent>(
    occurrenceUrl(associationId, eventId, key),
    {
      method: 'PUT',
      body: JSON.stringify(change),
    }
  );
  void loadAdminQueueCounts();
  return event;
}

/** Puts a session back as the series says: removes the change of `scope` keyed by it. */
export async function clearCalendarOccurrence(
  associationId: string,
  eventId: string,
  key: string,
  scope: 'one' | 'following'
): Promise<{ restored: boolean }> {
  const result = await request<{ restored: boolean }>(
    `${occurrenceUrl(associationId, eventId, key)}?scope=${scope}`,
    { method: 'DELETE' }
  );
  void loadAdminQueueCounts();
  return result;
}

/** Validates (or, with `reject`, refuses) a moved session of a validated series (BDE or global admin). */
export async function decideCalendarOccurrenceMove(
  associationId: string,
  eventId: string,
  key: string,
  scope: 'one' | 'following',
  verdict: 'validate' | 'reject',
  reason?: string
): Promise<{ ok: boolean; changed: boolean }> {
  const result = await request<{ ok: boolean; changed: boolean }>(
    verdict === 'validate'
      ? `${occurrenceUrl(associationId, eventId, key)}/validate?scope=${scope}`
      : `${occurrenceUrl(associationId, eventId, key)}/reject?scope=${scope}`,
    {
      method: 'POST',
      body: JSON.stringify(verdict === 'reject' ? { reason: reason?.trim() || undefined } : {}),
    }
  );
  void loadAdminQueueCounts();
  return result;
}

export async function validateAssociationCalendarEvent(
  associationId: string,
  eventId: string
): Promise<AssociationCalendarEvent> {
  const event = await request<AssociationCalendarEvent>(
    `/api/associations/${encodeURIComponent(associationId)}/events/${encodeURIComponent(eventId)}/validate`,
    { method: 'POST' }
  );
  // An item left its queue: this reader's badges are asked now, before the server's frame lands.
  void loadAdminQueueCounts();
  return event;
}

/** Rejects a pending calendar event with an optional reason (BDE or global admin only). */
export async function rejectAssociationCalendarEvent(
  associationId: string,
  eventId: string,
  reason?: string
): Promise<AssociationCalendarEvent> {
  const event = await request<AssociationCalendarEvent>(
    `/api/associations/${encodeURIComponent(associationId)}/events/${encodeURIComponent(eventId)}/reject`,
    { method: 'POST', body: JSON.stringify({ reason: reason?.trim() || undefined }) }
  );
  // An item left its queue: this reader's badges are asked now, before the server's frame lands.
  void loadAdminQueueCounts();
  return event;
}

/**
 * Uploads a poster image for a calendar event.
 * Returns the updated event with the new `imageUrl`.
 */
export async function uploadCalendarEventImage(
  associationId: string,
  eventId: string,
  file: File
): Promise<AssociationCalendarEvent> {
  const base = socialUrl();
  const token = await getToken().catch(() => '');
  const fd = new FormData();
  fd.append('file', file);
  assertWithinRequestBudget(fd);
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(
    `${base}/api/associations/${encodeURIComponent(associationId)}/events/${encodeURIComponent(eventId)}/image`,
    { method: 'POST', headers, body: fd }
  );
  if (!res.ok) throw await socialRefusal(res);
  return (await res.json()) as AssociationCalendarEvent;
}

/** Removes the poster image from a calendar event. */
export async function deleteCalendarEventImage(
  associationId: string,
  eventId: string
): Promise<AssociationCalendarEvent> {
  return request<AssociationCalendarEvent>(
    `/api/associations/${encodeURIComponent(associationId)}/events/${encodeURIComponent(eventId)}/image`,
    { method: 'DELETE' }
  );
}

/** A row of the pending queue: the event, and whether THIS caller may decide it. */
export interface PendingCalendarEvent extends AssociationCalendarFeedEvent {
  /**
   * Computed by the server per event: a global admin, or VALIDATE_EVENTS in the BDE of a space the
   * event's association reaches (WP6c step 2). The validate and reject buttons follow it alone.
   */
  canValidate: boolean;
  /** The moved sessions of a series that wait for an answer; the series itself may be validated already. */
  pendingMoves?: PendingCalendarMove[];
}

/** One moved session waiting for the BDE: where it was and where it would go. */
export interface PendingCalendarMove {
  key: string;
  scope: 'one' | 'following';
  originalStartsAt: string;
  startsAt: string;
  endsAt: string | null;
}

/** Response shape for the pending-events queue. */
export interface PendingCalendarEventsResponse {
  /**
   * True when the caller validates SOMETHING - a global admin, or VALIDATE_EVENTS in the BDE of at
   * least one space. It opens the queue; which rows it may decide is each event's `canValidate`.
   */
  canValidate: boolean;
  events: PendingCalendarEvent[];
}

/** Pending events the caller may see, plus a flag indicating whether they can validate them. */
export async function listPendingCalendarEvents(): Promise<PendingCalendarEventsResponse> {
  return request<PendingCalendarEventsResponse>('/api/associations/calendar/pending');
}

/** Association admins - recent posts and forms, used to link a calendar event. */
export async function listAssociationLinkCandidates(
  associationId: string
): Promise<AssociationLinkCandidates> {
  return request<AssociationLinkCandidates>(
    `/api/associations/${encodeURIComponent(associationId)}/link-candidates`
  );
}

/**
 * Signed in - the calendar event pointing to this post, when the reader may see the post. Feed-shaped
 * (association identity included, and its `icsSig`), because the caller opens the calendar's own
 * detail modal with it, which renders that identity.
 */
export async function getCalendarEventLinkedToPost(postId: string): Promise<{
  linkedEvent: AssociationCalendarFeedEvent | null;
}> {
  return request<{ linkedEvent: AssociationCalendarFeedEvent | null }>(
    `/api/posts/${encodeURIComponent(postId)}/calendar-link`
  );
}

/**
 * Signed in - the calendar event pointing at this form, if any and if the reader's audience reaches
 * it (`null` otherwise). Carries the event's `icsSig`.
 */
export async function getCalendarEventLinkedToForm(formId: string): Promise<{
  linkedEvent: AssociationCalendarEvent | null;
}> {
  return request<{ linkedEvent: AssociationCalendarEvent | null }>(
    `/api/forms/${encodeURIComponent(formId)}/calendar-link`
  );
}

/**
 * The post (if any) linking to a calendar event - the reverse of `getCalendarEventLinkedToPost`.
 * Always an association post: `linkedCalendarEventId` is only ever set alongside `associationId`.
 */
export interface LinkedPostSummary {
  id: string;
  markdown: string;
  createdAt: string;
  association: { id: string; name: string; slug: string; logoUrl: string | null };
}

export async function getPostLinkedToCalendarEvent(eventId: string): Promise<{
  linkedPost: LinkedPostSummary | null;
}> {
  return request<{ linkedPost: LinkedPostSummary | null }>(
    `/api/posts/calendar-link/${encodeURIComponent(eventId)}`
  );
}

// ── Authenticated ─────────────────────────────────────────────────────────

/**
 * The caller's own memberships, held for five minutes and shared by every caller.
 *
 * ONE CACHE OVER THE ENDPOINT, NOT ONE PER CALLER - which is the reasoning already written into
 * {@link ensureMyAssociations} below and was true of the raw function too: `/associations` asks for
 * it beside the directory, the post composer asks for it, the flag probe asks for it, and two
 * caches over the same endpoint drift the moment one is forced and the other is not. So the probe
 * now reads THROUGH this rather than beside it.
 */
const myMemberships = new SharedCache<Association[]>(5 * 60_000, { perReader: true });

/** The caller's BDE reach (`getMyBdeReach`), cleared WITH the memberships: they move together. */
const myBdeReach = new SharedCache<BdeReach>(5 * 60_000, { perReader: true });

export async function listMyAssociations(): Promise<Association[]> {
  return myMemberships.load('me', () => request<Association[]>('/api/associations/me/list'));
}

/**
 * Drops the held memberships AND the flag probe derived from them.
 *
 * BOTH, ALWAYS: the flags are a pure function of the list, so a list dropped without the probe
 * leaves `isAssociationSuperAdmin()` answering from a membership nobody holds any more.
 */
export function invalidateMyAssociations(): void {
  myMemberships.invalidate();
  myBdeReach.invalidate();
  myAssociationsProbe = null;
  myAssociationsProbeFailed = false;
}

/**
 * The associations whose BDE grants the caller each SCOPED power (WP6c step 2), as the server's
 * own predicate computes them: `validateEvents` (validate, edit, deposit on, declare a break for)
 * and `manageAsso` (administer as a super-admin: MANAGE_ASSO in its parent BDE, or itself when a
 * BDE, WP-D2). A BDE governs its children, never all associations, so "is a BDE somewhere"
 * (`holdsBdeFlag`) cannot draw a control on ONE association. A global admin holds every power and is not in these lists - callers OR that tier.
 */
export interface BdeReach {
  validateEvents: string[];
  manageAsso: string[];
}

/**
 * The caller's BDE reach, cached per reader. A failure is an EMPTY reach, logged: it hides the
 * per-association BDE controls, which the server would have refused anyway, and the log says why.
 */
export async function getMyBdeReach(): Promise<BdeReach> {
  try {
    return await myBdeReach.load('me', () => request<BdeReach>('/api/associations/me/bde-reach'));
  } catch (err) {
    console.error('[associations] BDE reach probe failed, every scoped BDE control hidden', err);
    return { validateEvents: [], manageAsso: [] };
  }
}

/** Who wants to know each time a membership probe ends in an ANSWER (not a failure). */
const probeAnsweredListeners = new Set<() => void>();

/**
 * Calls `listener` (no payload: it re-reads {@link ensureMyAssociations}, which is the CURRENT
 * reader's) whenever a membership probe is answered, including the retry of a failed one. Returns
 * the unsubscribe.
 */
export function onMyAssociationsAnswered(listener: () => void): () => void {
  probeAnsweredListeners.add(listener);
  return () => probeAnsweredListeners.delete(listener);
}

/** Session cache for the membership probe; deduplicates concurrent callers. */
let myAssociationsProbe: Promise<Association[]> | null = null;
/** Whether the probe above ended in a failure (its list is then `[]`, which is NOT "belongs to nothing"). */
let myAssociationsProbeFailed = false;
/** The one-shot reconnect subscription that owes a failed probe its retry; null when none is owed. */
let stopProbeReconnect: (() => void) | null = null;

/**
 * Whether the membership probe FAILED: its `[]` then says nothing about what the reader belongs to.
 * For a caller that must not act on "no memberships" when that is only a failure (the follow chip
 * offers nothing it cannot tell is not the reader's own).
 */
export function didMyAssociationsProbeFail(): boolean {
  return myAssociationsProbeFailed;
}

// The probe is not a SharedCache - it is one promise holding three derived flags - so it enrols
// itself. The list beside it does so through its own `perReader` option, and both have to go: a
// probe kept across a sign-in answers `isAssociationSuperAdmin()` for the previous account.
registerPerReaderCache(() => {
  myAssociationsProbe = null;
  myAssociationsProbeFailed = false;
});

/**
 * Re-asks a FAILED membership probe, once, and does nothing when the last probe did not fail.
 *
 * A FAILURE IS A STATE, NOT AN ANSWER. Fail-closed is right for the moment (every BDE flag denied),
 * but the `[]` it hands back must not outlive the cause: it stays held only so that callers do not
 * each re-ask a server that just refused, and two EVENTS - never a clock - lift it: the
 * connectivity reconnect ({@link ensureMyAssociations} arms it) and the next navigation (the root
 * layout calls this from `beforeNavigate`). A retry that fails again is held and armed again; one
 * in flight is shared by whoever asks meanwhile, because the failed state is already cleared.
 */
export async function retryFailedMyAssociationsProbe(): Promise<void> {
  if (!myAssociationsProbeFailed) return;
  console.info('[associations] membership probe failed earlier, asking again');
  await ensureMyAssociations(true);
}

/** Arms the one reconnect that retries a failed probe; one subscription however many failures. */
function owedProbeRetryOnReconnect(): void {
  if (stopProbeReconnect) return;
  stopProbeReconnect = connectivity.onReconnect(() => {
    stopProbeReconnect?.();
    stopProbeReconnect = null;
    void retryFailedMyAssociationsProbe();
  });
}

/**
 * Loads the caller's memberships once per session and publishes EVERY BDE-derived flag from that
 * one answer.
 *
 * One request rather than one per flag: the screens that need these ask for several at once - the
 * admin layout wants the super-admin and the moderator tier in the same breath - and two caches
 * over the same endpoint would drift the moment one is force-refreshed and the other is not.
 *
 * A failure is a refusal of every flag, logged at WARN with the status, and it is a FAILED STATE
 * ({@link didMyAssociationsProbeFail}) retried on the next reconnect or navigation
 * ({@link retryFailedMyAssociationsProbe}); a silently empty membership list is indistinguishable
 * from a user who belongs to nothing, and would hide a control with no trace.
 *
 * What each caller does with that `[]`: `ensureMayOpenAdmin` reads the three flags (all denied, so
 * the admin shell stays shut until the retry); the three `ensure*` flag probes below return false;
 * the dashboard draws no membership entries; the follow chip asks {@link didMyAssociationsProbeFail}
 * and offers nothing it cannot tell is not the reader's own. A retry that succeeds publishes the
 * flags through the same user-state setters, which the reactive callers read.
 */
export async function ensureMyAssociations(force = false): Promise<Association[]> {
  if (force) invalidateMyAssociations();
  if (!myAssociationsProbe) {
    myAssociationsProbe = listMyAssociations()
      .then((assos) => {
        setAssociationSuperAdmin(holdsBdeFlag(assos, AssociationPermissionFlag.MANAGE_ASSO));
        setContentModerator(holdsModerationDoor(assos));
        setEventValidator(holdsBdeFlag(assos, AssociationPermissionFlag.VALIDATE_EVENTS));
        for (const listener of probeAnsweredListeners) {
          try {
            listener();
          } catch (err) {
            console.error('[associations] a membership listener threw', err);
          }
        }
        return assos;
      })
      .catch((err) => {
        const status = err instanceof ApiRefusalError ? err.status : 'no answer';
        console.warn(
          `[associations] membership probe failed (${status}), every BDE flag denied until the next reconnect or navigation`,
          err
        );
        myAssociationsProbeFailed = true;
        owedProbeRetryOnReconnect();
        setAssociationSuperAdmin(false);
        setContentModerator(false);
        setEventValidator(false);
        return [];
      });
  }
  return myAssociationsProbe;
}

/**
 * Determines whether the current user is a cross-association super-admin (member of a BDE
 * association holding `MANAGE_ASSO`) and publishes it to the reactive user state so
 * `isAssociationSuperAdmin()` reflects it. Cached for the session; pass `force` to re-probe (e.g.
 * after a permission change).
 */
export async function ensureAssociationSuperAdmin(force = false): Promise<boolean> {
  return holdsBdeFlag(await ensureMyAssociations(force), AssociationPermissionFlag.MANAGE_ASSO);
}

/**
 * Determines whether the current user moderates somewhere (`holdsModerationDoor`: `MODERATE` in a
 * BDE or in an institution) and publishes it so `isContentModerator()` reflects it.
 *
 * The client mirror of the server's `isContentModerator`: the moderation screen and the server's
 * guards must open to the same people, or the tier is reachable only by whoever knows the URL.
 */
export async function ensureContentModerator(force = false): Promise<boolean> {
  return holdsModerationDoor(await ensureMyAssociations(force));
}

/** Determines whether the current user may validate pending calendar events. */
export async function ensureEventValidator(force = false): Promise<boolean> {
  return holdsBdeFlag(await ensureMyAssociations(force), AssociationPermissionFlag.VALIDATE_EVENTS);
}

export async function listMyFollowedAssociations(): Promise<
  Pick<Association, 'id' | 'name' | 'slug' | 'logoUrl'>[]
> {
  return request<Pick<Association, 'id' | 'name' | 'slug' | 'logoUrl'>[]>(
    '/api/associations/me/following'
  );
}

/**
 * The answer of a follow. `bellReset`: this follow reset the reader's bell to its default (a new
 * follow after an unfollow, the server's design), so a bell picker still on screen shows a stale
 * level until it takes the default.
 */
export interface FollowAssociationAnswer {
  ok: boolean;
  bellReset?: boolean;
}

export async function followAssociation(associationId: string): Promise<FollowAssociationAnswer> {
  return request<FollowAssociationAnswer>(
    `/api/associations/${encodeURIComponent(associationId)}/follow`,
    {
      method: 'POST',
    }
  );
}

export async function unfollowAssociation(associationId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/associations/${encodeURIComponent(associationId)}/follow`, {
    method: 'DELETE',
  });
}

export async function createAssociation(payload: CreateAssociationPayload): Promise<Association> {
  const created = await request<Association>('/api/associations', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  invalidateAssociationDirectory();
  return created;
}

// ── Association creation requests (owner, 2026-12-24: any student asks, the BDE decides) ─────────

/** What a student may ask for: never an institution. */
export type AssociationRequestKind = 'association' | 'list';

/** A BDE a student may address: it governs one of their own spaces. */
export interface AssociationRequestBde {
  id: string;
  name: string;
  slug: string;
}

/** What the request form needs: the BDEs to choose from and the pending places the account has left. */
export interface AssociationRequestOptions {
  bdes: AssociationRequestBde[];
  pending: number;
  limit: number;
}

/** One request, as the requester's list and the deciders' queue both read it. */
export interface AssociationCreationRequest {
  id: string;
  name: string;
  description: string | null;
  type: AssociationRequestKind;
  logoUrl: string | null;
  status: 'pending' | 'accepted' | 'refused' | 'withdrawn';
  bdeId: string;
  bdeName: string;
  requesterId: string;
  requesterName: string;
  refusalReason: string | null;
  createdAssociationId: string | null;
  createdAssociationSlug: string | null;
  createdAt: string;
}

/** The BDEs the caller may address and how many pending requests they may still hold. */
export async function getAssociationRequestOptions(): Promise<AssociationRequestOptions> {
  return request<AssociationRequestOptions>('/api/associations/requests/options');
}

/** Files a request; `bdeId` may be left out when exactly one BDE governs the caller. */
export async function fileAssociationRequest(payload: {
  name: string;
  description?: string;
  type: AssociationRequestKind;
  /** The own-media address of a logo uploaded while filing (`uploadRequestLogo`). */
  logoUrl?: string;
  bdeId?: string;
}): Promise<AssociationCreationRequest> {
  return request<AssociationCreationRequest>('/api/associations/requests', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** The caller's own requests, every status, newest first. */
export async function listMyAssociationRequests(): Promise<AssociationCreationRequest[]> {
  return request<AssociationCreationRequest[]>('/api/associations/requests/mine');
}

/** The requests the caller may decide; `canDecide` is false (and the list empty) for anyone else. */
export async function listPendingAssociationRequests(): Promise<{
  canDecide: boolean;
  requests: AssociationCreationRequest[];
}> {
  return request('/api/associations/requests/pending');
}

/** Accepts a request: the entity is created under its BDE, the requester its first admin. */
export async function acceptAssociationRequest(id: string): Promise<AssociationCreationRequest> {
  const done = await request<AssociationCreationRequest>(
    `/api/associations/requests/${encodeURIComponent(id)}/accept`,
    { method: 'POST', body: '{}' }
  );
  invalidateAssociationDirectory();
  return done;
}

/** Refuses a request, with an optional reason the requester is told. */
export async function refuseAssociationRequest(
  id: string,
  reason?: string
): Promise<AssociationCreationRequest> {
  return request<AssociationCreationRequest>(
    `/api/associations/requests/${encodeURIComponent(id)}/refuse`,
    { method: 'POST', body: JSON.stringify(reason?.trim() ? { reason: reason.trim() } : {}) }
  );
}

/** The requester withdraws their own pending request. */
export async function withdrawAssociationRequest(id: string): Promise<AssociationCreationRequest> {
  return request<AssociationCreationRequest>(
    `/api/associations/requests/${encodeURIComponent(id)}`,
    { method: 'DELETE' }
  );
}

// ── Admin / Owner ─────────────────────────────────────────────────────────

export async function updateAssociation(
  id: string,
  payload: UpdateAssociationPayload
): Promise<Association> {
  const updated = await request<Association>(`/api/associations/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
  invalidateAssociationDirectory();
  return updated;
}

/**
 * Deletes an association. `overrideCashiers` is a PLATFORM ADMIN's "delete anyway" past
 * `LYDIA_CASHIERS_LIVE`: the server honours it only for a global admin and only when every owed
 * cashier number is already flagged not confirmed at Lydia (otherwise the same 409 comes back).
 */
export async function deleteAssociation(
  id: string,
  overrideCashiers = false
): Promise<{ ok: boolean }> {
  const result = await request<{ ok: boolean }>(
    `/api/associations/${encodeURIComponent(id)}${overrideCashiers ? '?overrideCashiers=true' : ''}`,
    { method: 'DELETE' }
  );
  invalidateAssociationDirectory();
  return result;
}

/**
 * WHICH LOGO OF A LIST IS BEING WRITTEN.
 *
 * A list can run two themes at once - the campaign's public one and the one it is actually called -
 * so it carries `name2` and `logoMediaId2` beside `name` and `logoUrl`. `second` is a QUERY on the
 * one endpoint, not a second route: the permission flag, the ceiling, the mime allowlist and the
 * deletion of what it replaces are identical, and only the column differs.
 */
export type LogoSlot = 'primary' | 'second';

/** `?slot=second`, or nothing at all - the server reads anything else as the primary slot. */
function logoSlotQuery(slot: LogoSlot): string {
  return slot === 'second' ? '?slot=second' : '';
}

export async function uploadAssociationLogo(
  associationId: string,
  file: File,
  slot: LogoSlot = 'primary'
): Promise<Association> {
  const base = socialUrl();
  const token = await getToken().catch(() => '');
  const fd = new FormData();
  fd.append('file', file);
  assertWithinRequestBudget(fd);
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(
    `${base}/api/associations/${encodeURIComponent(associationId)}/logo${logoSlotQuery(slot)}`,
    {
      method: 'POST',
      headers,
      body: fd,
    }
  );
  if (!res.ok) throw await socialRefusal(res);
  invalidateAssociationDirectory();
  return (await res.json()) as Association;
}

export async function deleteAssociationLogo(
  associationId: string,
  slot: LogoSlot = 'primary'
): Promise<Association> {
  const updated = await request<Association>(
    `/api/associations/${encodeURIComponent(associationId)}/logo${logoSlotQuery(slot)}`,
    { method: 'DELETE' }
  );
  invalidateAssociationDirectory();
  return updated;
}

/**
 * The public URL of a list's SECOND theme logo, or `null` when it has none.
 *
 * It is built from the media id rather than read from a column, because there is no `logoUrl2`:
 * `logoUrl` exists only to carry a `?v=` cache-buster for the primary logo, and a media id changes
 * on every upload, so it is its own buster. ONE derivation, so the two surfaces that render it -
 * the tile and the detail header - cannot disagree about the path.
 */
export function associationSecondLogoSrc(logoMediaId2: string | null | undefined): string | null {
  const id = logoMediaId2?.trim();
  return id ? associationLogoSrc(`/api/media/public/${id}`) : null;
}

/**
 * Adds a member to an association with the given role and permissions bitmask.
 * @param permissions - Bitmask of `AssociationPermissionFlag` values (0 = simple member).
 */
export async function addMember(
  associationId: string,
  userId: string,
  role: string,
  permissions: number
): Promise<AssociationMember> {
  const member = await request<AssociationMember>(
    `/api/associations/${encodeURIComponent(associationId)}/members`,
    { method: 'POST', body: JSON.stringify({ userId, role, permissions }) }
  );
  // The member added may be the caller, and their permissions decide what this session may do.
  invalidateMyAssociations();
  return member;
}

/**
 * Updates a member's role label and/or permissions bitmask.
 * @param permissions - Full new bitmask (replaces the old one entirely).
 */
export async function updateMemberRole(
  associationId: string,
  userId: string,
  role?: string,
  permissions?: number
): Promise<AssociationMember> {
  const member = await request<AssociationMember>(
    `/api/associations/${encodeURIComponent(associationId)}/members/${encodeURIComponent(userId)}`,
    { method: 'PATCH', body: JSON.stringify({ role, permissions }) }
  );
  invalidateMyAssociations();
  return member;
}

/**
 * Removes a member. `lydiaResponsableAcknowledged` is a PLATFORM ADMIN's typed confirmation that
 * removing the association's Lydia Responsable leaves their number's rights at Lydia until it is
 * removed (owner, 2026-11-20); the server ignores it for anyone else.
 */
export async function removeMember(
  associationId: string,
  userId: string,
  opts: { lydiaResponsableAcknowledged?: boolean } = {}
): Promise<{ ok: boolean }> {
  const query = opts.lydiaResponsableAcknowledged ? '?lydiaResponsableAcknowledged=true' : '';
  const result = await request<{ ok: boolean }>(
    `/api/associations/${encodeURIComponent(associationId)}/members/${encodeURIComponent(userId)}${query}`,
    { method: 'DELETE' }
  );
  invalidateMyAssociations();
  return result;
}

/**
 * THE "QUITTER" BUTTON (owner, 2026-11-03): the signed-in user leaves the association. Acts on the
 * caller's own row only. Refused with `SocialApiError.code === LEAVE_REFUSAL.LAST_MEMBER_MANAGER`
 * for its last holder of `MANAGE_MEMBERS`.
 */
export async function leaveAssociation(associationId: string): Promise<void> {
  Log.d('associations.leave', { associationId });
  await request<{ ok: boolean }>(
    `/api/associations/${encodeURIComponent(associationId)}/members/me`,
    { method: 'DELETE' }
  );
  invalidateMyAssociations();
}

/** The typed refusals of {@link leaveAssociation}, read from `SocialApiError.code`. */
export const LEAVE_REFUSAL = {
  LAST_MEMBER_MANAGER: 'ASSOCIATION_LAST_MEMBER_MANAGER',
  /**
   * The member is the association's Lydia Responsable: the role is handed over first, from the
   * payments' cashier section (owner, 2026-11-19). Also a removal by a manager.
   */
  RESPONSABLE_MUST_HAND_OVER: 'LYDIA_RESPONSABLE_MUST_HAND_OVER',
} as const;

/** Updates the display order of members. Requires MANAGE_MEMBERS. `userIds` must be the full ordered list. */
export async function reorderMembers(associationId: string, userIds: string[]): Promise<void> {
  await request<void>(`/api/associations/${encodeURIComponent(associationId)}/members/reorder`, {
    method: 'PATCH',
    body: JSON.stringify({ userIds }),
  });
}

// ── Document vault ────────────────────────────────────────────────────────

export interface AssociationDocument {
  id: string;
  associationId: string;
  name: string;
  description: string | null;
  /** Only present when fetched via `GET /documents/:docId` (detail endpoint). */
  mediaId?: string;
  mimeType: string;
  size: number;
  uploadedBy: string;
  /** `private` = association only; `public` = also visible to document reviewers. */
  visibility: 'private' | 'public';
  /** Original uploaded file name (with extension), preserved across renames. */
  originalFilename?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentVaultStats {
  documents: AssociationDocument[];
  usedBytes: number;
  quotaBytes: number;
}

export interface CreateDocumentPayload {
  name: string;
  description?: string;
  mediaId: string;
  mimeType: string;
  size: number;
  /** Original uploaded file name (with extension), preserved for downloads. */
  originalFilename?: string;
}

/**
 * Returns the hex-encoded 32-byte vault key for the association.
 * The client uses this with HKDF to derive per-document AES-256-GCM keys.
 * Requires MANAGE_DOCUMENTS permission.
 */
export async function getVaultKey(associationId: string): Promise<string> {
  const res = await request<{ key: string }>(
    `/api/associations/${encodeURIComponent(associationId)}/vault-key`
  );
  return res.key;
}

/** Returns the association's vault-encrypted shared notepad ciphertext (base64, empty if unset). */
export async function getAssociationNotesCiphertext(associationId: string): Promise<string> {
  const res = await request<{ ciphertext: string }>(
    `/api/associations/${encodeURIComponent(associationId)}/notes`
  );
  return res.ciphertext ?? '';
}

/** Stores the association's vault-encrypted shared notepad ciphertext (base64). */
export async function saveAssociationNotesCiphertext(
  associationId: string,
  ciphertext: string
): Promise<void> {
  await request(`/api/associations/${encodeURIComponent(associationId)}/notes`, {
    method: 'PUT',
    body: JSON.stringify({ ciphertext }),
  });
}

/** Lists vault documents with quota usage stats. Requires MANAGE_DOCUMENTS. */
export async function listDocuments(associationId: string): Promise<DocumentVaultStats> {
  return request<DocumentVaultStats>(
    `/api/associations/${encodeURIComponent(associationId)}/documents`
  );
}

/**
 * Registers a new document in the vault.
 * Throws a `SocialApiError` with status 409 and code `DOCUMENT_NAME_TAKEN` on name collision, and
 * one with status 413 on quota exceeded (the caller tells them apart by status and code).
 */
export async function createDocument(
  associationId: string,
  payload: CreateDocumentPayload
): Promise<AssociationDocument> {
  return request<AssociationDocument>(
    `/api/associations/${encodeURIComponent(associationId)}/documents`,
    { method: 'POST', body: JSON.stringify(payload) }
  );
}

/** Returns full document detail including mediaId for decryption. Requires MANAGE_DOCUMENTS. */
export async function getDocumentDetail(
  associationId: string,
  docId: string
): Promise<AssociationDocument> {
  return request<AssociationDocument>(
    `/api/associations/${encodeURIComponent(associationId)}/documents/${encodeURIComponent(docId)}`
  );
}

/** Deletes a document and its media blob. Requires MANAGE_DOCUMENTS. */
export async function deleteDocument(
  associationId: string,
  docId: string
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/api/associations/${encodeURIComponent(associationId)}/documents/${encodeURIComponent(docId)}`,
    { method: 'DELETE' }
  );
}

/**
 * Renames a document (display name) and/or changes its visibility (private/public).
 * Rejected (400) when making a password-protected document public. Requires MANAGE_DOCUMENTS.
 */
export async function updateDocument(
  associationId: string,
  docId: string,
  patch: { name?: string; visibility?: 'private' | 'public' }
): Promise<AssociationDocument> {
  return request<AssociationDocument>(
    `/api/associations/${encodeURIComponent(associationId)}/documents/${encodeURIComponent(docId)}`,
    { method: 'PATCH', body: JSON.stringify(patch) }
  );
}

// ── Document reviewers (cross-association public-document access) ─────────────

/** A global document-reviewer grant (school / Maison des eleves staff). */
export interface DocumentReviewerGrant {
  userId: string;
  grantedBy: string;
  createdAt: string;
}

/** A public document exposed to a reviewer, with its server-derived hex CEK. */
export interface ReviewerDocument {
  id: string;
  name: string;
  originalFilename: string | null;
  mimeType: string;
  size: number;
  mediaId: string;
  cek: string;
  createdAt: string;
}

/** Public documents of one association for the cross-association reviewer page. */
export interface ReviewerDocumentGroup {
  associationId: string;
  associationName: string;
  slug: string;
  logoUrl: string | null;
  documents: ReviewerDocument[];
}

/** Probe whether the current user may access the cross-association reviewer page. */
export async function getReviewerAccess(): Promise<boolean> {
  const res = await request<{ hasAccess: boolean }>('/api/associations/reviewer/access');
  return res.hasAccess;
}

/** Lists every association's public documents (reviewer-gated). */
export async function listReviewerDocuments(): Promise<ReviewerDocumentGroup[]> {
  return request<ReviewerDocumentGroup[]>('/api/associations/reviewer/documents');
}

/** Lists all document-reviewer grants. Global admins / BDE super-admins only. */
export async function listDocumentReviewers(): Promise<DocumentReviewerGrant[]> {
  return request<DocumentReviewerGrant[]>('/api/associations/document-reviewers');
}

/** Grants document-reviewer access to a user. Global admins / BDE super-admins only. */
export async function addDocumentReviewer(userId: string): Promise<DocumentReviewerGrant> {
  return request<DocumentReviewerGrant>('/api/associations/document-reviewers', {
    method: 'POST',
    body: JSON.stringify({ userId }),
  });
}

/** Revokes a user's document-reviewer access. Global admins / BDE super-admins only. */
export async function removeDocumentReviewer(userId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/api/associations/document-reviewers/${encodeURIComponent(userId)}`,
    { method: 'DELETE' }
  );
}

// ── Nominative read grants (WP7, global admins only) ───────────────────────────

/** One cell granted to a named account; a null formation is the whole campus. */
export interface ReadGrant {
  userId: string;
  campus: string;
  formation: string | null;
  grantedBy: string;
  createdAt: string;
}

/**
 * One line of the journal: a cell granted or revoked, or a line of the retired switch "voit les
 * commentaires" (`cmt_show` / `cmt_hide`, until 2026-12-23) - a switch line names no cell (`campus` null).
 */
export interface ReadGrantJournalEntry {
  userId: string;
  campus: string | null;
  formation: string | null;
  action: 'grant' | 'revoke' | 'cmt_show' | 'cmt_hide';
  actor: string;
  at: string;
}

/** Current read grants and the recent journal. Global admins only. */
export async function listReadGrants(): Promise<{
  grants: ReadGrant[];
  journal: ReadGrantJournalEntry[];
}> {
  return request('/api/associations/read-grants');
}

/** Grants or revokes one (account x campus x formation) cell. Idempotent; global admins only. */
export async function setReadGrant(
  userId: string,
  campus: string,
  formation: string | null,
  granted: boolean
): Promise<void> {
  await request('/api/associations/read-grants', {
    method: 'PUT',
    body: JSON.stringify({ userId, campus, formation, granted }),
  });
}

// ── Cotisation tags ─────────────────────────────────────────────────────────

/** A membership/cotisation tag granted to a user by an association. */
export interface UserTag {
  id: string;
  userId: string;
  tagName: string;
  issuingAssocId: string | null;
  grantedBy: string;
  expiresAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

/** Lists active tags issued by an association (requires MANAGE_MEMBERS). */
export async function listAssociationTags(associationId: string): Promise<UserTag[]> {
  return request<UserTag[]>(`/api/associations/${encodeURIComponent(associationId)}/tags`);
}

/** Manually grants a cotisation tag to a user (requires MANAGE_MEMBERS). */
export async function grantAssociationTag(
  associationId: string,
  data: { userId: string; tagName: string; expiresAt?: string }
): Promise<UserTag> {
  return request<UserTag>(`/api/associations/${encodeURIComponent(associationId)}/tags`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

/** Revokes a cotisation tag (requires MANAGE_MEMBERS). */
export async function revokeAssociationTag(associationId: string, tagId: string): Promise<void> {
  await request<unknown>(
    `/api/associations/${encodeURIComponent(associationId)}/tags/${encodeURIComponent(tagId)}`,
    { method: 'DELETE' }
  );
}

// ── Cotisant roster ──────────────────────────────────────────────────────────

/** A single row of the association's active cotisant roster (promo-sorted, "Sans promo" last). */
export interface CotisantRosterItem {
  tagId: string;
  userId: string;
  tagName: string;
  grantedAt: string;
  expiresAt: string | null;
  firstName: string | null;
  lastName: string | null;
  /** Promotion year, or null for cotisants without one (externals, staff) - grouped last. */
  promo: number | null;
  /** Tier product name (e.g. "Avec alcool") for multi-tier associations; null for the base tier. */
  tier: string | null;
}

/** One paginated page of the cotisant roster. */
export interface CotisantRosterPage {
  items: CotisantRosterItem[];
  total: number;
  hasMore: boolean;
}

/** Lists the active cotisant roster for an association, paginated and searchable (requires MANAGE_MEMBERS). */
export async function listCotisants(
  associationId: string,
  opts: { search?: string; offset?: number; limit?: number } = {}
): Promise<CotisantRosterPage> {
  const params = new URLSearchParams();
  if (opts.search?.trim()) params.set('search', opts.search.trim());
  if (opts.offset != null) params.set('offset', String(opts.offset));
  if (opts.limit != null) params.set('limit', String(opts.limit));
  const qs = params.toString();
  return request<CotisantRosterPage>(
    `/api/associations/${encodeURIComponent(associationId)}/cotisants${qs ? `?${qs}` : ''}`
  );
}

// ── Legacy cotisation staging (global admin) ─────────────────────────────────

/** Which slice of the legacy staging table to list. */
export type LegacyCotisationStatus = 'all' | 'pending' | 'claimed' | 'collisions';

/** One staged legacy cotisation, joined to the account that claimed it if any. */
export interface LegacyCotisationAdminItem {
  id: string;
  /** What the source file said, verbatim - accents intact, unlike `matchKey`. */
  sourceLabel: string;
  /** The normalized key the claim matches on. The gap between the two spellings IS the diagnosis. */
  matchKey: string;
  associationId: string;
  associationName: string | null;
  variantKey: string | null;
  sourceBatch: string;
  claimedByUserId: string | null;
  claimedAt: string | null;
  /** "granted", or "already-held" when Canari already knew a cotisation for that association. */
  disposition: string | null;
  claimantFirstName: string | null;
  claimantLastName: string | null;
  claimantPromo: number | null;
  /** Rows sharing this `(matchKey, association)`. Above 1 is a homonym nothing can resolve alone. */
  keyRowCount: number;
  createdAt: string;
}

/** One page of the staging table, plus the estate-wide tallies the tabs are labelled with. */
export interface LegacyCotisationAdminPage {
  items: LegacyCotisationAdminItem[];
  /** Rows matching the current status and search - what pagination walks. */
  total: number;
  hasMore: boolean;
  /** Tallies over the WHOLE table, never the filtered slice. */
  counts: { pending: number; claimed: number; collisions: number };
}

/**
 * Lists the legacy cotisation staging table (global admin only).
 *
 * Mounted under `/api/associations/admin/` rather than `/api/admin/`, which nginx proxies to
 * chat-gateway; the path is the one that reaches social-service.
 */
export async function listLegacyCotisations(
  opts: {
    status?: LegacyCotisationStatus;
    search?: string;
    offset?: number;
    limit?: number;
  } = {}
): Promise<LegacyCotisationAdminPage> {
  const params = new URLSearchParams();
  if (opts.status && opts.status !== 'all') params.set('status', opts.status);
  if (opts.search?.trim()) params.set('search', opts.search.trim());
  if (opts.offset != null) params.set('offset', String(opts.offset));
  if (opts.limit != null) params.set('limit', String(opts.limit));
  const qs = params.toString();
  return request<LegacyCotisationAdminPage>(
    `/api/associations/admin/legacy-cotisations${qs ? `?${qs}` : ''}`
  );
}

/** One cotisation tier of an association, as offered by its membership products. */
export interface CotisationTier {
  /** Named tier key (e.g. "avec-alcool"), or null for the base, un-suffixed tier. */
  variantKey: string | null;
  /** Membership product display name, e.g. "Avec alcool". */
  name: string;
  /** Tag this tier grants for the current academic year. */
  tagName: string;
}

/**
 * Lists the association's cotisation tiers so the roster can offer them when adding a cotisant.
 * Requires MANAGE_MEMBERS (not MANAGE_PRODUCTS) - whoever manages the roster must be able to
 * pick a forfait without also being allowed to edit the boutique.
 */
export async function listCotisationTiers(associationId: string): Promise<CotisationTier[]> {
  return request<CotisationTier[]>(
    `/api/associations/${encodeURIComponent(associationId)}/cotisation-tiers`
  );
}

/** A cotisation tier as a form configurator sees it: a name to choose between, and nothing else. */
export interface MembershipTier {
  /** Names the tier on the wire; never shown to anyone. `null` is the base, un-suffixed tier. */
  variantKey: string | null;
  /** The tier's display name, e.g. "Avec alcool" - the ONLY part a screen may render. */
  name: string;
}

/** What the caller may do with an association's cotisations, from the forms admin's point of view. */
export interface CotisationOptions {
  /** The tiers the association sells, base tier first. Empty when it runs no cotisation. */
  tiers: MembershipTier[];
  /**
   * Whether the caller may hand one of them out (MANAGE_MEMBERS) - the same right the manual roster
   * add needs, because a form that grants a cotisation on payment does the same thing.
   */
  mayGrant: boolean;
  /**
   * CAPABILITY: this social-service derives a new tier's key from its label (`deriveVariantKey`).
   * Absent on an older server, which would strip the flag and create a BASE tier instead - so the
   * admin screen offers tier creation only when this is `true` (`mayCreateTier`).
   */
  tierKeyFromLabel?: boolean;
}

/**
 * Reads an association's cotisation tiers, and whether the caller may grant them.
 *
 * Deliberately not `listCotisationTiers`: that one requires MANAGE_MEMBERS, which a form manager
 * (MANAGE_FORMS) need not hold, and it carries the derived tag - which no screen has any use for.
 */
export async function fetchCotisationOptions(associationId: string): Promise<CotisationOptions> {
  return request<CotisationOptions>(
    `/api/associations/${encodeURIComponent(associationId)}/cotisation-options`
  );
}

/**
 * Manually grants one of the association's cotisation tiers to a user (D10: tag only, no
 * purchase/amount recorded). The tag name is derived server-side from `variantKey`; omit it for a
 * single-tier association. Granting a tier revokes the user's other tiers. Requires MANAGE_MEMBERS.
 */
export async function grantCotisant(
  associationId: string,
  userId: string,
  variantKey?: string | null
): Promise<UserTag> {
  return request<UserTag>(`/api/associations/${encodeURIComponent(associationId)}/cotisants`, {
    method: 'POST',
    body: JSON.stringify({ userId, variantKey: variantKey || undefined }),
  });
}

/**
 * Fetches an XLSX endpoint and triggers a browser download. The filename is taken from the
 * response's `Content-Disposition` header (RFC 5987 `filename*` preferred, ASCII `filename`
 * fallback), or `fallbackName` when the header is absent. Requires the caller to be authorized
 * for the endpoint.
 */
async function downloadXlsxFromApi(path: string, fallbackName: string): Promise<void> {
  const res = await apiFetch(`${socialUrl()}${path}`);
  if (!res.ok) throw await socialRefusal(res);
  const blob = await res.blob();
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  const asciiMatch = /filename="?([^";]+)"?/i.exec(disposition);
  const filename = utf8Match
    ? decodeURIComponent(utf8Match[1])
    : asciiMatch
      ? asciiMatch[1]
      : fallbackName;
  await downloadDecryptedFile(blob, filename);
}

/**
 * Downloads the association's cotisant roster as an .xlsx file and triggers a browser download.
 * Requires MANAGE_MEMBERS.
 */
export async function exportCotisants(associationId: string): Promise<void> {
  await downloadXlsxFromApi(
    `/api/associations/${encodeURIComponent(associationId)}/cotisants/export`,
    'cotisants.xlsx'
  );
}

/**
 * Downloads the association's completed purchases (boutique + paid forms) as an .xlsx file.
 * Requires MANAGE_PRODUCTS.
 */
export async function exportAssociationPurchases(associationId: string): Promise<void> {
  await downloadXlsxFromApi(
    `/api/associations/${encodeURIComponent(associationId)}/purchases/export`,
    'achats.xlsx'
  );
}

// ── Boutique products ───────────────────────────────────────────────────────

export interface AssociationProduct {
  id: string;
  associationId: string;
  name: string;
  description: string | null;
  /** Fixed price in cents; null when only custom amounts are allowed. */
  amountCents: number | null;
  currency: string;
  type: 'membership' | 'balance_topup' | 'other';
  grantedTagName: string | null;
  tagExpiresAt: string | null;
  /** Reserved to holders of the association's active cotisation tag. */
  membersOnly: boolean;
  /** Reduced price in cents for cotisants; null = same as amountCents. */
  amountCentsMember: number | null;
  /**
   * True when the requesting user holds ANY active tier tag of this product's association.
   * Set only by `listAllProducts` (`/products/all`, shop); undefined on admin/public listings.
   */
  viewerIsCotisant?: boolean;
  /**
   * The variantKey of the tier the viewer currently holds for this product's association, if
   * any (null for a single-tier association or when the viewer holds no tag). Set only by
   * `listAllProducts`, same as `viewerIsCotisant`.
   */
  viewerActiveTier?: string | null;
  /**
   * Where this cotisation tier stands against the tier the viewer holds ACTIVE for the same
   * association: `none` (not a tier, or nothing held - buyable), `higher` (a rise - buyable),
   * `held` (that very tier - refused, `PRODUCT_ALREADY_PURCHASED`), `lower` (same or lower product
   * price - refused, `TIER_NOT_A_RISE`), `unranked` (a tier is held and one of the two has no fixed
   * price - refused, `TIER_NOT_RANKABLE`). Set by the shop and per-association listings.
   */
  viewerTierRelation?: 'none' | 'higher' | 'held' | 'lower' | 'unranked';
  /**
   * Cents a checkout would charge THIS viewer now - the admin's preferential price
   * (`amountCentsMember`) when the viewer qualifies, else the full price, or the grid's cell. Null
   * when the product is not buyable at a price the server can name (a refused tier, a grid that does
   * not sell this combination, a free amount). Display it; never recompute money client-side.
   * Purchase caps and tag gates are NOT folded in. Set by the shop and per-association listings.
   */
  viewerDueCents?: number | null;
  /**
   * A membership product whose association's cotisations are disabled: the checkout refuses it
   * (`COTISATION_DISABLED`). Set by the shop and per-association listings.
   */
  cotisationDisabled?: boolean;
  /**
   * The `variantKey` of the tier `memberPriceTag` names, as the server reads the tag - what a
   * preferential price is worded "for holders of". Absent when there is no tag, when it names no
   * tier, or when the server did not read the viewer's tiers. Never re-derived from the tag here.
   */
  memberPriceTierKey?: string | null;
  /**
   * The pricing grid: the criteria this product discriminates on, and one price per combination.
   * Null means one price for everybody - `amountCents`, plus the `memberPriceTag` pair.
   *
   * While it is set it is the ONLY pricing: `amountCents`, `amountCentsMember` and
   * `memberPriceTag` decide nothing, server-side included, and the editor hides them.
   */
  priceMatrix: PriceMatrix | null;
  /**
   * What THIS viewer pays, resolved server-side. Present on the shop and public listings; absent
   * on the admin listing, which shows the catalogue rather than one person's prices.
   */
  viewerPrice?: ViewerPrice;
  /**
   * True when the product is off sale ONLY because the association could not take payments when
   * it was created - it goes on sale by itself once it can. Distinct from a deliberate
   * withdrawal, which this never claims. Admin listing only.
   */
  activationWithheld?: boolean;
  /** Arbitrary tag names gating purchase eligibility (buyer must hold ANY). Overrides `membersOnly`. */
  requiredTags: string[] | null;
  /** Named cotisation tier (e.g. "avec-alcool"), suffixed onto the derived cotisation tag. Null = base/single tier. */
  variantKey: string | null;
  /** Ordinal rank of this tier for future "tier >= N" checks (WP-COT-8, unused today). */
  variantLevel: number | null;
  /** Sibling tier's granted tag that qualifies the buyer for `amountCentsMember` (tier upgrade pricing). */
  memberPriceTag: string | null;
  allowCustomAmount: boolean;
  customAmountMinCents: number | null;
  customAmountMaxCents: number | null;
  /** Cercle webhook endpoint (`balance_topup`); not a secret, so it is returned as configured. */
  webhookUrl: string | null;
  /**
   * Whether an HMAC signing secret is set. The secret ITSELF is never returned - the server
   * replaces it with this flag, so the admin page can say "configured" without holding the key.
   */
  webhookConfigured: boolean;
  isActive: boolean;
  /** Decorative icon shown on the product's card (e.g. a partner brand's logo); null = type-based fallback. */
  iconUrl: string | null;
  /** Short decorative label shown as a pill on the card (e.g. "Nouveau", "-20%"); null = no badge. */
  badgeText: string | null;
  sortOrder: number;
  allowRepeatPurchase: boolean;
  maxPurchasesPerUser: number | null;
  maxPurchasesTotal: number | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * What one viewer pays for one product, decided by the server.
 *
 * `kind` is the discriminator and not a nicety: "there is no grid" and "the grid closed this
 * combination" would otherwise both arrive as a null price, and the second one has to stop the
 * sale while the first falls back to `amountCents`.
 */
export interface ViewerPrice {
  /** `fixed`: `amountCents` and the member-price pair apply. `grid`: the matrix decided. */
  kind: 'fixed' | 'grid';
  /** Cents for this viewer under the grid; null = not sold to them. Always null when `fixed`. */
  amountCents: number | null;
  /** True when the grid rests on promo/formation, so a logged-out viewer sees the "others" cell. */
  dependsOnProfile: boolean;
}

/** A completed purchase with buyer display name. */
export interface AssociationPurchase {
  id: string;
  /** Null for a guest's payment on a public form: a guest has no account. */
  userId: string | null;
  source: 'form' | 'product';
  productId: string | null;
  formId: string | null;
  /** The form answer this payment paid for; null for a boutique purchase (and older servers). */
  submissionId?: string | null;
  productName: string;
  amountCents: number;
  /** `stripe` is the historic value of rows written before the processor left: it means online. */
  paymentMethod: 'online' | 'stripe' | 'cash';
  paidAt: string;
  firstName: string | null;
  lastName: string | null;
  /**
   * Money received for something NOT delivered: a boutique tier the settlement did not grant (no
   * longer a rise over the tier held), a product deleted or a buyer erased before the payment
   * landed, or a paid form that grants a tier and did not grant it. A refund or a manual grant is
   * owed.
   */
  notGranted?: boolean;
  /**
   * How a `notGranted` payment was closed by a manager (`closePaidNotGranted`): `refunded` or
   * `granted`, null while nobody has recorded it. The `notGranted` mark stays either way.
   */
  closedOutcome?: PurchaseClosingOutcome | null;
  /** When that outcome was recorded, by the server's clock; null while open. */
  closedAt?: string | null;
  /**
   * For an OPEN payment not granted, why the server would refuse to close it as granted (only a
   * refund is left); null when it may be granted.
   */
  grantRefusal?: ClosingGrantRefusal | null;
  /** For an OPEN payment not granted, the tier its buyer holds now; null when none. */
  buyerTier?: string | null;
  /**
   * For an OPEN payment not granted, true when the tier it bought is already held as ITS delivery:
   * closing it as granted only records that, and grants or replaces nothing.
   */
  delivered?: boolean;
}

/** Why a payment paid for and not granted cannot be closed as granted (social-service's verdict). */
export type ClosingGrantRefusal =
  | 'buyer-erased'
  | 'tier-gone'
  | 'year-over'
  | 'target-held'
  | 'not-a-rise'
  | 'not-comparable'
  | 'held-tier-deleted';

/** The two outcomes that close a payment paid for and not granted. */
export type PurchaseClosingOutcome = 'refunded' | 'granted';

/** @deprecated Use AssociationPurchase - kept for per-product endpoint compatibility. */
export type ProductPurchase = AssociationPurchase;

export interface CreateProductPayload {
  name: string;
  description?: string;
  amountCents?: number;
  currency?: string;
  type: 'membership' | 'balance_topup' | 'other';
  grantedTagName?: string;
  tagExpiresAt?: string;
  /** Reserved to holders of the association's active cotisation tag. */
  membersOnly?: boolean;
  /** Reduced price in cents for cotisants (defaults to `amountCents` when omitted). */
  amountCentsMember?: number;
  /** Named cotisation tier (e.g. "avec-alcool"); only meaningful for `type: 'membership'`. */
  variantKey?: string;
  /**
   * Membership only: let the server derive a new named tier's `variantKey` from `name`. The admin
   * screen sends this and never a key - the key is a technical id no person types (cotisations-tiers.md).
   */
  deriveVariantKey?: boolean;
  /** Ordinal rank of this tier for future "tier >= N" checks (WP-COT-8, unused today). */
  variantLevel?: number;
  /** Sibling tier's granted tag that qualifies the buyer for `amountCentsMember` (tier upgrade pricing). */
  memberPriceTag?: string;
  /** Arbitrary tag names gating purchase eligibility (buyer must hold ANY). Overrides `membersOnly`. */
  requiredTags?: string[];
  /** The pricing grid. Setting one makes it the only pricing on this product. */
  priceMatrix?: PriceMatrix;
  allowCustomAmount?: boolean;
  customAmountMinCents?: number;
  customAmountMaxCents?: number;
  webhookUrl?: string;
  webhookSecret?: string;
  isActive?: boolean;
  sortOrder?: number;
  allowRepeatPurchase?: boolean;
  maxPurchasesPerUser?: number | null;
  maxPurchasesTotal?: number | null;
}

export type UpdateProductPayload = Omit<
  Partial<CreateProductPayload>,
  | 'amountCents'
  | 'amountCentsMember'
  | 'customAmountMinCents'
  | 'customAmountMaxCents'
  | 'memberPriceTag'
  | 'requiredTags'
  | 'variantKey'
  | 'priceMatrix'
> & {
  /** Pass null to drop the grid and go back to one price for everybody. */
  priceMatrix?: PriceMatrix | null;
  maxPurchasesPerUser?: number | null;
  maxPurchasesTotal?: number | null;
  /** Pass null to clear the fixed price (custom-amount-only products). */
  amountCents?: number | null;
  /** Pass null to charge cotisants the same as everyone. */
  amountCentsMember?: number | null;
  /** Pass null to clear the custom-amount minimum. */
  customAmountMinCents?: number | null;
  /** Pass null to clear the custom-amount maximum. */
  customAmountMaxCents?: number | null;
  /** Pass null to remove the upgrade-pricing link to a sibling tier. */
  memberPriceTag?: string | null;
  /** Pass null to clear the eligibility-gating tag list. */
  requiredTags?: string[] | null;
  /**
   * Renames the tier. The server re-derives the granted tag and migrates the cotisants already
   * holding the old one, so a base tier can be converted into a named forfait. Null = base tier.
   */
  variantKey?: string | null;
  /** Pass null to remove the badge shown on the card. */
  badgeText?: string | null;
};

/** Returns all active products across all associations (login required). */
export async function listAllProducts(): Promise<AssociationProduct[]> {
  return request<AssociationProduct[]>('/api/associations/products/all');
}

/** Returns all products including inactive (requires MANAGE_PRODUCTS). */
export async function listAssociationProductsForManage(
  associationId: string
): Promise<AssociationProduct[]> {
  return request<AssociationProduct[]>(
    `/api/associations/${encodeURIComponent(associationId)}/products/manage`
  );
}

export interface GrantProductPurchasePayload {
  userId: string;
  /**
   * Amount in cents; required when the product has no price for this beneficiary (a free amount,
   * a grid that closes their combination). Otherwise it overrides the quoted default.
   */
  amountCents?: number;
}

/**
 * What a cash sale records when the cashier types no amount: `priced` (the beneficiary's grid cell
 * or fixed price, `preferential` when it is the member price), `typed` (a free amount: one must be
 * typed), `not-sold` (the grid closes this beneficiary's combination: one must be typed).
 */
export type CashSaleQuote =
  | { kind: 'priced'; amountCents: number; preferential: boolean }
  | { kind: 'typed' }
  | { kind: 'not-sold' };

/**
 * The amount a cash sale of `productId` to `userId` records when no amount is typed - the same
 * server computation the sale itself runs. Requires MANAGE_PRODUCTS.
 */
export async function quoteCashSale(
  associationId: string,
  productId: string,
  userId: string
): Promise<CashSaleQuote> {
  return request<CashSaleQuote>(
    `/api/associations/${encodeURIComponent(associationId)}/products/${encodeURIComponent(productId)}/grant-quote?userId=${encodeURIComponent(userId)}`
  );
}

/**
 * Manually records a product purchase for a user (cash, retroactive grant).
 * Requires MANAGE_PRODUCTS.
 */
export async function grantProductPurchase(
  associationId: string,
  productId: string,
  payload: GrantProductPurchasePayload
): Promise<AssociationPurchase> {
  const row = await request<AssociationPurchase>(
    `/api/associations/${encodeURIComponent(associationId)}/products/${encodeURIComponent(productId)}/grant`,
    { method: 'POST', body: JSON.stringify(payload) }
  );
  return row;
}

/**
 * Records how a payment paid for and NOT granted was settled - `refunded`, or `granted` (the server
 * then grants the tier by hand) - and answers the updated purchases row. Once per payment: a second
 * call is refused `PURCHASE_ALREADY_CLOSED`. A `granted` closing carries what the list showed
 * (`expectDelivered`, the row's `delivered`), and the server refuses `PURCHASE_CLOSING_CHANGED` when
 * that is no longer so - "nothing is granted" never grants. Requires MANAGE_PRODUCTS.
 */
export async function closePaidNotGranted(
  associationId: string,
  purchaseId: string,
  outcome: PurchaseClosingOutcome,
  expectDelivered: boolean
): Promise<AssociationPurchase> {
  const body = outcome === 'granted' ? { outcome, expectDelivered } : { outcome };
  return request<AssociationPurchase>(
    `/api/associations/${encodeURIComponent(associationId)}/purchases/${encodeURIComponent(purchaseId)}/close`,
    { method: 'POST', body: JSON.stringify(body) }
  );
}

/** Lists all paid purchases for an association (requires MANAGE_PRODUCTS). */
export async function listAssociationPurchases(
  associationId: string
): Promise<AssociationPurchase[]> {
  return request<AssociationPurchase[]>(
    `/api/associations/${encodeURIComponent(associationId)}/purchases`
  );
}

/** Lists buyers for a boutique product (requires MANAGE_PRODUCTS). */
export async function listProductPurchases(
  associationId: string,
  productId: string
): Promise<AssociationPurchase[]> {
  return request<AssociationPurchase[]>(
    `/api/associations/${encodeURIComponent(associationId)}/products/${encodeURIComponent(productId)}/purchases`
  );
}

// ── Lydia refunds (MANAGE_PAYOUT_ACCOUNT, enrolment chantier lot 4) ──────────

/**
 * What a TOTAL refund of a payment withdraws, so the confirmation names it (`refund-codes.ts`
 * server side): a boutique membership's tier, a form answer's seat (and the tier it granted), a shop
 * purchase, a Cercle top-up (the money only, never the balance), or nothing when the product is gone.
 */
export type RefundWithdrawal =
  | 'membership'
  | 'form'
  | 'form-membership'
  | 'shop'
  | 'topup'
  | 'unidentified';

/** Why a payment cannot be refunded from Canari (`NotRefundableReason` server side). */
export type RefundRefusalReason =
  | 'not-online'
  | 'not-received'
  | 'untraceable'
  | 'other-business'
  | 'answer-erased';

/**
 * Where a refund stands: `refunded`; `refused` (nothing refunded); `in-progress` (Lydia is being
 * asked right now); `unconfirmed` (Lydia never answered - a manager checks it); `unrecorded` (Lydia
 * confirmed, Canari failed to save it - a manager saves it).
 */
export type RefundState = 'refunded' | 'refused' | 'in-progress' | 'unconfirmed' | 'unrecorded';

/** A refund as the purchases screen reads it. */
export interface AssociationRefund {
  id: string;
  purchaseRecordId: string;
  kind: 'total' | 'partial';
  amountCents: number;
  reason: string;
  /** Where it stands (`RefundState`). */
  state: RefundState;
  /** The typed code of a refusal, worded by `refundRefusalMessage`; null otherwise. */
  refusal: string | null;
  /**
   * Lydia's answer when it came AFTER the refund was settled and contradicts it (`refunded` on one
   * settled as not refunded, `refused` on one settled as refunded); null otherwise.
   */
  lateAnswer: 'refunded' | 'refused' | null;
  sideEffect: string | null;
  requestedAt: string;
  answeredAt: string | null;
  resolvedAt: string | null;
}

/** Per payment of the purchases list: whether a refund is offered, and where it stands. */
export interface RefundStanding {
  purchaseRecordId: string;
  refundable: boolean;
  reason: RefundRefusalReason | null;
  withdrawal: RefundWithdrawal | null;
  paidCents: number;
  refundedCents: number;
  /** The refund not settled yet, which blocks any new one, and where it stands; null when none. */
  openRefund: { id: string; state: 'in-progress' | 'unconfirmed' | 'unrecorded' } | null;
}

/** What a refund asks: the dialog draws `idempotencyKey` once, so a resent click refunds nothing twice. */
export interface RefundRequest {
  kind: 'total' | 'partial';
  amountCents?: number;
  reason: string;
  idempotencyKey: string;
}

/** The refund standing of every listed payment, and the refunds made (MANAGE_PAYOUT_ACCOUNT). */
export async function listAssociationRefunds(
  associationId: string
): Promise<{ standings: RefundStanding[]; refunds: AssociationRefund[] }> {
  return request(`/api/associations/${encodeURIComponent(associationId)}/refunds`);
}

/**
 * The refund standings and refunds of a DELEGATED child's payments that `associationId` (the
 * receiver) took, so its delegation section can refund them. A 403 means the member lacks
 * MANAGE_PAYOUT_ACCOUNT on the receiver: the refund controls stay hidden.
 */
export async function listChildRefunds(
  associationId: string,
  childId: string
): Promise<{ standings: RefundStanding[]; refunds: AssociationRefund[] }> {
  return request(
    `/api/associations/${encodeURIComponent(associationId)}/payment-delegation/children/${encodeURIComponent(childId)}/refunds`
  );
}

/**
 * Refunds a payment through Lydia. Answers the refund - read its `state`: a resent request answers
 * the first one whatever came of it, and a refund Lydia confirmed but Canari failed to save is
 * `unrecorded`. Throws a {@link SocialApiError} otherwise - a 504 `LYDIA_REFUND_UNCONFIRMED` when
 * Lydia did not answer.
 */
export async function refundAssociationPurchase(
  associationId: string,
  purchaseId: string,
  body: RefundRequest
): Promise<AssociationRefund> {
  return request<AssociationRefund>(
    `/api/associations/${encodeURIComponent(associationId)}/purchases/${encodeURIComponent(purchaseId)}/refunds`,
    { method: 'POST', body: JSON.stringify(body) }
  );
}

/**
 * Settles a refund Lydia never confirmed, from what the manager read in Lydia's own history:
 * `refunded` true when the refund shows there.
 */
export async function resolveAssociationRefund(
  associationId: string,
  refundId: string,
  refunded: boolean
): Promise<AssociationRefund> {
  return request<AssociationRefund>(
    `/api/associations/${encodeURIComponent(associationId)}/refunds/${encodeURIComponent(refundId)}/resolve`,
    { method: 'POST', body: JSON.stringify({ refunded }) }
  );
}

/** One line of the statement: a payment received, or a confirmed refund (a negative amount). */
export interface StatementLine {
  /** `YYYY-MM-DD`. */
  date: string;
  operation: 'payment' | 'refund-total' | 'refund-partial';
  item: string;
  method: 'cash' | 'online';
  amountCents: number;
  reason: string | null;
}

/** The association's statement, as data: the client writes the file in its own words. */
export interface AssociationStatement {
  lines: StatementLine[];
  receivedCents: number;
  refundedCents: number;
}

/** The association's payments and confirmed refunds, with the totals (MANAGE_PAYOUT_ACCOUNT). */
export async function getAssociationStatement(
  associationId: string
): Promise<AssociationStatement> {
  return request<AssociationStatement>(
    `/api/associations/${encodeURIComponent(associationId)}/statement`
  );
}

// ── Payment delegation (MANAGE_PRODUCTS) ─────────────────────────────────────

/**
 * A club association's payment-delegation state: whether it routes its online payments to a
 * parent association's payout account and, if so, the lifecycle status and whether the
 * chosen parent can currently receive payments.
 */
export interface PaymentDelegationState {
  /** `pending` awaiting parent approval, `approved` when routing is live, `null` when not delegating. */
  status: 'pending' | 'approved' | null;
  parentAssociationId: string | null;
  /** Display name of the chosen parent, resolved server-side. */
  parentName: string | null;
  /** True when the parent has completed its own payout account onboarding (can receive payments). */
  parentReady: boolean;
}

/** A child association appearing in a parent's delegation queue (pending or approved). */
export interface DelegatedChild {
  associationId: string;
  name: string;
  slug: string;
  status: 'pending' | 'approved';
}

/** Returns this association's payment-delegation state (requires MANAGE_PRODUCTS). */
export async function getPaymentDelegation(associationId: string): Promise<PaymentDelegationState> {
  return request<PaymentDelegationState>(
    `/api/associations/${encodeURIComponent(associationId)}/payment-delegation`
  );
}

/**
 * Requests payment delegation from this association to `parentAssociationId`. The parent must
 * approve before routing goes live. Requires MANAGE_PRODUCTS.
 */
export async function requestPaymentDelegation(
  associationId: string,
  parentAssociationId: string
): Promise<PaymentDelegationState> {
  return request<PaymentDelegationState>(
    `/api/associations/${encodeURIComponent(associationId)}/payment-delegation`,
    { method: 'POST', body: JSON.stringify({ parentAssociationId }) }
  );
}

/** Cancels this association's own delegation link (pending or approved). Requires MANAGE_PRODUCTS. */
export async function cancelPaymentDelegation(
  associationId: string
): Promise<PaymentDelegationState> {
  return request<PaymentDelegationState>(
    `/api/associations/${encodeURIComponent(associationId)}/payment-delegation`,
    { method: 'DELETE' }
  );
}

/** Lists associations delegating (pending or approved) to this parent. Requires MANAGE_PRODUCTS. */
export async function listDelegatedChildren(associationId: string): Promise<DelegatedChild[]> {
  return request<DelegatedChild[]>(
    `/api/associations/${encodeURIComponent(associationId)}/payment-delegation/children`
  );
}

/** Approves a child's pending delegation request (`associationId` is the parent). Requires MANAGE_PRODUCTS. */
export async function approveDelegatedChild(
  associationId: string,
  childId: string
): Promise<{ associationId: string; status: 'approved' }> {
  return request<{ associationId: string; status: 'approved' }>(
    `/api/associations/${encodeURIComponent(associationId)}/payment-delegation/children/${encodeURIComponent(childId)}/approve`,
    { method: 'POST' }
  );
}

/**
 * Rejects a child's pending request or revokes an approved delegation (`associationId` is the
 * parent). Requires MANAGE_PRODUCTS.
 */
export async function rejectDelegatedChild(
  associationId: string,
  childId: string
): Promise<{ associationId: string; status: null }> {
  return request<{ associationId: string; status: null }>(
    `/api/associations/${encodeURIComponent(associationId)}/payment-delegation/children/${encodeURIComponent(childId)}/reject`,
    { method: 'POST' }
  );
}

/**
 * Lists a delegated child's completed purchases for the parent's accounting view (`associationId`
 * is the parent). Requires MANAGE_PRODUCTS and an approved delegation link.
 */
export async function listChildPurchases(
  associationId: string,
  childId: string
): Promise<AssociationPurchase[]> {
  return request<AssociationPurchase[]>(
    `/api/associations/${encodeURIComponent(associationId)}/payment-delegation/children/${encodeURIComponent(childId)}/purchases`
  );
}

/** Downloads a delegated child's purchases as .xlsx (`associationId` is the parent). Requires MANAGE_PRODUCTS. */
export async function exportChildPurchases(associationId: string, childId: string): Promise<void> {
  await downloadXlsxFromApi(
    `/api/associations/${encodeURIComponent(associationId)}/payment-delegation/children/${encodeURIComponent(childId)}/purchases/export`,
    'achats.xlsx'
  );
}

/** Creates a new product in the association's boutique (requires MANAGE_PRODUCTS). */
export async function createProduct(
  associationId: string,
  payload: CreateProductPayload
): Promise<AssociationProduct> {
  return request<AssociationProduct>(
    `/api/associations/${encodeURIComponent(associationId)}/products`,
    { method: 'POST', body: JSON.stringify(payload) }
  );
}

/** Updates a product (requires MANAGE_PRODUCTS). */
export async function updateProduct(
  associationId: string,
  productId: string,
  payload: UpdateProductPayload
): Promise<AssociationProduct> {
  return request<AssociationProduct>(
    `/api/associations/${encodeURIComponent(associationId)}/products/${encodeURIComponent(productId)}`,
    { method: 'PATCH', body: JSON.stringify(payload) }
  );
}

/** Deletes a product (requires MANAGE_PRODUCTS). */
export async function deleteProduct(associationId: string, productId: string): Promise<void> {
  await request<unknown>(
    `/api/associations/${encodeURIComponent(associationId)}/products/${encodeURIComponent(productId)}`,
    { method: 'DELETE' }
  );
}

/** Uploads a decorative icon for a product (e.g. a partner brand's logo). Requires MANAGE_PRODUCTS. */
export async function uploadProductIcon(
  associationId: string,
  productId: string,
  file: File
): Promise<AssociationProduct> {
  const base = socialUrl();
  const token = await getToken().catch(() => '');
  const fd = new FormData();
  fd.append('file', file);
  assertWithinRequestBudget(fd);
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(
    `${base}/api/associations/${encodeURIComponent(associationId)}/products/${encodeURIComponent(productId)}/icon`,
    { method: 'POST', headers, body: fd }
  );
  if (!res.ok) throw await socialRefusal(res);
  return (await res.json()) as AssociationProduct;
}

/** Removes a product's decorative icon (requires MANAGE_PRODUCTS). */
export async function deleteProductIcon(
  associationId: string,
  productId: string
): Promise<AssociationProduct> {
  return request<AssociationProduct>(
    `/api/associations/${encodeURIComponent(associationId)}/products/${encodeURIComponent(productId)}/icon`,
    { method: 'DELETE' }
  );
}

/**
 * Creates a checkout session for a product purchase.
 * Returns the payment-provider-hosted checkout URL to redirect the user to.
 */
export async function createProductCheckout(
  associationId: string,
  productId: string,
  customAmountCents?: number,
  callbacks?: { successUrl?: string; cancelUrl?: string },
  payerEmail?: string
): Promise<{ checkoutUrl: string; amountCents: number; currency: string; checkoutId: string }> {
  return request<{
    checkoutUrl: string;
    amountCents: number;
    currency: string;
    checkoutId: string;
  }>(
    `/api/associations/${encodeURIComponent(associationId)}/products/${encodeURIComponent(productId)}/checkout`,
    {
      method: 'POST',
      body: JSON.stringify({
        ...(customAmountCents !== undefined ? { customAmountCents } : {}),
        ...(callbacks?.successUrl ? { successUrl: callbacks.successUrl } : {}),
        ...(callbacks?.cancelUrl ? { cancelUrl: callbacks.cancelUrl } : {}),
        ...(payerEmail ? { payerEmail } : {}),
      }),
    }
  );
}

/** Where one boutique checkout attempt stands (social-service `product_checkouts.status`). */
export type ProductCheckoutStatus = 'open' | 'paid' | 'declined' | 'expired' | 'cancelled';

/**
 * The payer's return for ONE checkout attempt: the server asks Lydia about the attempt's own
 * request, records it if paid, and answers its status. Only the buyer's own attempt is found.
 */
export async function confirmProductCheckout(
  associationId: string,
  productId: string,
  checkoutId: string
): Promise<{ checkoutId: string; productId: string; status: ProductCheckoutStatus }> {
  return request<{ checkoutId: string; productId: string; status: ProductCheckoutStatus }>(
    `/api/associations/${encodeURIComponent(associationId)}/products/${encodeURIComponent(productId)}/checkouts/${encodeURIComponent(checkoutId)}/confirm`,
    { method: 'POST' }
  );
}

/**
 * A failed Cercle top-up delivery, as the admin dashboard needs it: the row plus who and what it
 * is about. The uuids alone said nothing about whose money is stuck.
 */
export interface WebhookDelivery {
  id: string;
  productId: string;
  productName: string | null;
  userId: string;
  /** Null when the account no longer exists - a different problem from a Cercle-side failure. */
  firstName: string | null;
  lastName: string | null;
  amountCents: number;
  paymentIntentId: string;
  status: 'pending' | 'delivered' | 'parked' | 'failed';
  /** Total sends, across the initial dispatch and every retry since. */
  attemptCount: number;
  autoRetryCount: number;
  lastAttemptAt: string | null;
  /** When the automatic retry will fire; null once the ladder is exhausted and a human is needed. */
  nextAttemptAt: string | null;
  lastError: string | null;
  createdAt: string;
}

/** Lists failed Cercle webhook deliveries (requires MANAGE_PRODUCTS). */
export async function listWebhookFailures(associationId: string): Promise<WebhookDelivery[]> {
  return request<WebhookDelivery[]>(
    `/api/associations/${encodeURIComponent(associationId)}/webhook-failures`
  );
}

/**
 * Lists the PARKED Cercle deliveries (requires MANAGE_PRODUCTS): top-ups Le Cercle accepted for a
 * member who has not signed in there yet, and credits at their first sign-in. The server re-sends each
 * on a slow cadence and settles it delivered once Le Cercle answers 200; until then it is listed here.
 */
export async function listParkedDeliveries(associationId: string): Promise<WebhookDelivery[]> {
  return request<WebhookDelivery[]>(
    `/api/associations/${encodeURIComponent(associationId)}/webhook-parked`
  );
}

/** Days after which a parked top-up reads as a long wait - the social-service daily report's `LONG_PARKED_DAYS`. */
export const LONG_PARKED_DAYS = 7;

/**
 * Whole days a parked delivery has waited at `now`, since the payment (`createdAt`) - the same age
 * the daily report reads. Not the last attempt, which every re-send moves. Never negative.
 */
export function parkedAgeDays(delivery: WebhookDelivery, now: number): number {
  const since = Date.parse(delivery.createdAt);
  return Math.max(0, Math.floor((now - since) / (24 * 60 * 60 * 1000)));
}

/**
 * Retries a failed Cercle webhook delivery ONCE (requires MANAGE_PRODUCTS), and answers with the
 * row as it now stands - so the caller can say whether it went through rather than just reload.
 */
export async function retryWebhookDelivery(
  associationId: string,
  deliveryId: string
): Promise<WebhookDelivery> {
  return request<WebhookDelivery>(
    `/api/associations/${encodeURIComponent(associationId)}/webhook-failures/${encodeURIComponent(deliveryId)}/retry`,
    { method: 'POST' }
  );
}

/**
 * Drops a failed Cercle webhook delivery from the list (requires MANAGE_PRODUCTS). For a top-up
 * already settled by hand on the Cercle side, where retrying would credit it a second time.
 */
export async function deleteWebhookDelivery(
  associationId: string,
  deliveryId: string
): Promise<void> {
  await request<unknown>(
    `/api/associations/${encodeURIComponent(associationId)}/webhook-failures/${encodeURIComponent(deliveryId)}`,
    { method: 'DELETE' }
  );
}

// ── Forms (MANAGE_FORMS) ────────────────────────────────────────────────────

/** Lean form summary returned by GET /associations/:id/forms. */
/**
 * Returns all forms linked to an association (requires MANAGE_FORMS flag, or a global or
 * super admin): the WHOLE form, with its association name and unpublished-changes flag, as the
 * managers' `GET /forms` list carries it - one read, no per-form follow-up.
 */
export async function listAssociationForms(associationId: string): Promise<Form[]> {
  return request<Form[]>(`/api/associations/${encodeURIComponent(associationId)}/forms`);
}

/**
 * True when the association's OWN Lydia account is ready - what may RECEIVE a delegation. `null`
 * is a provider not yet known, and `disabled` is payments switched off platform-wide: neither is
 * ever ready. Whether an entity can TAKE a payment is `canTakePayments`, which honours delegation.
 */
export function isPaymentAccountReady(
  asso: Pick<Association, 'lydiaOnboardingComplete'>,
  provider: PaymentProviderId | null
): boolean {
  return provider === 'lydia' && asso.lydiaOnboardingComplete === true;
}

/**
 * A row returned by a write (`PATCH :id`) does not carry the derived `paymentsReady`; an edit of the
 * profile does not change it, so the previous resolution is kept rather than dropped to "not ready".
 */
export function keepPaymentsReady(updated: Association, previous: Association | null): Association {
  return { ...updated, paymentsReady: updated.paymentsReady ?? previous?.paymentsReady };
}

/**
 * True when an entity can take a payment NOW - its own Lydia Business, or the one of the
 * association it delegates to (APPROVED): the server's resolved `paymentsReady`, under the active
 * provider (G4, owner 2026-11-02). A delegating association or list used to be told "payments not
 * configured" here while the server accepted, because this read the row's OWN onboarding flag.
 */
export function canTakePayments(
  asso: Pick<Association, 'paymentsReady'>,
  provider: PaymentProviderId | null
): boolean {
  return provider === 'lydia' && asso.paymentsReady === true;
}

/** True when an association may be selected as recipient for paid forms (`canTakePayments`). */
export function canAssociationReceiveFormPayments(
  asso: Association,
  provider: PaymentProviderId | null
): boolean {
  return canTakePayments(asso, provider);
}

/** An association's Lydia Business as its MANAGE_PAYOUT_ACCOUNT holders see it. */
export interface AssociationPayoutAccount {
  /** The Lydia Business `vendor_token`; null while no Business is linked. */
  lydiaAccountId: string | null;
  /** Handed out once by `business/create` and never re-issuable - persisted so it survives a reload. */
  lydiaDashboardUrl: string | null;
  lydiaOnboardingComplete: boolean;
  /** True when Lydia refuses this association's Business key; only a platform admin can fix it. */
  lydiaKeyRefused?: boolean;
  /** The Responsable (a Lydia cashier, `confirmed` or not); `phoneEnd` is the ONLY phone data returned. */
  responsable?: LydiaResponsable | null;
  /** The last readiness change and its cause; null when none was ever recorded. */
  readiness?: { cause: LydiaReadinessCause; at: string; detail?: string | null } | null;
  /** ISO instant a `business/create` was started and its outcome is not known or cleared yet. */
  enrolmentInFlightSince?: string | null;
  /** ISO instant a Responsable step was claimed and its outcome is not known or cleared yet. */
  responsableInFlightSince?: string | null;
  /**
   * The live cashiers of the CURRENT Business (enrolment lot 3), the Responsable first. Absent on a
   * server older than lot 3: read as none.
   */
  cashiers?: LydiaCashier[];
  /**
   * The members holding MANAGE_PAYOUT_ACCOUNT, the only heirs a Responsable hand-over accepts (owner,
   * 2026-11-20). Sent while the hand-over is switched on; absent otherwise.
   */
  payoutManagerIds?: string[];
  /**
   * A GLOBAL ADMIN's read only, on an association whose historical Lydia account collects until the
   * enrolled Business is validated (the bridge, owner 2026-11-13). The managers never receive it:
   * the historical account is invisible to them. Absent on a server older than the bridge.
   */
  bridge?: LydiaAccountBridge;
}

/** Which Business of a bridge collects, and what it did - the global admin's panel. */
export interface LydiaAccountBridge {
  /** `historical`: the historical account collects; `switched`: the enrolled Business does. */
  state: 'historical' | 'switched';
  historicalReady: boolean;
  /** Whether the enrolment linked its Business yet. */
  enrolledLinked: boolean;
  switchedAt: string | null;
  switchCount: number;
  switchBackCount: number;
  reissueCount: number;
}

/** A cashier role Canari gives at Lydia; `responsable` holds every right and is set by the enrolment. */
export type LydiaCashierRole = 'responsable' | 'tresorier' | 'vendeur';

/** The two roles a payout manager may add or switch between (lot 3). */
export type LydiaAddableCashierRole = Exclude<LydiaCashierRole, 'responsable'>;

/**
 * Where a cashier stands at Lydia: `confirmed` (Lydia showed exactly the role's rights),
 * `unconfirmed` (Lydia answered the add but did not show them), `revoke-unconfirmed` (a removal
 * was asked and Lydia did not show it done: the person may still hold rights).
 */
export type LydiaCashierState = 'confirmed' | 'unconfirmed' | 'revoke-unconfirmed';

/** One live Lydia cashier of an association, as its payout managers see it: 2 phone digits only. */
export interface LydiaCashier {
  id: string;
  /** NULL for a detached row: its person's account was erased. */
  userId: string | null;
  name: string;
  role: LydiaCashierRole;
  phoneEnd: string;
  state: LydiaCashierState;
  /** An older number of this person (a Responsable number change) whose removal is not confirmed. */
  previousPhoneEnd: string | null;
  /** ISO instant the cashier was added. */
  addedAt: string;
  addedByName: string;
  /**
   * The person is no longer a member of the association: their numbers are being removed at Lydia
   * (a Responsable keeps their current one, and a new Responsable is needed). Absent from a server
   * older than 1.7.1, read as false.
   */
  departed?: boolean;
  /**
   * The person's account was erased before Lydia confirmed the removal of their number: no name, no
   * account, no phone digits; kept until Lydia confirms, 30 days at most. Absent from an older server.
   */
  detached?: boolean;
}

/** The cause of the last readiness change of a Lydia Business. */
export type LydiaReadinessCause =
  | 'webhook-validated'
  | 'admin'
  | 'request-refused'
  | 'request-blocked'
  | 'request-key-invalid';

/** The person recorded as the Lydia cashier of an association: the last 2 phone digits only. */
export interface LydiaResponsable {
  userId: string;
  name: string;
  phoneEnd: string;
  /**
   * False when Lydia answered the add but did not confirm every right: Lydia holds the cashier, the
   * same-number resend confirms it. Absent reads as confirmed.
   */
  confirmed?: boolean;
}

/**
 * Reads a BDE's colour for its neutral ("Campus") events (EDIT_PROFILE, 403 otherwise; `null` is the
 * derived default). Its own read because the member reads never carry it: a masked neutral event
 * carries the colour, so a colour every member could list would name the BDE (review of #3539).
 */
export async function getNeutralEventColour(associationId: string): Promise<string | null> {
  const body = await request<{ neutralEventColor: string | null }>(
    `/api/associations/${encodeURIComponent(associationId)}/neutral-event-colour`
  );
  return body.neutralEventColor ?? null;
}

/**
 * Reads the association's payout account (MANAGE_PAYOUT_ACCOUNT, 403 otherwise). The member reads
 * never carry it: the `vendor_token` is all Lydia's `request/cancel` needs besides a request id.
 */
export async function getAssociationPayoutAccount(
  associationId: string
): Promise<AssociationPayoutAccount> {
  return request<AssociationPayoutAccount>(
    `/api/associations/${encodeURIComponent(associationId)}/payout-account`
  );
}

/**
 * Unlinks the association's Lydia Business from Canari (MANAGE_PAYOUT_ACCOUNT).
 * Local unlink only - the Lydia Business itself is untouched and onboarding can be restarted.
 */
export async function disconnectLydiaConnect(associationId: string): Promise<void> {
  const base = coreUrl();
  const res = await apiFetch(
    `${base}/api/payments/disconnect-lydia-account/${encodeURIComponent(associationId)}`,
    { method: 'POST' }
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string; code?: unknown };
    // Typed, so the screen can say WHY (LYDIA_BUSINESS_HOLDS_PAYMENTS) and never reads the prose.
    throw new SocialApiError(
      body?.message || `Lydia disconnect failed (${res.status})`,
      typeof body?.code === 'string' ? body.code : null,
      res.status
    );
  }
}

/**
 * Validates the association's Lydia onboarding by hand (global admin only): nothing marks it
 * automatically, so a platform admin who has seen Lydia accept the file says so.
 */
export async function validateLydiaOnboarding(associationId: string): Promise<void> {
  const base = coreUrl();
  const res = await apiFetch(
    `${base}/api/payments/complete-lydia-account/${encodeURIComponent(associationId)}`,
    { method: 'POST' }
  );
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(
      (body as { message?: string })?.message || `Lydia validation failed (${res.status})`
    );
  }
}

/**
 * Adds (`add`, also "resend the SMS") or records (`record`: an already-linked Business, read-only at
 * Lydia, no SMS) the Responsable of the association's Lydia Business. A refusal is a
 * {@link SocialApiError} typed at the throw: its `code` (`lydiaResponsableRefusal.ts`) is what a
 * screen reads. `phone` is E.164.
 */
export async function setLydiaResponsable(
  associationId: string,
  input: { userId: string; phone: string; mode: 'add' | 'record' }
): Promise<LydiaResponsable> {
  const base = coreUrl();
  const res = await apiFetch(
    `${base}/api/payments/lydia-responsable/${encodeURIComponent(associationId)}`,
    { method: 'POST', body: JSON.stringify(input) }
  );
  if (!res.ok) throw await socialRefusal(res);
  const body = (await readApiJson(res, 'POST /api/payments/lydia-responsable')) as {
    responsable: LydiaResponsable;
  };
  return body.responsable;
}

/**
 * Adds a member as a Lydia cashier with a role (lot 3, MANAGE_PAYOUT_ACCOUNT; Lydia sends its SMS).
 * `phone` is E.164. A refusal is a {@link SocialApiError} typed at the throw
 * (`lydiaCashierRefusal.ts`); the server refuses every add while its gate is off.
 */
export async function addLydiaCashier(
  associationId: string,
  input: { userId: string; phone: string; role: LydiaAddableCashierRole }
): Promise<LydiaCashier> {
  const base = coreUrl();
  const res = await apiFetch(
    `${base}/api/payments/lydia-cashiers/${encodeURIComponent(associationId)}`,
    { method: 'POST', body: JSON.stringify(input) }
  );
  if (!res.ok) throw await socialRefusal(res);
  const body = (await readApiJson(res, 'POST /api/payments/lydia-cashiers')) as {
    cashier: LydiaCashier;
  };
  return body.cashier;
}

/** Switches a cashier between Tresorier and Vendeur (lot 3, gated like the add). */
export async function changeLydiaCashierRole(
  associationId: string,
  cashierId: string,
  role: LydiaAddableCashierRole
): Promise<LydiaCashier> {
  const base = coreUrl();
  const res = await apiFetch(
    `${base}/api/payments/lydia-cashiers/${encodeURIComponent(associationId)}/${encodeURIComponent(cashierId)}/role`,
    { method: 'POST', body: JSON.stringify({ role }) }
  );
  if (!res.ok) throw await socialRefusal(res);
  const body = (await readApiJson(res, 'POST /api/payments/lydia-cashiers/:id/role')) as {
    cashier: LydiaCashier;
  };
  return body.cashier;
}

/**
 * Hands the Lydia Responsable over to member `userId` with number `phone` (E.164), asked by the
 * Responsable themselves or a platform admin (owner, 2026-11-19). Lydia adds the new number with every
 * right first, then the old number is removed. Resolves once the new holder is the Responsable;
 * `previousNumberRemoved` false means the old number still waits for its removal on the card. A
 * refusal is a typed {@link SocialApiError} (`lydiaCashierRefusal.ts`).
 */
export async function handOverLydiaResponsable(
  associationId: string,
  input: { userId: string; phone: string }
): Promise<{ previousNumberRemoved: boolean }> {
  const base = coreUrl();
  const res = await apiFetch(
    `${base}/api/payments/lydia-cashiers/${encodeURIComponent(associationId)}/responsable-handover`,
    { method: 'POST', body: JSON.stringify(input) }
  );
  if (!res.ok) throw await socialRefusal(res);
  const body = (await readApiJson(
    res,
    'POST /api/payments/lydia-cashiers/:id/responsable-handover'
  )) as { previousNumberRemoved?: unknown };
  return { previousNumberRemoved: body.previousNumberRemoved === true };
}

/**
 * Removes a cashier's number at Lydia (lot 3): `current`, or `previous` for the older number a
 * Responsable number change left behind. Resolves only when Lydia showed the number holds no right;
 * otherwise a typed {@link SocialApiError} (`LYDIA_CASHIER_REVOKE_UNCONFIRMED`: the row stays).
 */
export async function revokeLydiaCashier(
  associationId: string,
  cashierId: string,
  number: 'current' | 'previous'
): Promise<void> {
  const base = coreUrl();
  const res = await apiFetch(
    `${base}/api/payments/lydia-cashiers/${encodeURIComponent(associationId)}/${encodeURIComponent(cashierId)}/revoke`,
    { method: 'POST', body: JSON.stringify({ number }) }
  );
  if (!res.ok) throw await socialRefusal(res);
}

/**
 * Clears the in-flight enrolment marker (global admin only), after an admin checked with Lydia that
 * no Business was created - or linked the one that was.
 */
export async function clearLydiaEnrolmentInFlight(associationId: string): Promise<void> {
  const base = coreUrl();
  const res = await apiFetch(
    `${base}/api/payments/lydia-enrolment-clear/${encodeURIComponent(associationId)}`,
    { method: 'POST' }
  );
  if (!res.ok) throw await socialRefusal(res);
}

// ── Payment provider (WP-LYDIA-1) ───────────────────────────────────────────

/** `disabled` is the platform declaring payments OFF: no provider, nothing is ever ready. */
export type PaymentProviderId = 'lydia' | 'disabled';

/** Which payment provider core-service is currently configured to use. */
export async function fetchActivePaymentProvider(): Promise<PaymentProviderId> {
  const base = coreUrl();
  const res = await apiFetch(`${base}/api/payments/provider`);
  if (!res.ok) throw await socialRefusal(res);
  const data = (await res.json()) as { provider: PaymentProviderId };
  return data.provider;
}

/**
 * The association's legal profile, required upfront by Lydia's business/create - Lydia has no
 * hosted collection page, so Canari collects it itself.
 */
export interface LydiaBusinessLegalProfile {
  name: string;
  address: string;
  zipcode: string;
  city: string;
  country: string;
  businessEmail: string;
  businessPhone: string;
}

/**
 * Creates a Lydia Business for the association and returns its vendor token + Lydia console URL.
 * A refusal is a {@link SocialApiError} typed at the throw: its `code` (`lydiaOnboardingRefusal.ts`)
 * is what a screen reads - the 409 `LYDIA_ACCOUNT_ALREADY_LINKED` of a re-run among them.
 */
/**
 * How long the onboarding waits for its answer. core bounds its whole chain at 55 s and nginx gives
 * up at 60 s (`LYDIA_ONBOARDING_STEP_TIMEOUT_MS`, core `lydia-payment-provider.ts`), so 75 s is above
 * both: the screen always receives core's TYPED answer, or nginx's own, before giving up itself.
 */
export const LYDIA_ONBOARDING_DEADLINE_MS = 75_000;

export async function startLydiaOnboarding(
  associationId: string,
  legalProfile: LydiaBusinessLegalProfile
): Promise<{ url: string; accountId: string }> {
  const base = coreUrl();
  const res = await apiFetch(`${base}/api/payments/onboarding`, {
    method: 'POST',
    body: JSON.stringify({ associationId, legalProfile }),
    deadlineMs: LYDIA_ONBOARDING_DEADLINE_MS,
  });
  if (!res.ok) throw await socialRefusal(res);
  // A 2xx that is not the API's JSON throws `NotFromApiError`: it used to read as `{}` and hand back
  // an onboarding with no url.
  const body = await readApiJson(res, 'POST /api/payments/onboarding');
  // `createOnboarding` answers an unconfigured provider with 200 { ok: false, message } rather
  // than a thrown status - a plain `!res.ok` check would miss it and hand back a bodyless result.
  if ((body as { ok?: boolean }).ok === false) {
    throw new Error((body as { message?: string })?.message || `onboarding failed (${res.status})`);
  }
  return body as { url: string; accountId: string };
}

// ── Poster projects ("Carte de la Vie Asso") ─────────────────────────────────

/**
 * A saved, re-editable poster layout. `layout` holds only positions/sizes/doodles/theme/background;
 * live content (photos, members, colors) is re-resolved at render time so a regenerated map stays
 * current. Restricted to global admins / BDE super-admins.
 */
export interface PosterProject {
  id: string;
  name: string;
  /** Opaque JSON layout - the editor owns this shape. */
  layout: Record<string, unknown>;
  /**
   * The space (formation x campus) the map is drawn for; null for a map migration 147 could not
   * attach, which only the platform admin sees until it is attached.
   */
  spaceId: string | null;
  /** ISO timestamp of the last publish to the public showcase; null when this poster is offline. */
  publishedAt: string | null;
  /**
   * Fingerprint of the document that is live, or null when this poster is offline OR was published
   * by a client older than 2026-09-28. Null therefore means "unknown", never "unchanged".
   */
  publicationFingerprint?: string | null;
  /**
   * The document that is live, as STORED (a publish keeps only current members); null when offline.
   * Present on a single map's answer, absent from the list.
   */
  publication?: Record<string, unknown> | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** A space a map can be drawn for: one formation x campus pair. */
export interface CarteSpace {
  id: string;
  formation: string;
  campus: string;
}

/** A zone of ONE map (its own taxonomy since migration 147). */
export interface PosterZone {
  id: string;
  posterProjectId: string;
  label: string;
  sortOrder: number;
}

/**
 * One association as one map has seen it: its switch and its zone. An association of the map's
 * space with NO entry is new - offered switched off, with a badge.
 */
export interface PosterEntry {
  posterProjectId: string;
  associationId: string;
  enabled: boolean;
  zoneId: string | null;
}

/** One map as the editor opens it: its space, zones, switches and what its space offers today. */
export interface PosterProjectDetail extends PosterProject {
  space: CarteSpace | null;
  zones: PosterZone[];
  entries: PosterEntry[];
  /** Every association of the map's space today; one with no entry is new. */
  spaceAssociationIds: string[];
}

export interface CreatePosterProjectPayload {
  name: string;
  /** The space the map is drawn for - one the caller manages. */
  spaceId: string;
}

export interface UpdatePosterProjectPayload {
  name?: string;
  layout?: Record<string, unknown>;
  /** Attaches a map that has no space; an attached map never moves. */
  spaceId?: string;
}

/** The refusal codes of the carte routes the editor names to its author. */
export const CARTE_REFUSAL = {
  UNIT_OUTSIDE_MAP: 'CARTE_UNIT_OUTSIDE_MAP',
  NOT_ATTACHED: 'CARTE_NOT_ATTACHED',
  /** A directory line with no roster: an editor older than the structured roster - reload it. */
  ROSTER_UNSTRUCTURED: 'CARTE_ROSTER_UNSTRUCTURED',
  /** An association with members sent with an empty roster: the editor did not load it. */
  ROSTER_MISSING: 'CARTE_ROSTER_MISSING',
} as const;

/**
 * The maps the caller manages (those of the spaces its BDE governs; every map for the platform
 * admin), most-recently-updated first.
 */
export async function listPosterProjects(): Promise<PosterProject[]> {
  return request<PosterProject[]>('/api/associations/poster');
}

/** The spaces the caller may create a map for. */
export async function listCarteSpaces(): Promise<CarteSpace[]> {
  return request<CarteSpace[]>('/api/associations/poster/spaces');
}

/** Loads one map with its space, zones and switches. 404 for a map the caller does not manage. */
export async function getPosterProject(id: string): Promise<PosterProjectDetail> {
  return request<PosterProjectDetail>(`/api/associations/poster/${encodeURIComponent(id)}`);
}

/** Adds a zone to a map. */
export async function createPosterZone(projectId: string, label: string): Promise<PosterZone> {
  return request<PosterZone>(`/api/associations/poster/${encodeURIComponent(projectId)}/zones`, {
    method: 'POST',
    body: JSON.stringify({ label }),
  });
}

/** Renames a zone of a map. */
export async function renamePosterZone(
  projectId: string,
  zoneId: string,
  label: string
): Promise<PosterZone> {
  return request<PosterZone>(
    `/api/associations/poster/${encodeURIComponent(projectId)}/zones/${encodeURIComponent(zoneId)}`,
    { method: 'PATCH', body: JSON.stringify({ label }) }
  );
}

/** Deletes a zone of a map; its associations stay on the map, unzoned. */
export async function deletePosterZone(projectId: string, zoneId: string): Promise<void> {
  await request<unknown>(
    `/api/associations/poster/${encodeURIComponent(projectId)}/zones/${encodeURIComponent(zoneId)}`,
    { method: 'DELETE' }
  );
}

/** Persists the order of a map's zones (every zone, exactly once). */
export async function reorderPosterZones(
  projectId: string,
  orderedIds: string[]
): Promise<PosterZone[]> {
  return request<PosterZone[]>(
    `/api/associations/poster/${encodeURIComponent(projectId)}/zones/order`,
    { method: 'PUT', body: JSON.stringify({ orderedIds }) }
  );
}

/** Writes the switch and/or zone of associations on a map; an absent field is left as it is. */
export async function setPosterEntries(
  projectId: string,
  entries: { associationId: string; enabled?: boolean; zoneId?: string | null }[]
): Promise<PosterEntry[]> {
  // Up to 500 entries of three leaves each: over the edge WAF's 1000-leaf wall, so sent in chunks.
  // Each chunk is its own idempotent write; the answers are the saved rows, concatenated.
  const saved: PosterEntry[] = [];
  for (const part of chunkForLeafBudget(entries, 3)) {
    saved.push(
      ...(await request<PosterEntry[]>(
        `/api/associations/poster/${encodeURIComponent(projectId)}/entries`,
        { method: 'PUT', body: JSON.stringify({ entries: part }) }
      ))
    );
  }
  return saved;
}

/** Creates a poster project owned by the caller. Admins / BDE super-admins only. */
export async function createPosterProject(
  payload: CreatePosterProjectPayload
): Promise<PosterProject> {
  return request<PosterProject>('/api/associations/poster', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** Renames a project and/or replaces its layout. Admins / BDE super-admins only. */
export async function updatePosterProject(
  id: string,
  payload: UpdatePosterProjectPayload
): Promise<PosterProject> {
  // THE OLD SHAPE WHEN IT FITS. A stable reaches the stores before production deploys, so a client
  // can run against a server that predates `layoutText` (it ignores the field: the save would be
  // lost without a word). The layout therefore goes as the plain object whenever the whole body is
  // within the edge WAF's leaf budget, which every server reads; only a layout too big to be sent
  // that way (it was refused with a 403 before) travels as TEXT. Removal: legacy-compatibility.md.
  const { layout, ...rest } = payload;
  const asText = layout !== undefined && !fitsLeafBudget({ ...rest, layout });
  const body = asText ? { ...rest, layoutText: JSON.stringify(layout) } : payload;
  const saved = await request<PosterProject>(`/api/associations/poster/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
  // A server that predates `layoutText` answers 200 and keeps the OLD layout: the answer must echo
  // what was sent, or the save failed and the editor must say so.
  if (asText && !echoesLayout(saved.layout, layout)) {
    Log.w('associations.poster', 'the server answered without the layout sent as text', {
      projectId: id,
    });
    throw new PosterLayoutNotSavedError(id);
  }
  return saved;
}

/** The poster layout sent as text came back unchanged: the server did not read `layoutText`. */
export class PosterLayoutNotSavedError extends Error {
  constructor(readonly projectId: string) {
    super(`the server did not store the layout of poster ${projectId}`);
    this.name = 'PosterLayoutNotSavedError';
  }
}

/** Key-order independent JSON text: the store reorders object keys, so plain `stringify` would differ. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * Whether the answer's layout is the one sent. The server legitimately drops bureau members who are
 * no longer current (inside `bubbles`), so the bubbles are compared by count only and every other
 * top-level key exactly.
 */
function echoesLayout(
  answered: Record<string, unknown> | null | undefined,
  sent: Record<string, unknown> | undefined
): boolean {
  if (!answered || !sent) return false;
  const { bubbles: answeredBubbles, ...answeredRest } = answered;
  const { bubbles: sentBubbles, ...sentRest } = sent;
  const count = (b: unknown) => (Array.isArray(b) ? b.length : 0);
  return (
    count(answeredBubbles) === count(sentBubbles) &&
    canonicalJson(answeredRest) === canonicalJson(sentRest)
  );
}

/** Permanently deletes a project. Admins / BDE super-admins only. */
export async function deletePosterProject(id: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/associations/poster/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

/**
 * Publishes a poster to the public showcase (portail-etu), replacing the live map of ITS SPACE -
 * at most one map is live per space. The payload is the normalized geometry document built by
 * {@link buildPublishedCarte}, not the editor layout. Admins / BDE super-admins only.
 *
 * @param fingerprint - Of that exact document, so the editor can later tell whether the live map is
 *   older than what has been saved. The server stores it as given and decides nothing with it.
 */
export async function publishPosterProject(
  id: string,
  payload: PublishedCarte,
  fingerprint: string
): Promise<PosterProject> {
  return request<PosterProject>(`/api/associations/poster/${encodeURIComponent(id)}/publish`, {
    method: 'POST',
    // The object form when it fits the edge WAF's leaf budget (every server reads it, an older one
    // answers 400 to text); the document as TEXT only when it is too big to travel as an object.
    // Removal: legacy-compatibility.md.
    body: JSON.stringify({
      carte: fitsLeafBudget({ carte: payload, fingerprint }) ? payload : JSON.stringify(payload),
      fingerprint,
    }),
  });
}

/** Takes a poster offline; the showcase then renders no map. Admins / BDE super-admins only. */
export async function unpublishPosterProject(id: string): Promise<PosterProject> {
  return request<PosterProject>(`/api/associations/poster/${encodeURIComponent(id)}/unpublish`, {
    method: 'POST',
  });
}

// ── Partnerships ──────────────────────────────────────────────────────────

/** How a student obtains proof of eligibility for a partnership (mirrors the backend enum). */
export type PartnershipClaimMode = 'code_pool' | 'shared_code' | 'text';

export interface PartnershipCard {
  id: string;
  associationId: string;
  title: string;
  description: string | null;
  link: string | null;
  claimMode: PartnershipClaimMode;
  /** Populated only when `claimMode === 'shared_code'`. Never sent to students on the list endpoints. */
  sharedCode: string | null;
  /** Populated only when `claimMode === 'text'`. */
  staticText: string | null;
  /** Reserved to holders of the association's active cotisation tag. */
  membersOnly: boolean;
  isActive: boolean;
  /** Decorative icon shown on the card (e.g. the partner brand's logo); null = Handshake fallback. */
  iconUrl: string | null;
  /** Short decorative label shown as a pill on the card (e.g. "Nouveau", "Offre limitée"); null = no badge. */
  badgeText: string | null;
  /** True when the requesting user holds an active cotisation tag for this card's association. */
  viewerIsCotisant?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** A partnership card as the manage view sees it: claim-pool stock alongside the card itself. */
export interface ManagedPartnershipCard extends PartnershipCard {
  claimedCount: number;
  totalCodes: number;
}

/** A claimed code as the admin claims view sees it, with the claimant's display name. */
export interface PartnershipClaimRow {
  userId: string;
  firstName: string | null;
  lastName: string | null;
  code: string;
  claimedAt: string;
}

/** What a student receives on a successful claim - shape depends on `mode`. */
export interface PartnershipClaimResult {
  mode: PartnershipClaimMode;
  code?: string;
  staticText?: string;
}

export interface CreatePartnershipCardPayload {
  title: string;
  description?: string;
  link?: string;
  claimMode: PartnershipClaimMode;
  sharedCode?: string;
  staticText?: string;
  membersOnly?: boolean;
  /** Short decorative pill on the card. Settable at creation since 2026-09-10. */
  badgeText?: string;
}

/**
 * `claimMode` cannot be changed after creation - existing claims would have to be migrated, so the
 * editor renders it read-only and says why rather than offering a control that fails.
 *
 * EVERYTHING ELSE THE CREATE FORM ACCEPTS IS ACCEPTED HERE. That symmetry is the contract the
 * manage screen relies on: one form, one payload shape, and the only difference between creating
 * and editing is which endpoint it is posted to.
 */
export type UpdatePartnershipCardPayload = Partial<
  Omit<CreatePartnershipCardPayload, 'claimMode' | 'badgeText'>
> & {
  isActive?: boolean;
  /** Pass null to remove the badge shown on the card. */
  badgeText?: string | null;
};

/** Returns active partnership cards across every association (shown on the shop page). */
export async function listAllPartnerships(): Promise<PartnershipCard[]> {
  return request<PartnershipCard[]>('/api/associations/partnerships/all');
}

/** Returns all partnership cards including inactive ones, with claim-pool stock counts. Requires MANAGE_PARTNERSHIPS. */
export async function listAssociationPartnershipsForManage(
  associationId: string
): Promise<ManagedPartnershipCard[]> {
  return request<ManagedPartnershipCard[]>(
    `/api/associations/${encodeURIComponent(associationId)}/partnerships/manage`
  );
}

/** Creates a partnership card (requires MANAGE_PARTNERSHIPS). */
export async function createPartnershipCard(
  associationId: string,
  payload: CreatePartnershipCardPayload
): Promise<PartnershipCard> {
  return request<PartnershipCard>(
    `/api/associations/${encodeURIComponent(associationId)}/partnerships`,
    { method: 'POST', body: JSON.stringify(payload) }
  );
}

/** Updates a partnership card (requires MANAGE_PARTNERSHIPS). */
export async function updatePartnershipCard(
  associationId: string,
  cardId: string,
  payload: UpdatePartnershipCardPayload
): Promise<PartnershipCard> {
  return request<PartnershipCard>(
    `/api/associations/${encodeURIComponent(associationId)}/partnerships/${encodeURIComponent(cardId)}`,
    { method: 'PATCH', body: JSON.stringify(payload) }
  );
}

/** Deletes a partnership card (requires MANAGE_PARTNERSHIPS). */
export async function deletePartnershipCard(associationId: string, cardId: string): Promise<void> {
  await request<unknown>(
    `/api/associations/${encodeURIComponent(associationId)}/partnerships/${encodeURIComponent(cardId)}`,
    { method: 'DELETE' }
  );
}

/** Bulk-adds codes to a code_pool card's stock; already-stored codes are silently skipped. Requires MANAGE_PARTNERSHIPS. */
export async function addPartnershipCodes(
  associationId: string,
  cardId: string,
  codes: string[]
): Promise<{ added: number; totalCodes: number }> {
  // A pasted stock can hold thousands of codes: sent in chunks of at most the server's cap
  // (`PARTNERSHIP_CODES_MAX_PER_REQUEST`, 500, itself under the edge WAF's 1000-leaf wall), in order,
  // each awaited. `added` is summed, `totalCodes` is the last answer's.
  let added = 0;
  let totalCodes = 0;
  for (const part of chunkPartnershipCodes(codes)) {
    try {
      const answer = await request<{ added: number; totalCodes: number }>(
        `/api/associations/${encodeURIComponent(associationId)}/partnerships/${encodeURIComponent(cardId)}/codes`,
        { method: 'POST', body: JSON.stringify({ codes: part }) }
      );
      added += answer.added;
      totalCodes = answer.totalCodes;
    } catch (e) {
      Log.w('associations', `partnership codes: a chunk failed after ${added} added`, e);
      if (added === 0) throw e;
      throw new PartnershipCodesPartialError(added, e);
    }
  }
  return { added, totalCodes };
}

/** Lists claimed codes for a partnership card with claimant names (requires MANAGE_PARTNERSHIPS). */
export async function listPartnershipClaims(
  associationId: string,
  cardId: string
): Promise<PartnershipClaimRow[]> {
  return request<PartnershipClaimRow[]>(
    `/api/associations/${encodeURIComponent(associationId)}/partnerships/${encodeURIComponent(cardId)}/claims`
  );
}

/** Claims a partnership card (login required; `membersOnly` cards are gated server-side). */
export async function claimPartnership(
  associationId: string,
  cardId: string
): Promise<PartnershipClaimResult> {
  return request<PartnershipClaimResult>(
    `/api/associations/${encodeURIComponent(associationId)}/partnerships/${encodeURIComponent(cardId)}/claim`,
    { method: 'POST' }
  );
}

/** Uploads a decorative icon for a partnership card (e.g. the partner brand's logo). Requires MANAGE_PARTNERSHIPS. */
export async function uploadPartnershipIcon(
  associationId: string,
  cardId: string,
  file: File
): Promise<PartnershipCard> {
  const base = socialUrl();
  const token = await getToken().catch(() => '');
  const fd = new FormData();
  fd.append('file', file);
  assertWithinRequestBudget(fd);
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(
    `${base}/api/associations/${encodeURIComponent(associationId)}/partnerships/${encodeURIComponent(cardId)}/icon`,
    { method: 'POST', headers, body: fd }
  );
  if (!res.ok) throw await socialRefusal(res);
  return (await res.json()) as PartnershipCard;
}

/** Removes a partnership card's decorative icon (requires MANAGE_PARTNERSHIPS). */
export async function deletePartnershipIcon(
  associationId: string,
  cardId: string
): Promise<PartnershipCard> {
  return request<PartnershipCard>(
    `/api/associations/${encodeURIComponent(associationId)}/partnerships/${encodeURIComponent(cardId)}/icon`,
    { method: 'DELETE' }
  );
}

/**
 * Absolute `.ics` URL of ONE validated event, for a phone to open in the system browser.
 *
 * Narrow window around the event's own start (the feed filters by overlap) plus `eventId` and the
 * event's own signature, `icsSig`, served with it (2026-11-02): the server refuses the link
 * unsigned. Returns an empty string - no link at all - for an unreadable start or a missing
 * signature, never an unsigned link that would only be refused.
 */
export function eventIcsAbsoluteUrl(
  eventId: string,
  startsAt: string | Date,
  icsSig: string | undefined
): string {
  const start = new Date(startsAt);
  if (Number.isNaN(start.getTime()) || !icsSig?.trim()) return '';
  const DAY_MS = 24 * 60 * 60 * 1000;
  return absoluteSocialUrl(
    aggregatedCalendarFeedIcsPath({
      from: new Date(start.getTime() - DAY_MS).toISOString(),
      to: new Date(start.getTime() + DAY_MS).toISOString(),
      eventId,
      sig: icsSig,
    })
  );
}

// ── Spaces (WP6d) ─────────────────────────────────────────────────────────

/** A space: a formation x campus pair governed by at most one BDE. */
export interface SpaceRow {
  id: string;
  formation: Formation;
  campus: Campus;
  bde: { id: string; name: string } | null;
  /** How many associations' audience rules reach this space. */
}

/** One audience rule; `null` means "any" (every formation, or every campus). */
export interface AudienceRule {
  formation: Formation | null;
  campus: Campus | null;
}

/**
 * A rule as the server hands it to its reader: `editable` is false for a BDE star when the rule
 * exceeds the spaces it governs ("Lire tout, modifier dans ses espaces", owner 2026-11-03). The
 * editor shows such a rule read-only and sends it back unchanged.
 */
export interface AudienceRuleView extends AudienceRule {
  editable: boolean;
}

/** Lists every formation x campus space with its BDE. Global admins only. */
export function listSpaces(): Promise<SpaceRow[]> {
  return request<SpaceRow[]>('/api/associations/spaces');
}

/**
 * The audience rules of ONE association: a global admin's, or a BDE star's for an entity whose
 * rules lie within the campuses it governs (the server refuses the rest with a typed code).
 */
export function getAssociationAudiences(associationId: string): Promise<AudienceRuleView[]> {
  return request<AudienceRuleView[]>(
    `/api/associations/${encodeURIComponent(associationId)}/audiences`
  );
}

/**
 * Designates, or clears with `null`, the governor of a space (D22): a BDE association or an
 * institution (D3), never a list (`SPACE_GOVERNOR_TYPE`) nor an association that has a parent
 * (`DEPENDENCY_CHILD_IS_A_BDE`). Since WP-D1 it writes NO audience rule (reform 2.5): who the
 * governor addresses stays what its own rules say. Drops the held directory, whose BDE marks read it.
 */
export async function setSpaceBde(spaceId: string, associationId: string | null): Promise<void> {
  await request<void>(`/api/associations/spaces/${encodeURIComponent(spaceId)}/bde`, {
    method: 'PUT',
    body: JSON.stringify({ associationId }),
  });
  invalidateAssociationDirectory();
}

/**
 * Replaces the audience rules of an association; at least one rule is required. Drops the held
 * directory: the rules ARE what the directory (D37) and its map filter are computed from.
 */
export async function setAssociationAudiences(
  associationId: string,
  rules: AudienceRule[]
): Promise<AudienceRuleView[]> {
  // The server answers in the read's shape (`editable` per rule), so a caller renders the write's
  // own result and never needs a second read that could fail after the write has landed.
  const saved = await request<AudienceRuleView[]>(
    `/api/associations/${encodeURIComponent(associationId)}/audiences`,
    { method: 'PUT', body: JSON.stringify({ rules }) }
  );
  invalidateAssociationDirectory();
  return saved;
}

// ── The dependency axis (`/admin/spaces`, reform 2.2 and 2.7, WP-D1) ─────────────────────────────

/**
 * Why an entity's dependency does not fit its audience (reform 2.5), computed by the server
 * (`spaces/dependency-rules.ts`). Shown, never corrected: a fix is an admin's choice.
 */
export type DependencyMismatch =
  | 'parent_missing'
  | 'parent_governs_nothing'
  | 'reaches_outside_parent'
  | 'parent_governs_none_of_audience';

/** One entity of the Dependencies panel: its governing parent, its label and its mismatches. */
export interface DependencyEntity {
  id: string;
  name: string;
  slug: string;
  type: 'association' | 'list' | 'institution';
  archived: boolean;
  parentAssociationId: string | null;
  displayParentAssociationId: string | null;
  /** Governs at least one space: a BDE when of type `association`. */
  governs: boolean;
  mismatches: DependencyMismatch[];
}

/** Every entity with its dependency (the Dependencies panel). Platform admins only. */
export function listDependencies(): Promise<DependencyEntity[]> {
  return request<DependencyEntity[]>('/api/associations/spaces/dependencies');
}

/**
 * Sets the governing parent of an association or a list, and its display label when given
 * (`undefined` keeps the stored one). Platform admins only, journaled by the server; a refusal is a
 * typed 409 read by {@link SocialApiError.code} (`dependencyRefusal.ts`). Drops the held directory,
 * whose parent names read it.
 */
export async function setDependency(
  associationId: string,
  parentAssociationId: string | null,
  displayParentAssociationId?: string | null
): Promise<void> {
  await request<void>(
    `/api/associations/spaces/dependencies/${encodeURIComponent(associationId)}`,
    {
      method: 'PUT',
      body: JSON.stringify(
        displayParentAssociationId === undefined
          ? { parentAssociationId }
          : { parentAssociationId, displayParentAssociationId }
      ),
    }
  );
  invalidateAssociationDirectory();
}

// ── The platform admin's catalogue and create form (`/admin/spaces`, owner 2026-11-02) ──────────

/** One entity of the admin catalogue: every field of the directory, plus its audience rules. */
export interface AdminCatalogueRow extends Association {
  audiences: AudienceRule[];
}

/** One keyset page; `next` is the opaque cursor of the following page, `null` on the last. */
export interface AdminCataloguePage {
  rows: AdminCatalogueRow[];
  next: string | null;
}

/**
 * The `code` of a create whose first admin names no account (social-service
 * `ADMIN_ASSOCIATION_ERROR.FIRST_ADMIN_UNKNOWN`). Read from `SocialApiError.code`.
 */
export const ADMIN_ASSOCIATION_FIRST_ADMIN_UNKNOWN = 'ADMIN_ASSOCIATION_FIRST_ADMIN_UNKNOWN';

/**
 * One page of one kind of the platform admin's catalogue - every entity, member or not, never the
 * reader's directory. Platform admin only; the server pages by `(name, id)`.
 */
export function listAdminCatalogue(
  type: Association['type'],
  opts: { q?: string; after?: string | null; limit?: number } = {}
): Promise<AdminCataloguePage> {
  const params = new URLSearchParams({ type });
  if (opts.q?.trim()) params.set('q', opts.q.trim());
  if (opts.after) params.set('after', opts.after);
  if (opts.limit) params.set('limit', String(opts.limit));
  return request<AdminCataloguePage>(`/api/associations/admin/catalogue?${params}`);
}

/**
 * The slug the server would derive for `name` NOW - the same candidates and the same collision
 * checks as the create, read from the server so the preview never re-implements them. `null`
 * when no candidate is free. A preview: the create stays the authority.
 */
export async function previewAdminSlug(name: string): Promise<string | null> {
  const params = new URLSearchParams({ name });
  return (await request<{ slug: string | null }>(`/api/associations/admin/slug-preview?${params}`))
    .slug;
}

/** The admin create form: exactly a name, a kind, its spaces and an optional first admin. */
export interface AdminCreateAssociationPayload {
  name: string;
  type: Association['type'];
  /** The spaces it reaches; empty reaches nobody. */
  audiences: AudienceRule[];
  /**
   * Absent: the entity starts with no member at all. No role: a title is written by a person on
   * the members tab, never a label this code would store as data.
   */
  firstAdmin?: { userId: string; permissions: number };
}

/** Creates an entity placed in its spaces, through the server's one creation path. */
export async function adminCreateAssociation(
  payload: AdminCreateAssociationPayload
): Promise<Association> {
  const created = await request<Association>('/api/associations/admin', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  invalidateAssociationDirectory();
  return created;
}

// ── Agenda months: saved projects and published sheets ─────────────────────
// docs/wiki/frontend/modules/calendar.md, "A month is a saved project, and publishing it freezes
// two files". Types are the server's (`calendar-months.service.ts`); the bytes travel through the
// media service (`$lib/calendar/monthMedia`), never through these routes.

/** A space whose months the caller may edit. */
export interface MonthSpace {
  id: string;
  formation: string;
  campus: string;
}

/** What is live for a month, as its editor reads it. */
export interface MonthPublication {
  publishedAt: string;
  settingsFingerprint: string;
  eventsFingerprint: string;
  pdf: SheetMediaRef;
  png: SheetMediaRef;
}

/** A saved month: its settings and its photo (a media reference, or none). */
export interface MonthProject<S = Record<string, unknown>> {
  id: string;
  month: string;
  settings: S;
  photo: SheetMediaRef | null;
  updatedAt: string;
  /** Every space the sheet covers (sorted ids). */
  spaceIds: string[];
}

/** One month of one or several spaces, as the editor draws it. */
export interface MonthEditorState<S = Record<string, unknown>> {
  spaces: MonthSpace[];
  month: string;
  project: MonthProject<S> | null;
  /**
   * The other saved sheets of the month a save of these spaces would replace: the spaces each
   * covers, and whether it is live (its publication goes with it).
   */
  absorbed: Array<{
    spaces: Array<{ formation: string; campus: string }>;
    published: boolean;
    publishedAt: string | null;
  }>;
  /** Spaces of the touched sheets the caller does not manage: a save keeps them, none can be removed. */
  sharedSpaces: MonthSpace[];
  /** The latest earlier saved month, for a month never saved. */
  prefill: {
    month: string;
    settings: S;
    photo: SheetMediaRef | null;
    spaceIds: string[];
  } | null;
  publication: MonthPublication | null;
}

/** One saved month of a space, and when it went live. */
export interface MonthListItem {
  month: string;
  publishedAt: string | null;
}

/** One published sheet the reader may download, with the references that open it. */
export interface PublishedMonthSheet {
  id: string;
  month: string;
  /** Every space the one sheet is attached to. */
  spaces: { formation: string; campus: string }[];
  formation: string;
  campus: string;
  publishedAt: string;
  pdf: SheetMediaRef;
  png: SheetMediaRef;
}

/**
 * Where a save takes the photo from: the month's own (`current`), none, the photo of an earlier
 * saved month of the space (its key - the pre-fill), or one just uploaded, which the save claims.
 */
export type MonthPhotoSource = 'current' | 'none' | string | { upload: SheetMediaRef };

const MONTHS = '/api/associations/calendar-months';

/** The spaces whose months the caller may edit. */
export async function listMonthSpaces(): Promise<MonthSpace[]> {
  return request<MonthSpace[]>(`${MONTHS}/editor/spaces`);
}

/** Every saved month of the spaces `spaceIds`, newest first. */
export async function listSavedMonths(spaceIds: string[]): Promise<MonthListItem[]> {
  return request<MonthListItem[]>(
    `${MONTHS}/editor/months?spaceIds=${encodeURIComponent(spaceIds.join(','))}`
  );
}

/** One month of the spaces `spaceIds`: its project, its pre-fill and its publication. */
export async function getMonthEditorState<S>(
  spaceIds: string[],
  month: string
): Promise<MonthEditorState<S>> {
  return request<MonthEditorState<S>>(
    `${MONTHS}/editor?spaceIds=${encodeURIComponent(spaceIds.join(','))}&month=${encodeURIComponent(month)}`
  );
}

/**
 * The events a month's sheet of `spaceIds` draws, in `[from, to]`: the UNION of each space's own
 * feed - what a student of it is shown - the same for every editor, never the editor's own agenda.
 */
export async function listMonthSheetEvents(
  spaceIds: string[],
  window: { from: string; to: string }
): Promise<AssociationCalendarFeedEvent[]> {
  // `occurrences`: a poster draws EVERY session of a series (this client keys its rows by eventKey).
  const q = new URLSearchParams({
    spaceIds: spaceIds.join(','),
    from: window.from,
    to: window.to,
    occurrences: '1',
  });
  return request<AssociationCalendarFeedEvent[]>(`${MONTHS}/editor/events?${q.toString()}`);
}

/** Saves a month for exactly `spaceIds`: its settings and its photo, as `photoSource` names it. */
export async function saveMonthProject<S>(
  spaceIds: string[],
  month: string,
  settings: S,
  photoSource: MonthPhotoSource
): Promise<MonthEditorState<S>> {
  return request<MonthEditorState<S>>(`${MONTHS}/editor`, {
    method: 'PUT',
    body: JSON.stringify({ spaceIds, month, settings, photoSource }),
  });
}

/**
 * Publishes a SAVED month from the two files the editor rendered and uploaded: one small commit
 * that swaps both references at once, so a reader gets the old pair or the new one.
 */
export async function publishMonth<S>(
  spaceIds: string[],
  month: string,
  files: { pdf: SheetMediaRef; png: SheetMediaRef },
  fingerprints: { settingsFingerprint: string; eventsFingerprint: string }
): Promise<MonthEditorState<S>> {
  return request<MonthEditorState<S>>(`${MONTHS}/editor/publish`, {
    method: 'POST',
    body: JSON.stringify({ spaceIds, month, ...files, ...fingerprints }),
  });
}

/** Takes a month's sheet offline; the saved month stays. */
export async function unpublishMonth<S>(
  spaceIds: string[],
  month: string
): Promise<MonthEditorState<S>> {
  return request<MonthEditorState<S>>(`${MONTHS}/editor/unpublish`, {
    method: 'POST',
    body: JSON.stringify({ spaceIds, month }),
  });
}

/** The published sheets of `month` (`YYYY-MM`) the reader may download; `[]` draws no button. */
export async function listPublishedMonthSheets(month: string): Promise<PublishedMonthSheet[]> {
  return request<PublishedMonthSheet[]>(`${MONTHS}/published?month=${encodeURIComponent(month)}`);
}

/** Downloads one published file of a month, decrypted, as `canari-agenda-YYYY-MM.pdf|png`. */
export async function downloadPublishedMonthSheet(
  sheet: PublishedMonthSheet,
  kind: 'pdf' | 'png'
): Promise<void> {
  await downloadSheetMedia(sheet[kind], `canari-agenda-${sheet.month}.${kind}`);
}
