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
import { notificationHref } from '$lib/posts/notificationTarget';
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
 * A banner the notifications list does NOT take down when it opens: a live's start or mention. Those
 * two pushes have no bell row (`PUSH_ONLY_NOTIFICATION_TYPES`, a live does not outlive its moment), so
 * the list never showed what the banner says; the live's own page does, and `seeRoute` takes it down
 * there.
 */
export function isPushOnlyBannerRoute(routeKey: string | null): boolean {
  return routeKey?.startsWith('/lives/') ?? false;
}
