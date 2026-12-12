/**
 * THE SYSTEM SHADE OF A NOTICE: the banners a social or form push left in the Android shade or the
 * iOS Notification Center, and the one way to take them down (owner, 2026-11-30: "ne disparaissent pas
 * de la barre de notification").
 *
 * A BANNER IS IDENTIFIED BY WHERE IT LEADS. Every social push carries the `deepLink` the server wrote
 * for its tap (`socialDeepLink`, one place for both platforms), so the shade is asked what it holds
 * and each banner answers with that link; the page resolves it to a route with the real resolver
 * ({@link appRouteForDeepLink}) and compares it with the route the reader just saw. Nothing is
 * re-derived per kind: a new kind with a deep link is covered the day it ships.
 *
 * BOTH PLATFORMS ANSWER THE SAME TWO COMMANDS: `list_delivered_notices` gives one entry per link, and
 * `remove_delivered_notices` takes the seen entries back unchanged (`commands/notifications.rs`).
 * - Android posts the banner under the tag `notice:<deepLink>` (`showSimpleNotification`); the native
 *   side lists and cancels by that TAG alone (`NoticeBannerTag`). Not the notification plugin's
 *   `active()`: it read every extra of every notification with `Bundle.getString`, and Android 16's
 *   Boolean `android.reduced.images` made each call log a ClassCastException stack per notification.
 * - iOS lists and removes the DELIVERED notifications whose `userInfo.deepLink` matches
 *   (`CanariNoticeBanners`, `canari_push.mm`): a remote push's request identifier is not one the
 *   plugin can name.
 * - Web and desktop have no native shade: nothing is listed, nothing fails.
 */
import { invoke } from '@tauri-apps/api/core';
import { isMobileTauriRuntime } from '$lib/utils/appVersion';
import { parseOwnLink } from '$lib/mobile/ownSchemeLink';
import { appRouteForDeepLink, proposalQueueAssociationId } from '$lib/mobile/deepLinkRoutes';

/**
 * The route a banner's tap lands on, as a comparable key (path only, no query): `/posts/<id>` for
 * every comment of one post, `/bookings`, `/notifications/follow-requests`. A deep link the app does
 * not route, or a malformed one, has none - and says so in the log, never a guess.
 */
export function bannerRouteKey(deepLink: string): string | null {
  try {
    const url = parseOwnLink(deepLink);
    if (!url) {
      console.warn("[noticeShade] a banner's link is not of our scheme - it has no route");
      return null;
    }
    const proposals = proposalQueueAssociationId(url);
    // Reached by slug, so it has no route to compare: its own key, which only the bell's opening matches.
    if (proposals) return `proposals:${proposals}`;
    const route = appRouteForDeepLink(url);
    return route ? routeKeyOf(route) : null;
  } catch (e) {
    console.warn(`[noticeShade] a banner's link is not a URL (${String(e)}) - it has no route`);
    return null;
  }
}

/** A route as the key both sides compare: its path, without query, hash or a closing slash. */
export function routeKeyOf(route: string): string {
  const path = route.split(/[?#]/)[0] ?? route;
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

/**
 * One notice link the shade listed, handed back UNCHANGED to the removal (`ListedNotice` in
 * `commands/notifications.rs`). `postedAt` is Android's: the latest post time under that link when
 * it was listed, so a banner posted after the listing - a notice whose row is not seen yet - is never
 * taken down with it. iOS removes by link and sends `null`.
 */
type ListedNotice = { deepLink: string; postedAt: number | null };

/** The notice banners standing in the shade, one per link; `[]` where there is no native shade or the read failed (said at WARN). */
async function listNoticeBanners(): Promise<ListedNotice[]> {
  if (!isMobileTauriRuntime()) return [];
  try {
    return await invoke<ListedNotice[]>('list_delivered_notices');
  } catch (e) {
    console.warn(`[noticeShade] listing the notice banners failed - they may stay: ${String(e)}`);
    return [];
  }
}

/** Takes down the banners of the given listed notices; a failure is said and leaves them (the reader can swipe them). */
async function withdrawNoticeBanners(notices: readonly ListedNotice[]): Promise<void> {
  // Never asked empty: there is nothing to take down, and the native side refuses an empty ask.
  if (notices.length === 0) return;
  try {
    const done = await invoke<boolean>('remove_delivered_notices', { notices });
    if (!done) {
      console.error('[noticeShade] the native side refused to remove the notice banners');
      return;
    }
    console.log(
      `[noticeShade] ${notices.length} notice banner(s) taken down - their notice is seen`
    );
  } catch (e) {
    console.warn(`[noticeShade] removing ${notices.length} notice banner(s) failed: ${String(e)}`);
  }
}

/**
 * Takes down every standing notice banner `seen` says the reader has seen - the ONE call every
 * "seen" event ends in, whatever the kind.
 *
 * @param seen decides from the banner's route key (null when the link is not routed) and its link.
 * @returns how many banners were taken down.
 */
export async function withdrawSeenNoticeBanners(
  seen: (routeKey: string | null, deepLink: string) => boolean
): Promise<number> {
  const standing = await listNoticeBanners();
  const gone = standing.filter((n) => seen(bannerRouteKey(n.deepLink), n.deepLink));
  await withdrawNoticeBanners(gone);
  return gone.length;
}
