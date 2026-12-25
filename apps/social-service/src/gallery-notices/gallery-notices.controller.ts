import { Body, Controller, Headers, HttpCode, Logger, Post, UseGuards } from '@nestjs/common';
import { GalleryNoticeBodyDto } from './gallery-notice-bodies.dto';
import { Throttle } from '@nestjs/throttler';
import { ClientIpThrottlerGuard } from '../common/guards/client-ip-throttler.guard';
import { assertGalleryNoticeKey } from './gallery-notice-key';
import { parseGalleryNoticeBody } from './gallery-notice-body';
import { GalleryNoticesService, type GalleryNoticeOutcome } from './gallery-notices.service';

/**
 * `POST /api/external/gallery/notices`: MiGallery tells Canari that people have new photos of them
 * (docs/wiki/migallery-notices.md). Reached through ONE exact-path nginx location (the rest of
 * `/api/external` goes to core-service); no session, only `x-api-key`.
 *
 * The status classes are MiGallery's contract: 2xx delivered (a seen key is a 200 too), 5xx and
 * 408/409/429 retried with the same key, 401/403/404/405 sending blocked without loss (wrong or
 * missing key, or no key configured here), any other 4xx drops the batch for good (invalid body).
 * The body is read as `unknown` and checked by hand: the contract refuses an EXTRA field, which the
 * global whitelisting pipe would silently strip instead.
 */
@Controller('external/gallery')
@UseGuards(ClientIpThrottlerGuard)
export class GalleryNoticesController {
  private readonly logger = new Logger(GalleryNoticesController.name);

  constructor(private readonly notices: GalleryNoticesService) {}

  @Post('notices')
  @HttpCode(200)
  // A caller that keeps failing the key is throttled (429, which MiGallery retries); a real
  // sender makes a handful of requests an hour.
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async receive(
    @Headers('x-api-key') apiKey: string | string[] | undefined,
    @Body() body: GalleryNoticeBodyDto
  ): Promise<GalleryNoticeOutcome> {
    this.logger.debug('[GALLERY_NOTICE] request received');
    assertGalleryNoticeKey(apiKey);
    const batch = parseGalleryNoticeBody(body);
    return this.notices.accept(batch);
  }
}
