import { IsOptional } from 'class-validator';
import { BoundedArray, StrictBody } from '../common/loose-body';

/**
 * The request bodies of `notification-preferences.controller.ts`, read off `preferencesApi.ts`.
 * Every field is `@IsOptional()` only: the handler keeps its typed 400s. The category lists are
 * capped at the leaf budget, far above the number of categories.
 */

/** `PATCH mls/groups/:groupId/calls`. */
@StrictBody()
export class GroupCallsBodyDto {
  @IsOptional()
  allowed?: unknown;
}

/** `PATCH mls/groups/:groupId/notification-level`. */
@StrictBody()
export class GroupLevelBodyDto {
  @IsOptional()
  level?: unknown;
}

/** `PUT mls/notification-preferences`: the disabled categories, and the opt-in ones whose push is on. */
@StrictBody()
export class PutNotificationPreferencesBodyDto {
  @IsOptional()
  @BoundedArray(500)
  disabled?: unknown;
  @IsOptional()
  @BoundedArray(500)
  enabled?: unknown;
}
