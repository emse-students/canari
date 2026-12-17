import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { RedisService } from '../common/redis/redis.service';
import { liveListAudienceSql } from './live-announcer';
import { short } from './live-log';

/**
 * The frame the feed's LIVE card refetches `GET /api/lives` on (`frontend/src/lib/live/liveListSignal.ts`).
 * It carries NOTHING: the list is read afterwards under the reader's own watch rule, so the frame
 * names no live, no broadcaster and no title.
 */
export const LIVE_LIST_CHANGED_EVENT = 'live.list.changed';

/** Accounts per published frame: the gateway matches each id against its connections, so a bounded batch. */
export const LIVE_LIST_FRAME_BATCH = 500;

const logger = new Logger('LiveListSignal');

/**
 * A live went on air (its first segment is stored): every account whose list may now carry it gets one
 * content-free `live.list.changed` frame over the socket the app already holds
 * (`RedisService.publishChannelEvent`), and reads the list. THE FEED CARD IS TOLD, NOT POLLING: with
 * nothing on air a quiet account asks nothing (owner web log 1.8.3: 307 asks of a list that never
 * changed in two days). The end of a live is NOT signalled here: while one is on air the card reads on
 * its preview period and sees the end there.
 *
 * Independent of the push claim: a live whose association slot is taken is never PUSHED but is still
 * LISTED. The audience is the list's own predicate (`liveListAudienceSql`), not the push audience.
 * Called after segment 0's commit, never throws: a frame not sent is said at ERROR (a card that does
 * not appear is the defect this exists to end), and the reader's next socket open or feed load reads
 * the list anyway.
 */
export async function signalLiveListChanged(
  db: Pick<DataSource, 'query'>,
  redis: Pick<RedisService, 'publishChannelEvent'>,
  liveId: string
): Promise<number> {
  logger.debug(`[LIVE_LIST] ${short(liveId)} on air: resolving the accounts whose list changes`);
  try {
    const live: { broadcasterId: string }[] = await db.query(
      `SELECT "broadcasterId" FROM lives WHERE id = $1 AND "endedAt" IS NULL`,
      [liveId]
    );
    if (live.length === 0) {
      logger.debug(`[LIVE_LIST] ${short(liveId)}: already ended or gone, no frame`);
      return 0;
    }
    const rows: { id: string }[] = await db.query(liveListAudienceSql(), [
      live[0].broadcasterId,
      liveId,
    ]);
    const ids = rows.map((r) => String(r.id));
    if (ids.length === 0) {
      logger.debug(`[LIVE_LIST] ${short(liveId)}: nobody else may see it, no frame`);
      return 0;
    }
    for (let i = 0; i < ids.length; i += LIVE_LIST_FRAME_BATCH) {
      await redis.publishChannelEvent(
        LIVE_LIST_CHANGED_EVENT,
        {},
        ids.slice(i, i + LIVE_LIST_FRAME_BATCH)
      );
    }
    logger.log(`[LIVE_LIST] ${short(liveId)}: told ${ids.length} account(s)`);
    return ids.length;
  } catch (e) {
    logger.error(
      `[LIVE_LIST] ${short(liveId)}: the list-changed frame was NOT sent - ${e instanceof Error ? e.message : String(e)}`
    );
    return 0;
  }
}
