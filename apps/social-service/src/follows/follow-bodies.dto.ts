import { IsOptional } from 'class-validator';
import { BoundedArray } from '../common/loose-body';

/**
 * Bodies of the follow routes that were typed inline, declared so the WAF leaf guard can MEASURE
 * them and the whitelist keeps what each handler reads (docs/wiki/infrastructure/request-body-ceiling.md).
 * Each handler keeps its typed 400; the decorators declare the properties and bound the array.
 */

/** The ids of a follow-status batch: the WAF ceiling, above the handler's own bound (100). */
export const FOLLOW_STATUS_BODY_IDS_MAX = 1000;

/** `{ level }`: the level of a bell. */
export class BellLevelBodyDto {
  @IsOptional()
  level?: unknown;
}

/** `{ userIds }`: the people a feed or search page asks the follow state of. */
export class FollowStatusesBodyDto {
  @BoundedArray(FOLLOW_STATUS_BODY_IDS_MAX)
  userIds?: unknown;
}

/** `{ kind, targetId }`: a dismissed suggestion. */
export class SuggestionDismissBodyDto {
  @IsOptional()
  kind?: unknown;

  @IsOptional()
  targetId?: unknown;
}
