import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { socialUrl } from '../internal/service-urls';

/**
 * Asks social-service to throw away ONE reader's cached feed pages.
 *
 * A profile correction changes the campus or the cursus, which decide the spaces the person reads;
 * the feed is cached for 30 seconds per reader, so without this the corrected person opens the feed
 * and finds the pages of the profile they just lost (the audit of 2026-11-14 left that open). Only
 * the reader's own pages go: what a profile says decides nobody else's.
 *
 * BEST-EFFORT AND LOUD, like `UserBlocksService`'s feed drop: the correction is already durable in
 * both sources when this runs, so a social-service outage must not fail it, and a stale page for the
 * rest of one TTL is the whole cost - which must not pass unnoticed either.
 */
@Injectable()
export class ReaderFeedPagesClient {
  private readonly logger = new Logger(ReaderFeedPagesClient.name);
  private readonly internalSecret = process.env.INTERNAL_SECRET ?? '';

  /** Drops `userId`'s cached feed pages; `reason` names the caller in the log line. Never throws. */
  async dropFor(userId: string, reason: string): Promise<void> {
    try {
      const res = await axios.post<{ dropped?: number }>(
        socialUrl(`internal/users/${encodeURIComponent(userId)}/feed-pages/invalidate`),
        {},
        { headers: { 'x-internal-secret': this.internalSecret }, timeout: 5_000 }
      );
      this.logger.debug(
        `[FEED_PAGES] ${userId.slice(0, 8)} dropped after ${reason}: ${res.data?.dropped ?? '?'} key(s)`
      );
    } catch (err) {
      this.logger.warn(
        `[FEED_PAGES] ${userId.slice(0, 8)} NOT dropped after ${reason}, the feed may serve the previous profile's pages for up to its TTL: ${String(err)}`
      );
    }
  }
}
