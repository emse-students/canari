import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  PARTICIPATION_MODES,
  type ParticipationMode,
} from '../../event-participation/event-participation';
import { Type } from 'class-transformer';
import { InstitutionReachDto } from '../../spaces/institution-reach.dto';
import {
  PURCHASE_CLOSING_OUTCOMES,
  type PurchaseClosingOutcome,
} from '../../users/entities/purchase-record-closing.entity';
import {
  AssociationCalendarEventKind,
  AssociationCalendarEventPresentation,
} from '../entities/association-calendar-event.entity';
import { ALL_PERMISSION_FLAGS } from '../entities/association-member.entity';
import { ASSOCIATION_IMAGE_URL_MAX_LENGTH } from '../association-image-url';

/** Most members one association roster may hold (same ceiling as `MAX_MEMBERS_PER_ASSO` of the carte). */
export const REORDER_MEMBERS_MAX = 1000;
/** Most tags that may gate one product's purchase. */
export const REQUIRED_TAGS_MAX = 50;

export class ReorderMembersDto {
  /** Ordered list of member user IDs - position in the array becomes the new sortOrder. */
  @IsArray()
  @ArrayMaxSize(REORDER_MEMBERS_MAX)
  @IsString({ each: true })
  userIds: string[];
}

export class CreateAssociationDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  description?: string;

  @IsString()
  @IsOptional()
  @MaxLength(16000)
  bioMarkdown?: string;

  /**
   * Normally written by the logo upload. A value sent here must be an https URL or an uploaded
   * media reference - the allowlist is `assertAssociationImageUrl`, applied by the service so the
   * refusal carries a typed code.
   */
  @IsString()
  @IsOptional()
  @MaxLength(ASSOCIATION_IMAGE_URL_MAX_LENGTH)
  logoUrl?: string;

  /** Public contact e-mail shown on the trombinoscope and the association page. */
  @IsString()
  @IsOptional()
  @MaxLength(255)
  contactEmail?: string;

  /**
   * 'association' (default), 'list' (promo list) or 'institution' (the School, a ME, the Alumni
   * association: WP6e, D20). An institution is created by a global admin only.
   */
  @IsIn(['association', 'list', 'institution'])
  @IsOptional()
  type?: 'association' | 'list' | 'institution';

  /** Lists only: the promotion year the list belongs to (e.g. 2027). */
  @IsInt()
  @Min(1900)
  @Max(2100)
  @IsOptional()
  promo?: number;

  /** Lists only: optional parent association (e.g. the owning BDE). */
  @IsUUID()
  @IsOptional()
  parentAssociationId?: string;

  /** Lists only: optional second theme name. */
  @IsString()
  @IsOptional()
  @MaxLength(255)
  name2?: string;

  /** Lists only: optional second theme logo (media-service UUID). */
  @IsUUID()
  @IsOptional()
  logoMediaId2?: string;
}

export class UpdateAssociationDto {
  @IsString()
  @IsOptional()
  @MaxLength(100)
  name?: string;

  /** Pass `""` to clear; stored as null when blank. */
  @IsString()
  @IsOptional()
  @MaxLength(2000)
  description?: string | null;

  @IsString()
  @IsOptional()
  @MaxLength(16000)
  bioMarkdown?: string | null;

  /** Same allowlist as on create (`assertAssociationImageUrl`); `""` clears it. */
  @IsString()
  @IsOptional()
  @MaxLength(ASSOCIATION_IMAGE_URL_MAX_LENGTH)
  logoUrl?: string;

  /** Only global admins may change this. Default 500 MiB. */
  @IsInt()
  @Min(0)
  @IsOptional()
  documentQuotaBytes?: number;

