import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AdminQueueSeenBodyDto } from './admin-queue-bodies.dto';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { RouteParams } from '../common/route-params';
import {
  AdminQueuesService,
  MAX_SEEN_IDS,
  SEEN_QUEUE_KEYS,
  type AdminQueueCounts,
  type AdminQueueUnseen,
  type SeenQueueKey,
} from './admin-queues.service';
import { adminQueueRefusal } from '../common/admin-queue-refusal-codes';

/**
 * `GET /api/moderation/admin-queues`: the pending counts behind every admin badge (owner,
 * 2026-11-18). Under `/api/moderation` because that prefix already reaches this service.
 *
 * Open to every signed-in caller and answering only what the caller may act on
 * (`AdminQueuesService.queueStatus`): a member with no tier gets `{ counts: {} }` rather than a
 * 403, so the client asks one question whatever the reader holds and never learns the size of a
 * queue it cannot open. `X-Global-Admin` is the header nginx sets from the token, as on every admin
 * route of this service.
 *
 * `unseen` (owner, 2026-12-01) is the part of the agenda's and the reports' counts the caller has
 * never had listed: what the navigation bar's dot draws, while `counts` stays the whole queue.
 */
// `:queue` is a name checked against SEEN_QUEUE_KEYS by the handler, never an id.
@RouteParams({ queue: 'opaque' })
@Controller('moderation/admin-queues')
export class AdminQueuesController {
  constructor(private readonly queues: AdminQueuesService) {}

  @UseGuards(NginxAuthGuard)
  @Get()
  async counts(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ): Promise<{ counts: AdminQueueCounts; unseen: AdminQueueUnseen }> {
    return this.queues.queueStatus(userId, ga === 'true');
  }

  /**
   * `POST /api/moderation/admin-queues/:queue/seen` `{ ids }`: the page of the agenda or of the
   * reports drew these items, so they are no longer news for the caller. 403 for a queue the caller
   * cannot act on, 400 for any other queue name or a body without an id list.
   */
  @UseGuards(NginxAuthGuard)
  @Post(':queue/seen')
  @HttpCode(200)
  async seen(
    @Param('queue') queue: string,
    @Body() body: AdminQueueSeenBodyDto,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ): Promise<{ marked: number; counts: AdminQueueCounts; unseen: AdminQueueUnseen }> {
    if (!(SEEN_QUEUE_KEYS as readonly string[]).includes(queue)) {
      throw new BadRequestException(
        adminQueueRefusal('ADMIN_QUEUE_NO_SEEN_MARKER', `No seen marker for the queue "${queue}"`)
      );
    }
    const ids = body?.ids;
    if (
      !Array.isArray(ids) ||
      ids.length > MAX_SEEN_IDS ||
      ids.some((i) => typeof i !== 'string')
    ) {
      throw new BadRequestException(
        adminQueueRefusal(
          'ADMIN_QUEUE_IDS_INVALID',
          `"ids" must be a list of at most ${MAX_SEEN_IDS} ids`
        )
      );
    }
    return this.queues.markSeen(userId, ga === 'true', queue as SeenQueueKey, ids);
  }
}
