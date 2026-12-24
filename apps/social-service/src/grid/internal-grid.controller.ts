import { Controller, Headers, HttpCode, Logger, Post } from '@nestjs/common';
import { assertInternalSecret } from '../internal/internal-secret.util';
import { GridService } from './grid.service';

/**
 * THE DEPLOY'S WAY TO PUSH THE GRID INTO MICONNECT, once MiConnect is ready for it (WP-D1b, owner
 * 2026-12-24). The start-up push of {@link GridService.onApplicationBootstrap} runs BEFORE the release
 * applies MiConnect's blueprints on a first deploy (the write flow does not exist yet, the push 404s), so
 * `serve-prod.yml` calls this route right after "Apply MiConnect's blueprints" and then compares the
 * stored copy with the public grid (`campus-grid-drift.sh`), failing before `prod-released` moves.
 * Gated on INTERNAL_SECRET, like every server-to-server route; idempotent; answers the typed 502
 * ({@link GridService.republish}) when MiConnect still does not take the grid. Called from inside the
 * social container (`infrastructure/deploy/publish-campus-grid.sh`).
 */
@Controller('internal/grid')
export class InternalGridController {
  private readonly logger = new Logger(InternalGridController.name);

  constructor(private readonly service: GridService) {}

  @Post('publish')
  @HttpCode(204)
  async publish(@Headers('x-internal-secret') secret?: string): Promise<void> {
    assertInternalSecret(secret);
    this.logger.log('[grid] publish asked by the deploy');
    await this.service.republish('deploy');
  }
}
