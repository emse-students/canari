import { Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import * as crypto from 'crypto';

const logger = new Logger('GalleryNoticeKey');

/**
 * THE ONE CREDENTIAL MIGALLERY PRESENTS TO THIS ROUTE: `x-api-key`, matched against
 * `MIGALLERY_NOTICE_KEY` (MiGallery's `CANARI_NOTICE_KEY`). Its own key, never the shared
 * `EXTERNAL_API_KEY`: rotating or leaking one grants nothing on the other routes. Read at each call,
 * so a rotated key needs no restart.
 *
 * THE TWO REFUSALS ARE DISTINCT ON PURPOSE, and both are the "sending is BLOCKED without loss"
 * answers of MiGallery (401/403/404/405 park the batch, nothing is dropped):
 * - **404 when no key is configured here.** The route is ABSENT on an estate that has not switched
 *   the notice on (dev, local, production before the owner's go), so it answers exactly what an
 *   absent route answers, and tells a prober nothing about a key.
 * - **401 when a key is configured and the caller's is missing or wrong.**
 *
 * Constant time: both sides are hashed to 32 bytes first, so neither the comparison nor the length
 * of the secret leaks through timing.
 *
 * @throws NotFoundException when `MIGALLERY_NOTICE_KEY` is unset or empty
 * @throws UnauthorizedException unless `key` matches
 */
export function assertGalleryNoticeKey(key: string | string[] | undefined): void {
  const configured = process.env.MIGALLERY_NOTICE_KEY ?? '';
  if (configured.length === 0) {
    logger.warn('[GALLERY_NOTICE] refused: MIGALLERY_NOTICE_KEY is not configured (answered 404)');
    throw new NotFoundException();
  }
  const presented = typeof key === 'string' ? key : '';
  const digest = (value: string) => crypto.createHash('sha256').update(value).digest();
  const ok = crypto.timingSafeEqual(digest(configured), digest(presented));
  if (!ok || presented.length === 0) {
    logger.warn(
      `[GALLERY_NOTICE] refused: ${presented.length === 0 ? 'no key presented' : 'wrong key'} (answered 401)`
    );
    throw new UnauthorizedException();
  }
}
