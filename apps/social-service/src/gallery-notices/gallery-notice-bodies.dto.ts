import { BadRequestException } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsOptional, ValidateIf, ValidateNested } from 'class-validator';
import { NoStrayKeys } from '../common/loose-body';

/**
 * The body of `POST /api/external/gallery/notices`, declared so the WAF leaf guard can MEASURE it.
 * The contract is STRICT (`parseGalleryNoticeBody`: exactly these keys, MiGallery drops a batch on
 * any other 4xx), so a stray key is refused by `NoStrayKeys` with the same 400 and never dropped by
 * the whitelist; every value is still checked by the parser.
 */

/** Recipients a body may carry: 2 other leaves + 3 per recipient stay at or under 1000. */
export const GALLERY_NOTICE_BODY_RECIPIENTS_MAX = 332;

const strayKey = () =>
  new BadRequestException('the body holds exactly idempotencyKey, kind and recipients');
const strayRecipientKey = () =>
  new BadRequestException('a recipient holds exactly sub, newPhotos and toConfirm');

/** One recipient: three leaves. */
export class GalleryNoticeRecipientBodyDto {
  @NoStrayKeys(['sub', 'newPhotos', 'toConfirm'], strayRecipientKey)
  @IsOptional()
  sub?: unknown;

  @IsOptional()
  newPhotos?: unknown;

  @IsOptional()
  toConfirm?: unknown;
}

/** `{ idempotencyKey, kind, recipients }`. */
export class GalleryNoticeBodyDto {
  @NoStrayKeys(['idempotencyKey', 'kind', 'recipients'], strayKey)
  @IsOptional()
  idempotencyKey?: unknown;

  @IsOptional()
  kind?: unknown;

  @ValidateIf((_o, v) => Array.isArray(v))
  @ArrayMaxSize(GALLERY_NOTICE_BODY_RECIPIENTS_MAX)
  @ValidateNested({ each: true })
  @Type(() => GalleryNoticeRecipientBodyDto)
  recipients?: GalleryNoticeRecipientBodyDto[];
}
