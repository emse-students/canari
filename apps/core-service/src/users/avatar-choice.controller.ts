import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { RouteParams } from '../common/route-params';
import { AvatarChoiceService, parseAvatarChoice } from './avatar-choice.service';

/**
 * THE MEMBER'S OWN CHOICE OF PROFILE PHOTO (owner, 2026-12-06; docs/wiki/services/core-service.md,
 * "The avatar choice"). Every route is `me/...` and reads the signed-in member's id from the
 * authenticated header: NO route takes a member id, a query id or a body id, so a member can neither
 * list nor change anybody else's candidates. The candidates are faces: they are shown to the member
 * themself and to nobody else.
 *
 * Declared before the `:id` routes of `UsersController` (this controller is first in the module).
 */
@RouteParams({ assetId: 'opaque' })
@Controller('users')
@UseGuards(NginxAuthGuard)
export class AvatarChoiceController {
  constructor(private readonly choices: AvatarChoiceService) {}

  /** Where the member stands: `auto`, `none`, or `photo` (with the square, and whether it lapsed). */
  @Get('me/avatar-choice')
  view(@Headers('x-user-id') userId: string) {
    return this.choices.view(userId);
  }

  /** The member's own matched MiGallery photos, each with their face as fractions of the image. */
  @Get('me/avatar-candidates')
  candidates(@Headers('x-user-id') userId: string) {
    return this.choices.candidates(userId);
  }

  /** One candidate's picture (`size=thumbnail|preview`), for the grid and the crop. Never cached by anyone. */
  @Get('me/avatar-candidates/:assetId/image')
  async candidateImage(
    @Headers('x-user-id') userId: string,
    @Param('assetId') assetId: string,
    @Query('size') size: string | undefined,
    @Res() res: Response
  ) {
    const image = await this.choices.candidateImage(
      userId,
      assetId,
      size === 'preview' ? 'preview' : 'thumbnail'
    );
    res.set({ 'Content-Type': image.contentType, 'Cache-Control': 'private, no-store' });
    res.send(image.body);
  }

  /** `{ mode: 'none' }`, or `{ mode: 'photo', assetId, crop: { x, y, s } }`. */
  @Put('me/avatar-choice')
  choose(@Headers('x-user-id') userId: string, @Body() body: unknown) {
    return this.choices.choose(userId, parseAvatarChoice(body));
  }

  /** Back to the automatic photo. */
  @Delete('me/avatar-choice')
  @HttpCode(200)
  reset(@Headers('x-user-id') userId: string) {
    return this.choices.reset(userId);
  }
}
