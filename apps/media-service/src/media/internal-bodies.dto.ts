import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsOptional, ValidateNested } from 'class-validator';
import { LIVE_TRIM_MAX_NAMES } from './live-segments.service';

/**
 * The JSON bodies of the media service's internal and client routes, declared so the WAF guard
 * (`request-body-leaves.spec.ts`) can MEASURE them: the shared host refuses a body of more than 1000
 * JSON leaves with a 403 before any service sees it (docs/wiki/infrastructure/request-body-ceiling.md).
 *
 * Every field is `@IsOptional()` on purpose: the controller already checks the value and answers a
 * typed 400 with its own message, so the decorators here only (1) bound the arrays the guard counts
 * and (2) keep each property on the `whitelist: true` allowlist. A scalar carries `@IsOptional()`
 * alone, which declares it without changing what the handler accepts.
 */

/** Upper bound on the ids of one batch; matches the controller's own `RETENTION_CLASS_MAX_IDS`. */
export const MEDIA_IDS_MAX = 500;

/** `{ mediaIds }`: the body of every id-batch route (500 leaves). */
export class MediaIdsBodyDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MEDIA_IDS_MAX)
  mediaIds?: unknown[];
}

/** `{ mediaIds, ownerId }`: the citation and claim calls that prove an uploader. */
export class OwnedMediaIdsBodyDto extends MediaIdsBodyDto {
  @IsOptional()
  ownerId?: unknown;
}

/** `{ mediaIds, ownerId, spaceId }`: the calendar sheet claim. */
export class CalendarSheetClaimBodyDto extends OwnedMediaIdsBodyDto {
  @IsOptional()
  spaceId?: unknown;
}

/** `{ mediaIds, ownerId, spaceId, retentionClass }`: the poster claim. */
export class PosterClaimBodyDto extends CalendarSheetClaimBodyDto {
  @IsOptional()
  retentionClass?: unknown;
}

/** `{ mediaIds, retentionClass, onlyIfUnclassified }`: the retention class change. */
export class SetRetentionClassBodyDto extends MediaIdsBodyDto {
  @IsOptional()
  retentionClass?: unknown;

  @IsOptional()
  onlyIfUnclassified?: unknown;
}

/** `{ action, mediaIds, ownerId, holder, token, olderThanMs, limit }`: the citation pin route. */
export class CitationPinBodyDto extends OwnedMediaIdsBodyDto {
  @IsOptional()
  action?: unknown;

  @IsOptional()
  holder?: unknown;

  @IsOptional()
  token?: unknown;

  @IsOptional()
  olderThanMs?: unknown;

  @IsOptional()
  limit?: unknown;
}

/** `{ mediaIds, includeVault, token }`: the public asset delete. */
export class RemovePublicAssetsBodyDto extends MediaIdsBodyDto {
  @IsOptional()
  includeVault?: unknown;

  @IsOptional()
  token?: unknown;
}

/** `{ mediaIds, includeVault, token, action }`: the first half of the delete protocol. */
export class ReserveAssetDeletesBodyDto extends RemovePublicAssetsBodyDto {
  @IsOptional()
  action?: unknown;
}

/** One `{ mediaId, ownerId }` entry of a purge: two leaves. */
export class PurgeItemDto {
  @IsOptional()
  mediaId?: unknown;

  @IsOptional()
  ownerId?: unknown;
}

/** `{ items }`: the purges that name no reason. 500 items of two leaves is exactly 1000. */
export class PurgeItemsBodyDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MEDIA_IDS_MAX)
  @ValidateNested({ each: true })
  @Type(() => PurgeItemDto)
  items?: PurgeItemDto[];
}

/**
 * Items of one reel purge: ONE FEWER than the others, because `reason` is a leaf too and 500 items
 * plus the reason is 1001, which the WAF refuses (the caller batches at the same number).
 */
export const REEL_PURGE_ITEMS_MAX = MEDIA_IDS_MAX - 1;

/** `{ items, reason }`: the reel purge. */
export class PurgeReelsBodyDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(REEL_PURGE_ITEMS_MAX)
  @ValidateNested({ each: true })
  @Type(() => PurgeItemDto)
  items?: PurgeItemDto[];

  @IsOptional()
  reason?: unknown;
}

/** `{ liveId }`: one live's purge. */
export class LiveIdBodyDto {
  @IsOptional()
  liveId?: unknown;
}

/** `{ liveId, names }`: a running live's trim. */
export class DeleteLiveSegmentsBodyDto extends LiveIdBodyDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LIVE_TRIM_MAX_NAMES)
  names?: unknown[];
}

/** `{ apply }`: the orphan reclaim. */
export class ReclaimOrphansBodyDto {
  @IsOptional()
  apply?: unknown;
}

/** `{ retentionClass }`: the class hint of a client upload completion. */
export class RetentionClassBodyDto {
  @IsOptional()
  retentionClass?: unknown;
}

/** `{ retentionClass, totalBytes }`: the opening of a chunked upload. */
export class InitChunkedUploadBodyDto extends RetentionClassBodyDto {
  @IsOptional()
  totalBytes?: unknown;
}

/**
 * `{ retentionClass, totalBytes, partBytes, header, encoding }`: the opening of a streamed upload
 * session. `header` is the 20 public header bytes as a hex string, a scalar the service parses.
 */
export class InitUploadSessionBodyDto extends InitChunkedUploadBodyDto {
  @IsOptional()
  partBytes?: unknown;

  @IsOptional()
  header?: unknown;

  @IsOptional()
  encoding?: unknown;

  /** `true` asks for an upload ticket (`upload-ticket.ts`). */
  @IsOptional()
  ticket?: unknown;
}

/** `{ chatReelDays, idleFileDays, mediaTombstoneDays }`: the retention durations social-service hands over. */
export class RetentionChangedBodyDto {
  @IsOptional()
  chatReelDays?: unknown;

  @IsOptional()
  idleFileDays?: unknown;

  @IsOptional()
  mediaTombstoneDays?: unknown;
}

/** `{ ownerId }`: the uploader a form file is stored for (a multipart text field). */
export class OwnerIdBodyDto {
  @IsOptional()
  ownerId?: unknown;
}

/** `{ size }`: the bound a public image is resized to (a multipart text field). */
export class PublicImageSizeBodyDto {
  @IsOptional()
  size?: unknown;
}
