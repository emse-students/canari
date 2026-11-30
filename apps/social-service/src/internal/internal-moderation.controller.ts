import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Logger,
  Param,
  Post,
} from '@nestjs/common';
import { AssociationsService } from '../associations/associations.service';
import { RouteParams } from '../common/route-params';
import { assertInternalSecret } from './internal-secret.util';

/**
 * Whether a moderator moderates a person, asked by core-service (a moderator's erasure of a bio,
 * owner 2026-11-15, decision 16). core-service holds no association membership, so the predicate
 * stays HERE and is asked, never copied: `AssociationsService.assertModeratesUser` is the one the
 * mute reads too (`mayModerateUser`, `bdeModeratesUserSql`).
 *
 * Internal-only (`X-Internal-Secret`), like every route of this module. A refusal is the typed 403
 * the mute answers (`MODERATOR_REQUIRED`, `MODERATION_OUT_OF_SCOPE`,
 * `MODERATION_OUTSIDE_OWN_INSTITUTION`), forwarded by core-service untouched.
 */
@RouteParams({ userId: 'opaque' })
@Controller('internal/moderation')
export class InternalModerationController {
  private readonly logger = new Logger(InternalModerationController.name);

  constructor(private readonly associations: AssociationsService) {}

  /** `200 { allowed: true }` when `moderatorId` may moderate `userId`, else a typed 403. */
  @Post('users/:userId/may-moderate')
  @HttpCode(200)
  async mayModerateUser(
    @Headers('x-internal-secret') secret: string | undefined,
    @Param('userId') userId: string,
    @Body() body: { moderatorId?: unknown }
  ): Promise<{ allowed: true }> {
    assertInternalSecret(secret);
    const moderatorId = typeof body?.moderatorId === 'string' ? body.moderatorId.trim() : '';
    if (!moderatorId) {
      this.logger.warn('[MODERATION_SCOPE] refused: no moderatorId in the question');
      throw new BadRequestException('moderatorId is required');
    }
    // The ids are stored lowercase (`NginxAuthGuard`). The question is asked WITHOUT the admin override:
    // core-service answers the platform admin itself, so an admin id asked here is judged as a member.
    await this.associations.assertModeratesUser(moderatorId.toLowerCase(), userId.toLowerCase());
    this.logger.debug(
      `[MODERATION_SCOPE] moderator=${moderatorId.slice(0, 8)} moderates user=${userId.slice(0, 8)}`
    );
    return { allowed: true };
  }
}
