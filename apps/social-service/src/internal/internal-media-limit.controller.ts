import { Controller, Get, Headers, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { assertInternalSecret } from './internal-secret.util';
import { readMediaMaxMb } from '../common/media-limit';

/**
 * The upload ceiling, relayed to media-service (`GET /api/internal/media-limit`).
 *
 * media-service enforces `platform_config.media_max_mb` on every upload and publishes it at
 * `GET /api/media/limits`, but has no database: it asks here, as it asks `internal/lives/mode` for
 * the lives switch. Internal-only: nginx routes no `/api/internal/` path to social-service, and the
 * route checks `X-Internal-Secret` all the same.
 */
@Controller('internal/media-limit')
export class InternalMediaLimitController {
  private readonly logger = new Logger(InternalMediaLimitController.name);

  /** The value last answered: logged when it CHANGES, never once per request. */
  private lastRelayed: number | undefined;

  constructor(@InjectDataSource() private readonly db: DataSource) {}

  @Get()
  async limit(
    @Headers('x-internal-secret') secret: string | undefined
  ): Promise<{ maxMb: number }> {
    assertInternalSecret(secret);
    const maxMb = await readMediaMaxMb(this.db.manager, this.logger);
    if (maxMb !== this.lastRelayed) {
      this.logger.log(
        `[MEDIA_LIMIT] upload ceiling relayed to media-service: ${maxMb} MB (${this.lastRelayed ? `previously ${this.lastRelayed}` : 'first answer since boot'})`
      );
      this.lastRelayed = maxMb;
    }
    return { maxMb };
  }
}
