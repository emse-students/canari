import { Log } from '$lib/utils/Log';
import type { LeaderboardPage } from './api';

/**
 * THE LAST RANKING PAGE PER SCOPE, KEPT IN MEMORY (owner question, 2026-12-26: the ranking took seconds to appear).
 * A revisit of the Games page draws the kept first page at once while the fresh one loads, then replaces it. It is
 * module-level and never persisted (no localStorage): a reload starts empty, so it can only ever be as old as the
 * session. It holds the FIRST page only; "load more" pages are not kept.
 *
 * An epoch guards the one race that matters: a page fetched before an invalidation must not be written back after it,
 * or the win that invalidated the copy would be hidden by the answer that predates it.
 */
const pages = new Map<string, LeaderboardPage>();
let epoch = 0;

/** The key of one board: the overall one, or one promo's. */
export function boardKey(promo: number | undefined): string {
  return promo === undefined ? 'general' : `promo:${promo}`;
}

/** The kept first page of a board, or null when none is held. */
export function readBoard(key: string): LeaderboardPage | null {
  return pages.get(key) ?? null;
}

/** The epoch to hand back to `writeBoard`: read it BEFORE the request starts. */
export function boardEpoch(): number {
  return epoch;
}

/** Keeps a fresh first page, unless the copy was invalidated since `startedAt` (then the answer is stale). */
export function writeBoard(key: string, page: LeaderboardPage, startedAt: number): void {
  if (startedAt !== epoch) {
    Log.d('games', `board ${key} not kept: invalidated while it loaded`);
    return;
  }
  pages.set(key, page);
}

/** Forgets every kept page: this user's win was declared, or an admin changed the board. */
export function invalidateBoards(reason: string): void {
  Log.d('games', `kept boards dropped: ${reason}`);
  epoch++;
  pages.clear();
}
