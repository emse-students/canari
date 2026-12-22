import { Controller, Get, Headers, HttpCode, Logger, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { UserResourceThrottlerGuard } from '../common/guards/user-resource-throttler.guard';
import { GalleryInvitationService } from './gallery-invitation.service';

/**
 * The one-time invitation to turn on the MiGallery new-photos notice
 * (docs/wiki/migallery-notices.md, "The invitation"). Mounted under `/api/posts/notifications/` so it
 * rides the bell's existing nginx location: no new public route.
 */
@Controller('posts/notifications/gallery-invitation')
@UseGuards(NginxAuthGuard, UserResourceThrottlerGuard)
export class GalleryInvitationController {
  private readonly logger = new Logger(GalleryInvitationController.name);

  constructor(private readonly invitation: GalleryInvitationService) {}

  /** `{ invite: true }` while the card is owed to the caller, else `{ invite: false }`. */
  @Get()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async status(@Headers('x-user-id') userId: string): Promise<{ invite: boolean }> {
    this.logger.debug('[GALLERY_INVITE] GET status');
    return { invite: await this.invitation.shouldInvite(userId) };
  }

  /** The caller answered (accepted or dismissed): the card is never shown again. */
  @Post('answer')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async answer(@Headers('x-user-id') userId: string): Promise<{ ok: true }> {
    this.logger.debug('[GALLERY_INVITE] POST answer');
    await this.invitation.answer(userId);
    return { ok: true };
    return { ok: true };
  }
}