  /** Hex color for calendar display. Pass `""` or `null` to clear (reverts to auto-generated color). */
  @IsOptional()
  @IsString()
  @Matches(/^(#[0-9A-Fa-f]{6})?$/)
  color?: string | null;

  /**
   * Hex colour of a BDE's neutral ("Campus") events; `""` or `null` clears it (the derived accent).
   * Accepted only on a BDE, and by the same right as `color` (EDIT_PROFILE).
   */
  @IsOptional()
  @IsString()
  @Matches(/^(#[0-9A-Fa-f]{6})?$/)
  neutralEventColor?: string | null;

  /** When true, archives the association (moves it to "Anciennes", hides from "Mes associations"). */
  @IsBoolean()
  @IsOptional()
  archived?: boolean;

  /** Public contact e-mail. Pass `""` to clear; stored as null when blank. */
  @IsString()
  @IsOptional()
  @MaxLength(255)
  contactEmail?: string | null;

  /** Lists only: the promotion year. */
  @IsInt()
  @Min(1900)
  @Max(2100)
  @IsOptional()
  promo?: number | null;

  /** Lists only: optional parent association. */
  @IsOptional()
  @ValidateIf((_, v) => typeof v === 'string' && v.length > 0)
  @IsUUID()
  parentAssociationId?: string | null;

  /** Lists only: optional second theme name. Pass `""` to clear (stored as null). */
  @IsString()
  @IsOptional()
  @MaxLength(255)
  name2?: string | null;

  /** Lists only: optional second theme logo. Pass `""`/null to clear. */
  @IsOptional()
  @ValidateIf((_, v) => typeof v === 'string' && v.length > 0)
  @IsUUID()
  logoMediaId2?: string | null;

  /** Reveals the Cotisations admin tab. Requires MANAGE_PRODUCTS (enforced by the controller). */
  @IsBoolean()
  @IsOptional()
  cotisationEnabled?: boolean;

  /** Validity mode of the cotisation. Required when enabling; pass `null` to clear when disabling. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsIn(['lifetime', 'dated'])
  cotisationMode?: 'lifetime' | 'dated' | null;

  /** Deadline for the current `dated` period. Pass `null` to clear. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  cotisationExpiresAt?: string | null;
}

export class RequestPaymentDelegationDto {
  /** Parent association whose payout account should receive this association's payments. */
  @IsUUID()
  @IsNotEmpty()
  parentAssociationId: string;
}

export class AddMemberDto {
  @IsString()
  @IsNotEmpty()
  userId: string;

  @IsString()
  @IsNotEmpty()
  role: string;

  /**
   * Bitmask of `AssociationPermissionFlag` values.
   * 0 = simple member; combine flags with bitwise OR.
   */
  @IsInt()
  @Min(0)
  @Max(ALL_PERMISSION_FLAGS) // derived from the enum - never a literal, see the entity
  // Note: BDE-only flags (VALIDATE_EVENTS=32, MANAGE_ASSO=64, MODERATE=128) are silently
  // inert unless the association is the BDE of a space (`spaces/bde.ts`). MANAGE_ASSO then reaches the
  // associations it is the PARENT of (WP-D2); MODERATE reaches what those associations publish AND
  // the people of every space it governs, with their personal posts (`bdeModeratesUserSql`,
  // `spaces/bde-moderation.ts`). Two exceptions by kind (owner, 2026-11-15): MODERATE in an
  // INSTITUTION reaches that institution's own content, governing a space or not, and never a
  // person (`institutionModeratesOwnSql`); VALIDATE_EVENTS in an institution governing a space keeps
  // that space's agenda.
  permissions: number;
}

export class UpdateMemberRoleDto {
  @IsString()
  @IsOptional()
  role?: string;

  /** Bitmask of `AssociationPermissionFlag` values. */
  @IsInt()
  @Min(0)
  @Max(ALL_PERMISSION_FLAGS)
  @IsOptional()
  permissions?: number;
}

export class CreateAssociationDocumentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;

  @IsString()
  @IsOptional()
  @MaxLength(4000)
  description?: string;

  /** UUID returned by media-service after the encrypted blob upload. */
  @IsUUID()
  mediaId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  mimeType: string;

  /** Original file size in bytes (before encryption overhead). */
  @IsInt()
  @Min(0)
  size: number;

  /** Original uploaded file name (with extension), preserved for download. */
  @IsString()
  @IsOptional()
  @MaxLength(255)
  originalFilename?: string;
}

/** Partial update of a vault document: rename the display name and/or change visibility. */
export class UpdateAssociationDocumentDto {
  @IsString()
  @IsOptional()
  @IsNotEmpty()
  @MaxLength(200)
  name?: string;

  /** `public` is rejected for password-protected documents (enforced in the service). */
  @IsIn(['private', 'public'])
  @IsOptional()
  visibility?: 'private' | 'public';
}

/** Body for granting global document-reviewer access to a user. */
export class AddDocumentReviewerDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  userId: string;
}

/** Payload for the association's vault-encrypted shared notepad (opaque ciphertext). */
export class UpdateAssociationNotesDto {
  /** Base64-encoded AES-256-GCM packed blob (IV + ciphertext). Empty clears the note. */
  @IsString()
  @MaxLength(2_000_000)
  @IsOptional()
  ciphertext?: string;
}

/**
 * The series rule of a calendar event, shaped for the request-size guard (`request-body-leaves.spec.ts`):
 * its leaves are declared (at most 14 weekdays, one interval, one end date). Every field stays loosely
 * typed on purpose: the typed codes (`RECURRENCE_*`) come from `normaliseRecurrence`, which a generic
 * validation error would pre-empt, so only the size of `weekdays` is bounded here.
 */
export class RecurrenceRuleDto {
  /** ISO weekdays 1..7; the cap leaves room for duplicates, which the rule drops. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(14)
  weekdays?: unknown[];

  @IsOptional()
  intervalWeeks?: unknown;

  @IsOptional()
  until?: unknown;
}

export class CreateAssociationCalendarEventDto {
  /**
   * The event's id, minted by the device that filed it (an owed create, migration 265): the row is
   * written under it, so a resend is one event. Absent: the server mints it, as before.
   */
  @IsOptional()
  @IsUUID('4')
  id?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @IsString()
  @IsOptional()
  @MaxLength(4000)
  description?: string;

  @IsDateString()
  startsAt: string;

  @IsDateString()
  @IsOptional()
  endsAt?: string;

  /**
   * Visual kind: `event` (default, a card) or `break` (a full-day background band across the
   * whole school's calendar). **`break` is refused for a caller who may not validate** - see
   * `assertMayDecideKind`.
   */
  @IsOptional()
  @IsEnum(AssociationCalendarEventKind)
  kind?: AssociationCalendarEventKind;

  /** Optional form (same association). */
  @IsOptional()
  @ValidateIf((_, v) => typeof v === 'string' && v.length > 0)
  @IsUUID()
  linkedFormId?: string;

  /**
   * BDE / global admin only: create the event on behalf of another association.
   * When set, overrides the `:id` route param as the target association.
   */
  @IsOptional()
  @IsUUID()
  targetAssocId?: string;

  /**
   * `association` (default) or `neutral`: shown as "Campus" with no association. Only a BDE's event
   * may be neutral, and a neutral one has no co-organiser and no linked form
   * (`event-presentation.ts`).
   */
  @IsOptional()
  @IsEnum(AssociationCalendarEventPresentation)
  presentation?: AssociationCalendarEventPresentation;

  /**
   * An institution's reach (owner, 2026-11-13): `{ spaces: [{formation, campus}], public }`,
   * MANDATORY on an institution's event and refused on any other - judged, with its typed codes, by
   * `resolveInstitutionReachWrite`, the posts' own decision.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => InstitutionReachDto)
  reach?: InstitutionReachDto;

  /**
   * Makes the event a SERIES (owner, 2026-12-24): `{ weekdays: [1..7], intervalWeeks, until }`. Loosely
   * typed on purpose: the typed codes (`RECURRENCE_*`) come from `normaliseRecurrence`, which a
   * generic validation error would pre-empt. `startsAt` is the first session.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => RecurrenceRuleDto)
  recurrence?: RecurrenceRuleDto;

  /**
   * Associations ASKED to co-organise this event (D39): each gets a `coorganise` proposal and
   * co-organises only once its publishers accept it. The array bound (10) is only a transport
   * sanity limit: THE CAP IS `MAX_CO_ORGANISERS`, enforced by the service so the refusal is a typed
   * code (`CALENDAR_COORGANISER_CAP`) the form can name, not a generic validation error.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsUUID('all', { each: true })
  coOwnerIds?: string[];

  /** The organiser's setting "Inscription" (migration 250): `none`, `simple` or `form`. */
  @IsOptional()
  @IsIn(PARTICIPATION_MODES)
  participationMode?: ParticipationMode;

  /** The seat limit of "simple" mode, per session. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100000)
  participantLimit?: number;
}

/** What an owed event edit was written from (`assertEventEditBase`): only the fields it changes. */
export class EventEditBaseDto {
  @IsString()
  @IsOptional()
  @MaxLength(200)
  title?: string;

  @IsString()
  @IsOptional()
  @MaxLength(4000)
  description?: string | null;

  @IsDateString()
  @IsOptional()
  startsAt?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  endsAt?: string | null;

  @IsOptional()
  @IsEnum(AssociationCalendarEventKind)
  kind?: AssociationCalendarEventKind;
}

/** What an owed event delete was confirmed on (`assertEventDeleteBase`). */
export class EventDeleteBaseDto {
  @IsString()
  @MaxLength(200)
  title!: string;

  @IsString()
  @IsOptional()
  @MaxLength(4000)
  description?: string | null;

  @IsDateString()
  startsAt!: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  endsAt?: string | null;

  @IsOptional()
  @IsEnum(AssociationCalendarEventKind)
  kind?: AssociationCalendarEventKind;

  /** The registration marker the server served with the event (`registrationMarkers`); '' if none. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  marker: string = '';
}

/** Body of an owed (offline) event delete; a direct delete sends none. */
export class DeleteAssociationCalendarEventDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => EventDeleteBaseDto)
  base?: EventDeleteBaseDto;
}

export class UpdateAssociationCalendarEventDto {
  /** What an owed (offline) edit started from; an event no longer that is a 409 `EVENT_EDIT_STALE`. */
  @IsOptional()
  @ValidateNested()
  @Type(() => EventEditBaseDto)
  base?: EventEditBaseDto;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  title?: string;

  @IsString()
  @IsOptional()
  @MaxLength(4000)
  description?: string;

  @IsDateString()
  @IsOptional()
  startsAt?: string;

  @IsDateString()
  @IsOptional()
  endsAt?: string;

  /**
   * Visual kind: `event` (a card) or `break` (a full-day background band across the whole
   * school's calendar). Resending the value the entry already has is always allowed; CHANGING it
   * is refused for a caller who may not validate - see `assertMayDecideKind`.
   */
  @IsOptional()
  @IsEnum(AssociationCalendarEventKind)
  kind?: AssociationCalendarEventKind;

  @IsOptional()
  @ValidateIf((_, v) => typeof v === 'string' && v.length > 0)
  @IsUUID()
  linkedFormId?: string | null;

  /**
   * The series rule, replaced (an object) or removed (`null`, the event becomes a single one). A change
   * drops the exceptions (their keys name instants of the old rule) and sends a validated event back to
   * the queue, as any date move does.
   */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @ValidateNested()
  @Type(() => RecurrenceRuleDto)
  recurrence?: RecurrenceRuleDto | null;

  /**
   * The co-organisers the form now names (D39; cap in the service, see the create DTO): a new one is proposed, a pending one left
   * out is withdrawn, an accepted one left out is ended. Omit to leave them unchanged.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsUUID('all', { each: true })
  coOwnerIds?: string[];

  /**
   * An institution's reach, changed after filing or validation, both ways (owner, 2026-11-13): the
   * organiser side only. Absent leaves the stored reach alone; present replaces it, judged as at the
   * filing. The event does not go back to validation, and nobody is told again.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => InstitutionReachDto)
  reach?: InstitutionReachDto;

  /** Changes how the event is presented; the organiser side only. Omit to leave it unchanged. */
  @IsOptional()
  @IsEnum(AssociationCalendarEventPresentation)
  presentation?: AssociationCalendarEventPresentation;

  /** The organiser's "Inscription" (migration 250); absent leaves it unchanged (an older client). */
  @IsOptional()
  @IsIn(PARTICIPATION_MODES)
  participationMode?: ParticipationMode;

  /** The seat limit of "simple" mode; `null` removes it, absent leaves it unchanged. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(1)
  @Max(100000)
  participantLimit?: number | null;
}

/**
 * What the association changes in ONE session of a series, or from it on (owner, 2026-12-24). The
 * session is named in the URL by its `t<ms>` key. Cancelling the following sessions ends the series
 * the day before; every other combination is stored as an exception keyed by the original instant.
 */
export class SetCalendarOccurrenceDto {
  /** `one`: this session only. `following`: this session and every later one. */
  @IsIn(['one', 'following'])
  scope: 'one' | 'following';

  @IsOptional()
  @IsBoolean()
  cancelled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string;

  /** Wall-clock minutes the session moves by (negative = earlier), at most one week either way. */
  @IsOptional()
  @IsInt()
  shiftMinutes?: number;

  /** Wall-clock minutes the session lasts. */
  @IsOptional()
  @IsInt()
  durationMinutes?: number;
}

/** Optional reason provided by the BDE when rejecting a pending calendar event. */
export class RejectCalendarEventDto {
  @IsString()
  @IsOptional()
  @MaxLength(1000)
  reason?: string;
}

/** DTO for creating a boutique product. */
export class CreateProductDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;

  @IsString()
  @IsOptional()
  description?: string;

  /** Fixed price in cents; null if only custom amounts are allowed. */
  @IsInt()
  @Min(1)
  @IsOptional()
  amountCents?: number;

  @IsString()
  @IsOptional()
  @MaxLength(10)
  currency?: string;

  @IsIn(['membership', 'balance_topup', 'other'])
  type: 'membership' | 'balance_topup' | 'other';

  @IsString()
  @IsOptional()
  @MaxLength(100)
  grantedTagName?: string;

  @IsDateString()
  @IsOptional()
  tagExpiresAt?: string;

  /** Reserved to holders of the association's active cotisation tag. */
  @IsBoolean()
  @IsOptional()
  membersOnly?: boolean;

  /** Reduced price in cents for cotisants (defaults to `amountCents` when omitted). */
  @IsInt()
  @Min(1)
  @IsOptional()
  amountCentsMember?: number;

  /** Named cotisation tier (e.g. "avec-alcool"), suffixed onto the derived cotisation tag. */
  @IsString()
  @IsOptional()
  @MaxLength(100)
  variantKey?: string;

  /**
   * Membership only: derive a NEW named tier's `variantKey` from `name` on the server
   * (`variantKeyFromLabel`), unique among the association's tiers. The admin screen sends this
   * instead of a key, which no person types any more; refused alongside an explicit `variantKey`,
   * which older clients still send and which is still honoured.
   */
  @IsBoolean()
  @IsOptional()
  deriveVariantKey?: boolean;

  /** Ordinal rank of this tier for future "tier >= N" checks (WP-COT-8). */
  @IsInt()
  @IsOptional()
  variantLevel?: number;

  /** Sibling tier's tag that qualifies the buyer for `amountCentsMember` (tier upgrade pricing). */
  @IsString()
  @IsOptional()
  @MaxLength(100)
  memberPriceTag?: string;

  /** Arbitrary tag names gating purchase eligibility (buyer must hold ANY). Overrides `membersOnly`. */
  @IsArray()
  @ArrayMaxSize(REQUIRED_TAGS_MAX)
  @IsString({ each: true })
  @IsOptional()
  requiredTags?: string[];

  /**
   * The pricing grid, as an untyped document - `{ dimensions, cells }`.
   *
   * Structurally validated by `parsePriceMatrix`, not by nested decorators: a criterion's validity
   * depends on things a decorator cannot see (the association's own cotisation tiers), and a
   * `@ValidateNested` tree would still need that function, leaving two places to keep in step.
   *
   * Setting it makes the grid the ONLY pricing on this product: `amountCents`, `amountCentsMember`
   * and `memberPriceTag` stop deciding anything.
   */
  @IsOptional()
  priceMatrix?: unknown;

  @IsBoolean()
  @IsOptional()
  allowCustomAmount?: boolean;

  @IsInt()
  @Min(1)
  @IsOptional()
  customAmountMinCents?: number;

  @IsInt()
  @Min(1)
  @IsOptional()
  customAmountMaxCents?: number;

  /** Cercle webhook URL (balance_topup products). */
  @IsUrl()
  @IsOptional()
  webhookUrl?: string;

  /** HMAC-SHA256 secret for signing Cercle webhook payloads. */
  @IsString()
  @IsOptional()
  @MaxLength(200)
  webhookSecret?: string;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @IsInt()
  @Min(0)
  @IsOptional()
  sortOrder?: number;

  @IsBoolean()
  @IsOptional()
  allowRepeatPurchase?: boolean;

  @IsInt()
  @Min(1)
  @IsOptional()
  maxPurchasesPerUser?: number;

  @IsInt()
  @Min(1)
  @IsOptional()
  maxPurchasesTotal?: number;
}

/** DTO for partial updates to a boutique product. All fields optional. */
export class UpdateProductDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  @IsOptional()
  name?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsInt()
  @Min(1)
  @IsOptional()
  amountCents?: number | null;

  @IsString()
  @IsOptional()
  @MaxLength(10)
  currency?: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  grantedTagName?: string | null;

  @IsDateString()
  @IsOptional()
  tagExpiresAt?: string | null;

  /** Reserved to holders of the association's active cotisation tag. */
  @IsBoolean()
  @IsOptional()
  membersOnly?: boolean;

  /** Reduced price in cents for cotisants. Pass `null` to charge cotisants the same as everyone. */
  @IsInt()
  @Min(1)
  @IsOptional()
  amountCentsMember?: number | null;

  /** Named cotisation tier (e.g. "avec-alcool"), suffixed onto the derived cotisation tag. */
  @IsString()
  @IsOptional()
  @MaxLength(100)
  variantKey?: string | null;

  /** Ordinal rank of this tier for future "tier >= N" checks (WP-COT-8). */
  @IsInt()
  @IsOptional()
  variantLevel?: number | null;

  /** Sibling tier's tag that qualifies the buyer for `amountCentsMember` (tier upgrade pricing). */
  @IsString()
  @IsOptional()
  @MaxLength(100)
  memberPriceTag?: string | null;

  /** Arbitrary tag names gating purchase eligibility (buyer must hold ANY). Overrides `membersOnly`. */
  @IsArray()
  @ArrayMaxSize(REQUIRED_TAGS_MAX)
  @IsString({ each: true })
  @IsOptional()
  requiredTags?: string[] | null;

  /**
   * The pricing grid, as an untyped document - `{ dimensions, cells }`. Pass `null` to drop the
   * grid and go back to `amountCents` for everybody.
   *
   * Validated by `parsePriceMatrix`. While it is set, `amountCents`, `amountCentsMember` and
   * `memberPriceTag` decide nothing on this product.
   */
  @IsOptional()
  priceMatrix?: unknown;

  @IsBoolean()
  @IsOptional()
  allowCustomAmount?: boolean;

  @IsInt()
  @Min(1)
  @IsOptional()
  customAmountMinCents?: number | null;

  @IsInt()
  @Min(1)
  @IsOptional()
  customAmountMaxCents?: number | null;

  @IsUrl()
  @IsOptional()
  webhookUrl?: string | null;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  webhookSecret?: string | null;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @IsInt()
  @Min(0)
  @IsOptional()
  sortOrder?: number;

  @IsBoolean()
  @IsOptional()
  allowRepeatPurchase?: boolean;

  @IsInt()
  @Min(1)
  @IsOptional()
  maxPurchasesPerUser?: number | null;

  @IsInt()
  @Min(1)
  @IsOptional()
  maxPurchasesTotal?: number | null;

  /** Short decorative label shown as a pill on the card (e.g. "Nouveau", "-20%"). Pass null to clear it. */
  @IsString()
  @IsOptional()
  @MaxLength(30)
  badgeText?: string | null;
}

/** DTO for manually recording a product purchase (cash, retroactive, etc.). */
export class GrantProductPurchaseDto {
  @IsString()
  @IsNotEmpty()
  userId: string;

