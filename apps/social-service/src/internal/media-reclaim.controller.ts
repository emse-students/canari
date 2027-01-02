import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Headers,
  Logger,
  Post,
} from '@nestjs/common';
import { assertInternalSecret } from './internal-secret.util';
import {
  MediaDeleteOutbox,
  outboxApplyOn,
  reclaimApplyOn,
  type DrainSummary,
  type ReclaimSummary,
} from './media-delete-outbox';
import { internalAreaRefusal } from '../common/internal-refusal-codes';
import { RunMediaJobBodyDto } from './internal-bodies.dto';

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * THE TWO DELETE JOBS ON DEMAND, so a dry run is read the moment it is wanted and not at the next
 * cron. Internal-only (nginx routes no `/api/internal/` path), `X-Internal-Secret` checked.
 * DRY-RUN BY DEFAULT: only `{"apply": true}` writes, and only while the job's own switch is `1`;
 * a manual call never gets around the switch. Each answers the report of the run, and answers 409
 * while the same job is already running.
 */
@Controller('internal/media')
export class MediaReclaimController {
  private readonly logger = new Logger(MediaReclaimController.name);

  constructor(private readonly outbox: MediaDeleteOutbox) {}

  /**
   * One drain of the delete outbox (`MEDIA_DELETE_OUTBOX_APPLY`). A dry run reads the page after
   * `after` (absent: from the top) and answers `next`, a cursor of the caller's own.
   */
  @Post('drain-outbox')
  async drain(
    @Body() body: RunMediaJobBodyDto | undefined,
    @Headers('x-internal-secret') secret: string | undefined
  ): Promise<DrainSummary> {
    assertInternalSecret(secret);
    const apply = this.applyAsked('drain-outbox', body, outboxApplyOn());
    return this.ran(await this.outbox.drainNow(apply, this.cursor(body?.after)));
  }

  /** One public-image reclaim (`MEDIA_RECLAIM_APPLY`): an apply QUEUES, the drain deletes. */
  @Post('reclaim-public-images')
  async reclaim(
    @Body() body: RunMediaJobBodyDto | undefined,
    @Headers('x-internal-secret') secret: string | undefined
  ): Promise<ReclaimSummary> {
    assertInternalSecret(secret);
    const apply = this.applyAsked('reclaim-public-images', body, reclaimApplyOn());
    return this.ran(await this.outbox.reclaimNow(apply));
  }

  private cursor(after: unknown): string | null {
    if (after === undefined || after === null) return null;
    if (typeof after !== 'string' || !UUID_SHAPE.test(after)) {
      this.logger.warn('[MEDIA_JOB] refused: `after` is not a media id');
      throw new BadRequestException(internalAreaRefusal('MEDIA_CURSOR_INVALID'));
    }
    return after.toLowerCase();
  }

  private applyAsked(job: string, body: RunMediaJobBodyDto | undefined, on: boolean): boolean {
    const asked = body?.apply === true;
    if (asked && !on) {
      this.logger.warn(
        `[MEDIA_JOB] ${job}: apply asked but its switch is not 1: running as a dry run`
      );
    }
    this.logger.log(`[MEDIA_JOB] ${job} requested, ${asked && on ? 'apply' : 'dry-run'}`);
    return asked && on;
  }

  private ran<T>(report: T | null): T {
    if (report === null) {
      this.logger.warn('[MEDIA_JOB] refused: the same job is already running');
      throw new ConflictException(internalAreaRefusal('MEDIA_JOB_RUNNING'));
    }
    return report;
  }
}
