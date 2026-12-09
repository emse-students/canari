import { BadRequestException, Body, Controller, Headers, Logger, Post } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { assertInternalSecret } from './internal-secret.util';
import { claimMediaReferences, queueMediaDeletes } from './media-delete-outbox';
import { UnclassifiedMediaPass, type PassSummary } from './unclassified-media-pass.service';

/** `MEDIA_CLASSIFY_APPLY=1`: the classification pass may write classes. Anything else: dry run only. */
export const classifyApplyOn = (): boolean => process.env.MEDIA_CLASSIFY_APPLY === '1';

/**
 * `POST /api/internal/media/classify-unclassified` - the one-off classification pass (register C6).
 * Internal-only like its neighbours (nginx routes no `/api/internal/` path), `X-Internal-Secret`
 * checked all the same. DRY-RUN BY DEFAULT: only `{"apply": true}` writes, and only while the
 * `MEDIA_CLASSIFY_APPLY=1` switch is on (off on both estates until a dry-run report has been read,
 * like the other media switches): with it off an `apply` request is run as a dry run and says so.
 */
@Controller('internal/media')
export class UnclassifiedMediaPassController {
  private readonly logger = new Logger(UnclassifiedMediaPassController.name);

  constructor(
    private readonly pass: UnclassifiedMediaPass,
    @InjectDataSource() private readonly db: DataSource
  ) {}

  @Post('classify-unclassified')
  async classify(
    @Body() body: { apply?: unknown; scope?: unknown } | undefined,
    @Headers('x-internal-secret') secret: string | undefined
  ): Promise<PassSummary> {
    assertInternalSecret(secret);
    const asked = body?.apply === true;
    const apply = asked && classifyApplyOn();
    const scope = body?.scope === 'all' ? 'all' : 'recreated';
    if (asked && !apply) {
      this.logger.warn(
        '[MEDIA-CLASS] apply asked but MEDIA_CLASSIFY_APPLY is not 1: running as a dry run'
      );
    }
    this.logger.log(`[MEDIA-CLASS] requested, ${apply ? 'apply' : 'dry-run'}, scope ${scope}`);
    return this.pass.run(apply, Date.now(), scope);
  }

  /**
   * `POST /api/internal/media/claim-references` - another service is about to store these media ids
   * in a row of its own (chat-delivery: a group picture). Takes the per-id lock the delete drain
   * takes (waiting for a delete in progress on that very id) and un-queues the ids, then answers;
   * the caller checks that the object still exists AFTER this answer and writes only then. A drain
   * that deleted first leaves the object gone (the caller's check refuses); one that comes later
   * finds no row to act on. Sole consumer: chat-delivery.
   */
  @Post('claim-references')
  async claimReferences(
    @Body() body: { mediaIds?: unknown } | undefined,
    @Headers('x-internal-secret') secret: string | undefined
  ): Promise<{ claimed: number }> {
    assertInternalSecret(secret);
    const ids = body?.mediaIds;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 50) {
      throw new BadRequestException('mediaIds must hold 1 to 50 ids');
    }
    this.logger.log(`[MEDIA_OUTBOX] claim-references asked for ${ids.length} id(s)`);
    const claimed = await this.db.transaction((tx) =>
      claimMediaReferences(
        tx,
        this.logger,
        ids.filter((i): i is string => typeof i === 'string')
      )
    );
    return { claimed: claimed.length };
  }

  /**
   * `POST /api/internal/media/queue-delete` - another service says an image is no longer used.
   * QUEUE ONLY: it writes rows of the delete outbox and deletes nothing. Whether the object goes is
   * the drain's decision, from the references it reads itself (every table here plus the group
   * pictures), never from the caller's word. Sole consumer: chat-delivery, for a replaced group
   * picture.
   */
  @Post('queue-delete')
  async queueDelete(
    @Body() body: { mediaIds?: unknown; reason?: unknown } | undefined,
    @Headers('x-internal-secret') secret: string | undefined
  ): Promise<{ queued: number }> {
    assertInternalSecret(secret);
    const ids = body?.mediaIds;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 50) {
      throw new BadRequestException('mediaIds must hold 1 to 50 ids');
    }
    const reason =
      typeof body?.reason === 'string' ? body.reason.slice(0, 80) : 'queued by a peer service';
    this.logger.log(`[MEDIA_OUTBOX] queue-delete asked for ${ids.length} id(s): ${reason}`);
    const queued = await queueMediaDeletes(
      this.db,
      this.logger,
      ids.filter((i): i is string => typeof i === 'string'),
      reason
    );
    return { queued };
  }
}