  /** Amount in cents; required when the product has no fixed price. */
  @IsInt()
  @Min(0)
  @IsOptional()
  amountCents?: number;
}

/**
 * DTO for closing a payment marked `paid_not_granted`: which outcome settled it
 * (`ProductsService.closePaidNotGranted`). Nothing else crosses: who closes it is the caller, and
 * when is the server's own clock.
 */
export class ClosePaidNotGrantedDto {
  @IsIn(PURCHASE_CLOSING_OUTCOMES)
  outcome: PurchaseClosingOutcome;

  /**
   * For `granted`, what the purchases list showed: true when it said the tier is already delivered
   * (`PurchaseListRow.delivered`, "nothing is granted"). The closing refuses
   * `409 PURCHASE_CLOSING_CHANGED` when that is no longer so, rather than grant under that promise.
   */
  @ValidateIf((o: ClosePaidNotGrantedDto) => o.outcome === 'granted')
  @IsBoolean()
  expectDelivered?: boolean;
}

/** DTO for manually granting a cotisation tag to a user. */
export class GrantTagDto {
  @IsString()
  @IsNotEmpty()
  userId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  tagName: string;

  @IsDateString()
  @IsOptional()
  expiresAt?: string;
}

/** Query params for GET :id/cotisants (roster search + offset pagination). */
export class ListCotisantsQueryDto {
  /** Case-insensitive substring match on first/last name. */
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;

  /** Capped at 200 by the service regardless of the value requested here. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

/** Body for manually adding a cotisant (grants one of the association's cotisation tiers). */
export class GrantCotisantDto {
  @IsString()
  @IsNotEmpty()
  userId: string;

  /**
   * Named tier to grant (e.g. "avec-alcool"); must match one of the association's active
   * membership products. Omit for a single-tier association, which grants the base tier.
   */
  @IsString()
  @IsOptional()
  @MaxLength(100)
  variantKey?: string | null;
}
