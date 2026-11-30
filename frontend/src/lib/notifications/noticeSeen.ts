/**
 * WHEN A NOTICE IS SEEN - the one rule, for every kind (owner, 2026-11-30: bookings and follow
 * requests never became "vu" and never left the shade; charter principle 3, a notice the reader has
 * dealt with must stop asking for attention).
 *
 * A notice is seen when ITS TARGET IS SEEN: the page its tap opens (`notificationHref`), or - for a
 * kind with no page of its own, whose row IS its content - the notifications list. At that moment
 * BOTH its bell row (read) AND its system banner (taken down) go, through `postNotifStore.seeRoute`
 * and `markAllRead`: no kind has its own copy, so a new kind is covered the day it has a route.
 *
 * This file holds only the two comparable keys and the one exclusion, pure.
 */
import { notificationHref, postHref } from '$lib/posts/notificationTarget';
import type { PostNotification } from '$lib/posts/api';
import { routeKeyOf } from './noticeShade';

/** The route key of the page a row's tap opens, or null for a row with no page (seen on the list). */
export function rowRouteKey(
  row: Pick<PostNotification, 'type' | 'postId' | 'meta' | 'commentId'>
): string | null {
  const href = notificationHref(row);
  return href ? routeKeyOf(href) : null;
}

/**
 * EVERY ROUTE KEY A BANNER OF THIS ROW'S NOTICE CAN LEAD TO: its page, the post its subject names (the
 * link `socialDeepLink` falls back to when the push names nothing else), and - for the two kinds whose
 * page is reached by slug - the proposal queue of its association. The list opening takes down only
 * the banners these name (an ALLOWLIST, never "everything but"): a push with no bell row, a live start
 * or a join request, is none of them and stays.
 */
export function rowBannerKeys(
  row: Pick<PostNotification, 'type' | 'postId' | 'meta' | 'commentId'>
): string[] {
  const keys = [rowRouteKey(row), routeKeyOf(postHref(row.postId))];
  if (row.type === 'repost_proposed' || row.type === 'coorganise_proposed') {
    keys.push(`proposals:${row.postId}`);
  }
  return keys.filter((k): k is string => k !== null);
}
