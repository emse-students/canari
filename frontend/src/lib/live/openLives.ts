/**
 * THE LIVES THE FEED'S LIVE CARD LISTS (WP-L5, decision L5/D4: a LIVE card at the top of the feed).
 *
 * `GET /api/lives` already applies the watch rule (a live follows a post's visibility,
 * docs/wiki/services/lives.md, "Who may watch"), so the reader's own live is the only one filtered
 * here: the broadcaster watches it from the broadcast screen, not from a card. The list is asked
 * when the FEED asks for its first page (a tab load, a pull-to-refresh, a retry, a reconnect) and
 * by the card itself while its place is watched (docs/wiki/frontend/modules/live.md, "The feed
 * card follows the live").
 */

import { isLiveRefusal, listOpenLives } from './api';
import { isTransportFailure } from '$lib/utils/transportFailure';
import type { LiveListItem } from './types';
import type { PostFeed } from '$lib/posts/api';

/** What one refresh of the card decided. */
export type OpenLivesOutcome =
  /** The server's list, filtered for this reader. */
  | { kind: 'answered'; lives: LiveListItem[] }
  /** No answer: what the card shows stays (it is at most one feed refresh old). */
  | { kind: 'kept' }
  /** The server said no (the switch off, or a refusal): the card shows nothing. */
  | { kind: 'hidden' };

/** The lives a reader's card lists: the server's order (newest first), the reader's own left out. */
export function livesForFeed(lives: LiveListItem[], viewerId: string | null): LiveListItem[] {
  return viewerId ? lives.filter((l) => l.broadcasterId !== viewerId) : lives;
}

/**
 * What the card shows under a feed tab (owner, 2026-11-19): "Organisations" lists association lives
 * only, every other tab every live the reader may watch. ONE predicate on `associationId`, applied to
 * the list the server already filtered - the watch rule stays the server's alone.
 */
export function livesForTab(lives: LiveListItem[], feed: PostFeed | undefined): LiveListItem[] {
  return feed === 'associations' ? lives.filter((l) => l.associationId != null) : lives;
}

/** Asks the server for the open lives and decides what the card does with the answer. */
export async function loadOpenLivesForFeed(
  viewerId: string | null,
  list: () => Promise<LiveListItem[]> = listOpenLives
): Promise<OpenLivesOutcome> {
  try {
    const lives = livesForFeed(await list(), viewerId);
    console.debug(`[LIVE] feed card: ${lives.length} open live(s)`);
    return { kind: 'answered', lives };
  } catch (e) {
    if (isTransportFailure(e)) {
      console.log('[LIVE] feed card: no answer from the server - the card keeps what it shows');
      return { kind: 'kept' };
    }
    // ASKED AGAIN ON EVERY LOAD, NEVER LATCHED: `disabled` is the runtime kill switch
    // (`platform_config.lives_mode`, flipped at /admin/platform and read per request), so a "switched
    // off" learned once would hide lives reopened later for the rest of a phone's process. The
    // answer is an expected one (`listOpenLives` declares it), so it costs debug lines, no warning.
    if (isLiveRefusal(e, 'disabled')) {
      console.debug('[LIVE] feed card: lives are switched off on this estate');
      return { kind: 'hidden' };
    }
    // A SERVER FAULT IS NOT AN ANSWER: a 5xx or a rate limit says nothing about the list, so the card
    // keeps what it shows and the read stays owed (the link edge, the next frame or the next watch
    // re-asks; there is no timer to do it). Accused, because an empty list would otherwise stay wrong.
    if (isLiveRefusal(e, 'unavailable') || isLiveRefusal(e, 'rate-limited')) {
      console.warn(
        `[LIVE] feed card: the server could not answer the list (${String(e)}) - the card keeps what it shows, a read is owed`
      );
      return { kind: 'kept' };
    }
    console.warn(`[LIVE] feed card: the list was refused (${String(e)}) - no card`);
    return { kind: 'hidden' };
  }
}

/** The live's age as a clock face: `m:ss` under an hour, `h:mm:ss` from it. */
export function formatLiveElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
