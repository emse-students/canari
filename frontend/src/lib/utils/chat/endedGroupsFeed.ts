import type { IMlsService } from '../../mls-client/IMlsService';
import { recordServerEnding, whenServerEndingsTaken } from './endedConversations';

/** Pages asked in one catch-up at most: the server serves 500 rows a page, so this is a ceiling. */
const MAX_PAGES = 5;

/**
 * CONSUMES THE SERVER'S ENDINGS FEED ONCE PER CATCH-UP: the conversations that were deleted, or
 * that excluded this person, since this DEVICE last acknowledged the feed - a POSITIVE signal,
 * so the banner of a conversation that ended while the app was closed (and that no list watcher
 * ever saw end) goes down. Never "absence from a list incomplete at boot", never a clock.
 *
 * ORDER IS THE CONTRACT: every entry is recorded ({@link recordServerEnding}, the fact the watcher
 * ends banners on) and the banners are TAKEN DOWN ({@link whenServerEndingsTaken}) BEFORE the cursor
 * is acknowledged (a kill in between leaves the cursor, so the entries return). The caller must not
 * await this on the discovery path: it settles when the watcher has run, and the acknowledgement is skipped when the
 * answer covered nothing. A read or an acknowledgement that fails leaves the cursor where it was,
 * so the same entries are served at the next catch-up (idempotent: a banner is taken down once).
 *
 * Never throws: every failure branch logs (a transport failure at debug, the link's own lines say
 * it; a refusal or an unexpected failure at warn).
 *
 * @returns how many conversations were recorded as ended
 */
export async function consumeEndedGroupsFeed(
  mls: Pick<IMlsService, 'getEndedGroups' | 'acknowledgeEndedGroups'>,
  log: (msg: string) => void
): Promise<number> {
  log('[ENDINGS] consuming the server endings feed');
  let recorded = 0;
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const feed = await mls.getEndedGroups();
      if (feed.kind === 'refused') {
        log(`[ENDINGS] feed refused (status ${feed.status}) - cursor untouched, asked again later`);
        return recorded;
      }
      if (feed.kind === 'failed') {
        log(
          feed.transport
            ? '[ENDINGS] feed did not reach the server - cursor untouched'
            : `[ENDINGS] feed read failed - cursor untouched: ${String(feed.error)}`
        );
        return recorded;
      }
      for (const entry of feed.entries) {
        recordServerEnding(entry.groupId);
        recorded++;
      }
      if (feed.pending <= 0) return recorded;
      // Acknowledged only once the watcher has TAKEN the banners down, not when they were recorded.
      await whenServerEndingsTaken();
      await mls.acknowledgeEndedGroups(feed.through);
      log(
        `[ENDINGS] consumed ${feed.entries.length} ending(s) of ${feed.pending} row(s), acknowledged through ${feed.through}`
      );
      if (!feed.more) return recorded;
    }
  } catch (e) {
    log(`[ENDINGS] consuming the feed failed, cursor kept where it was: ${String(e)}`);
  }
  return recorded;
}
