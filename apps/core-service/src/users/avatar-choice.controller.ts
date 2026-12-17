import { Controller, Delete, Get, Headers, HttpCode, Post, Put, UseGuards } from '@nestjs/common';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { AvatarService } from './avatar.service';
import { AvatarChoiceStore } from './avatar-choice.store';

/**
 * THE MEMBER'S OWN "NO PHOTO" (owner, 2026-12-06; docs/wiki/services/core-service-avatars.md, "The avatar
 * choice"). Photos are chosen at MiGallery, whose own picker only the member can open: nothing here
 * lists a photo, so nobody's matches can be listed through Canari. Every route is `me/...` and reads
 * the member from the authenticated header; none takes a member id, and a spec fails if one does.
 */
@Controller('users')
@UseGuards(NginxAuthGuard)
export class AvatarChoiceController {
  constructor(
    private readonly store: AvatarChoiceStore,
    private readonly avatars: AvatarService
  ) {}

  /** `{ mode: 'none' }` when the member chose no photo, `{ mode: 'auto' }` otherwise. */
  @Get('me/avatar-choice')
  async view(@Headers('x-user-id') userId: string) {
    return { mode: (await this.store.noneAmong([userId])).has(userId) ? 'none' : 'auto' };
  }

  /** "Aucune photo": initials, and the gallery is not asked. */
  @Put('me/avatar-choice')
  async none(@Headers('x-user-id') userId: string) {
    await this.store.saveNone(userId);
    this.avatars.forgetCached(userId);
    return { mode: 'none' };
  }

  /** Back to MiGallery's own photo. */
  @Delete('me/avatar-choice')
  @HttpCode(200)
  async auto(@Headers('x-user-id') userId: string) {
    await this.store.clear(userId);
    this.avatars.forgetCached(userId);
    return { mode: 'auto' };
  }

  /**
   * The member came back from MiGallery's picker: their cached avatar is dropped so the next request
   * asks the gallery. An event the client reports, never a timer.
   */
  @Post('me/avatar-refresh')
  @HttpCode(204)
  refresh(@Headers('x-user-id') userId: string): void {
    this.avatars.forgetCached(userId);
  }
}
