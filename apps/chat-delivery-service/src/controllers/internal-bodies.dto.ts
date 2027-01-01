import { IsOptional } from 'class-validator';
import { BoundedArray, BoundedString, StrictBody } from '../common/loose-body';
import { MAX_PRESENCE_AUDIENCE_USERS } from '../utils/presence-audience';

/**
 * The request bodies of `internal.controller.ts` that were inline types. These routes sit behind
 * the internal secret and are called by sibling services only (social-service `push.service.ts`,
 * `channel.service.ts`, `distribution-group.client.ts`, `unclassified-media-pass.service.ts`; the
 * gateway's `audience.rs`). Every field is `@IsOptional()` only: the handler keeps its typed 400s.
 */

/**
 * `POST internal/push/notify`. `data` and `inline` are string maps whose keys are the push's own
 * wire fields (the callers set them); the route is internal and never crosses the host WAF.
 */
@StrictBody()
export class NotifyUserBodyDto {
  @IsOptional()
  userId!: string;
  @IsOptional()
  title!: string;
  @IsOptional()
  body!: string;
  @IsOptional()
  data?: Record<string, string>;
  @IsOptional()
  inline?: Record<string, string>;
}

/** `POST internal/presence/shared-conversations`: the viewer and the users to test (at most 999). */
@StrictBody()
export class PresenceAudienceBodyDto {
  @IsOptional()
  viewerId?: unknown;
  @IsOptional()
  @BoundedArray(MAX_PRESENCE_AUDIENCE_USERS)
  userIds?: unknown;
}

/**
 * `POST internal/mls/revoked-leaves-lists`: the key groups whose revocation listing is asked, at
 * most {@link MAX_REVOKED_LEAVES_LISTS_GROUPS} (social-service's `COMMUNITY_BOOT_READS_MAX`).
 */
export const MAX_REVOKED_LEAVES_LISTS_GROUPS = 50;

@StrictBody()
export class RevokedLeavesListsBodyDto {
  @IsOptional()
  @BoundedArray(MAX_REVOKED_LEAVES_LISTS_GROUPS)
  groupIds?: unknown;
  /**
   * The user the listing is for. Each group is answered only when this user is admitted to it, as
   * the member route does (`assertCallerActsOnGroup`): a group the user holds no active device row
   * in carries no `held`, and the client asks the member route, which refuses it.
   */
  @IsOptional()
  userId?: unknown;
}

/** `POST internal/mls/distribution-groups`: the scope kind and its id. */
@StrictBody()
export class CreateDistributionGroupBodyDto {
  @IsOptional()
  scope?: string;
  @IsOptional()
  scopeId?: string;
}

/** `POST internal/mls/distribution-groups/:scope/:scopeId/group-info`: an opaque GroupInfo and its publisher. */
@StrictBody()
export class PublishDistributionGroupInfoBodyDto {
  @IsOptional()
  @BoundedString(5_000_000)
  groupInfo?: string;
  @IsOptional()
  baseEpoch?: number;
  @IsOptional()
  userId?: string;
  @IsOptional()
  deviceId?: string;
}

/** `POST internal/media-references`: at most 500 media ids (the handler's bound). */
@StrictBody()
export class MediaReferencesBodyDto {
  @IsOptional()
  @BoundedArray(500)
  ids?: unknown;
}
