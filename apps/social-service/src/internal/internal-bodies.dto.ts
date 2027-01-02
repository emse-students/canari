import { IsOptional } from 'class-validator';
import { BoundedArray, NestedIfObject } from '../common/loose-body';

/**
 * The JSON bodies of the internal routes that were typed inline (`{ userId?: unknown }`), declared
 * so the WAF leaf guard (`request-body-leaves.spec.ts`) can MEASURE them and the global
 * `ValidationPipe` whitelist keeps exactly the fields a handler reads
 * (docs/wiki/infrastructure/request-body-ceiling.md).
 *
 * Every field is `@IsOptional()` on purpose: each controller already checks the value and answers a
 * typed 400 with its own refusal code, so the decorators only bound the arrays the guard counts and
 * declare the properties, without changing what a handler accepts.
 */

/** The WAF ceiling, above the controller's own `MAX_FOUND` (200) so its typed refusal stays the answer. */
export const ALUMNI_DUPLICATES_MAX = 1000;

/** The WAF ceiling less the `reason` leaf, above the controller's own bound (50) so its typed refusal stays the answer. */
export const QUEUE_DELETE_MEDIA_IDS_MAX = 999;

/** `{ duplicateUuids }`: the alumni queue's "found" notice. */
export class AlumniDuplicatesFoundBodyDto {
  @BoundedArray(ALUMNI_DUPLICATES_MAX)
  duplicateUuids?: unknown;
}

/** `{ userId, at }`: chat-delivery's cross-device read push. */
export class ChannelReadBodyDto {
  /** Whose read mark moves. chat-delivery has proven the caller holds this account's push secret. */
  @IsOptional()
  userId?: string;

  /** The newest message the reader acknowledged: its server `createdAt`, epoch ms. */
  @IsOptional()
  at?: number;
}

/** `{ userId }`: the single-account questions (is this person a reader, ...). */
export class UserIdBodyDto {
  @IsOptional()
  userId?: unknown;
}

/** `{ kind, scopeId, userId }`: is the committer entitled to a key-distribution group. */
export class DistributionEntitlementBodyDto {
  /** Which kind of scope owns the group: a community, or a private salon. */
  @IsOptional()
  kind?: 'workspace' | 'channel';

  /** The workspace or channel id. */
  @IsOptional()
  scopeId?: string;

  /** The authenticated committer chat-delivery is about to accept. */
  @IsOptional()
  userId?: string;
}

/** `{ groupId, userId, departure }`: the outcome of a recorded departure. */
export class DepartureOutcomeBodyDto {
  @IsOptional()
  groupId?: unknown;

  @IsOptional()
  userId?: unknown;

  @IsOptional()
  departure?: unknown;
}

/** `{ moderatorId }`: may this moderator act on the person in the path. */
export class MayModerateBodyDto {
  @IsOptional()
  moderatorId?: unknown;
}

/** The place a moderation act happened in: two leaves. */
export class ActingPlaceBodyDto {
  @IsOptional()
  kind?: unknown;

  @IsOptional()
  name?: unknown;
}

/** `{ erasureId, place, reason }`: the notice that a moderator erased a bio. */
export class BioErasedBodyDto {
  @IsOptional()
  erasureId?: unknown;

  @NestedIfObject(ActingPlaceBodyDto)
  place?: ActingPlaceBodyDto | null;

  @IsOptional()
  reason?: unknown;
}

/** `{ apply, after }`: a media delete job run on demand (`after`: the drain's dry-run cursor). */
export class RunMediaJobBodyDto {
  @IsOptional()
  apply?: unknown;

  @IsOptional()
  after?: unknown;
}

/** `{ apply, scope }`: the unclassified-media pass. */
export class ClassifyUnclassifiedBodyDto {
  @IsOptional()
  apply?: unknown;

  @IsOptional()
  scope?: unknown;
}

/** `{ mediaIds, reason }`: a peer service says images are no longer used. */
export class QueueMediaDeleteBodyDto {
  @BoundedArray(QUEUE_DELETE_MEDIA_IDS_MAX)
  mediaIds?: unknown[];

  @IsOptional()
  reason?: unknown;
}

/** `{ vendorToken }`: the Lydia lookups keyed by an association's vendor token. */
export class VendorTokenBodyDto {
  @IsOptional()
  vendorToken?: unknown;
}

/** `{ vendorToken, requestId }`: Lydia's provider-confirm trigger. */
export class ProviderConfirmBodyDto extends VendorTokenBodyDto {
  @IsOptional()
  requestId?: unknown;
}

/** `{ requestId, sessionId, vendorToken }`: cancels a pending submission whose request closed. */
export class CancelPendingBodyDto extends VendorTokenBodyDto {
  @IsOptional()
  requestId?: string;

  @IsOptional()
  sessionId?: string;
}

/** The ids a presence audience question may carry: the ceiling less `viewerId`; the util keeps its own bound. */
export const PRESENCE_AUDIENCE_BODY_IDS_MAX = 999;

/** `{ viewerId, userIds }`: which of these people share a community with the viewer. */
export class PresenceAudienceBodyDto {
  @IsOptional()
  viewerId?: unknown;

  @BoundedArray(PRESENCE_AUDIENCE_BODY_IDS_MAX)
  userIds?: unknown;
}
