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
import { DataSource } from 'typeorm';
import { AssociationsService } from '../associations/associations.service';
import { noticeBioErased } from '../moderation/moderation-notice';
import { RouteParams } from '../common/route-params';
import { assertInternalSecret } from './internal-secret.util';

/** A `bio_erasures` row id: a UUID. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

  constructor(
    private readonly associations: AssociationsService,
    private readonly dataSource: DataSource
  ) {}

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

  /**
   * Tells a person a moderator ERASED their bio (decision 16 -> decision 14), asked by core-service
   * AFTER it committed the erasure. Idempotent on `erasureId` (the `bio_erasures` row id): a retry
   * writes nothing twice. `actorId` only resolves the PLACE that acted and is stored nowhere.
   * Answers `{ told }`: `told`, `already` or `skipped` (the person's category is off).
   */
  @Post('users/:userId/bio-erased')
  @HttpCode(200)
  async bioErased(
    @Headers('x-internal-secret') secret: string | undefined,
    @Param('userId') userId: string,
    @Body() body: { erasureId?: unknown; actorId?: unknown; actorRole?: unknown; reason?: unknown }
  ): Promise<{ told: 'told' | 'already' | 'skipped' }> {
    assertInternalSecret(secret);
    const erasureId = typeof body?.erasureId === 'string' ? body.erasureId.trim() : '';
    const actorRole = body?.actorRole;
    if (
      !UUID_RE.test(erasureId) ||
      (actorRole !== 'platform-admin' && actorRole !== 'bde-moderator')
    ) {
      this.logger.warn('[MODERATION_NOTICE] bio-erased refused: erasureId or actorRole malformed');
      throw new BadRequestException('erasureId (uuid) and actorRole are required');
    }
    const actorId = typeof body.actorId === 'string' ? body.actorId.trim().toLowerCase() : '';
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
    const told = await this.dataSource.transaction((manager) =>
      noticeBioErased(manager, {
        erasureId,
        targetUserId: userId.toLowerCase(),
        actorId,
        actedAs: actorRole === 'platform-admin' ? 'platform' : 'moderator',
        reason: reason || null,
      })
    );
    this.logger.log(`[MODERATION_NOTICE] bio-erased erasure=${erasureId.slice(0, 8)} -> ${told}`);
    return { told };
  }
}
