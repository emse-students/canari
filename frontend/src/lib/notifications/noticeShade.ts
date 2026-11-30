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
 * - Android posts the banner under the tag `notice:<deepLink>` (`showSimpleNotification`), and the
 *   notification plugin's `active()` / `removeActive()` list and remove by (id, tag).
 * - iOS lists and removes the DELIVERED notifications whose `userInfo.deepLink` matches
 *   (`CanariNoticeBanners`, `canari_push.mm`): a remote push's request identifier is not one the
 *   plugin can name.
 * - Web and desktop have no native shade: nothing is listed, nothing fails.
 */
import { isAndroidTauriRuntime, isIosTauriRuntime } from '$lib/utils/appVersion';
import { appRouteForDeepLink, proposalQueueAssociationId } from '$lib/mobile/deepLinkRoutes';

/** The tag prefix of an Android notice banner; `NoticeBannerTag.PREFIX` (Kotlin) is the same string. */
export const NOTICE_BANNER_TAG_PREFIX = 'notice:';

/** One banner standing in the shade: where its tap leads, and what removes it on Android. */
export type NoticeBanner = {
  deepLink: string;
  /** Android only: the (id, tag) the plugin removes by. */
  handle: { id: number; tag: string } | null;
};

/**
 * The route a banner's tap lands on, as a comparable key (path only, no query): `/posts/<id>` for
 * every comment of one post, `/bookings`, `/notifications/follow-requests`. A deep link the app does
 * not route, or a malformed one, has none - and says so in the log, never a guess.
 */
export function bannerRouteKey(deepLink: string): string | null {
  try {
    const url = new URL(deepLink);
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

/** The notice banners standing in the shade; `[]` where there is no native shade or the read failed (said at WARN). */
export async function listNoticeBanners(): Promise<NoticeBanner[]> {
  try {
    if (isAndroidTauriRuntime()) {
      const { active } = await import('@tauri-apps/plugin-notification');
      const standing = await active();
      return standing.flatMap((n) =>
        n.tag?.startsWith(NOTICE_BANNER_TAG_PREFIX)
          ? [
              {
                deepLink: n.tag.slice(NOTICE_BANNER_TAG_PREFIX.length),
                handle: { id: n.id, tag: n.tag },
              },
            ]
          : []
      );
    }
    if (isIosTauriRuntime()) {
      const { invoke } = await import('@tauri-apps/api/core');
      const links = await invoke<string[]>('list_delivered_notices');
      return links.map((deepLink) => ({ deepLink, handle: null }));
    }
  } catch (e) {
    console.warn(`[noticeShade] listing the notice banners failed - they may stay: ${String(e)}`);
  }
  return [];
}

/** Takes the given banners down; a failure is said at WARN and leaves them (the reader can swipe them). */
export async function withdrawNoticeBanners(banners: readonly NoticeBanner[]): Promise<void> {
  if (banners.length === 0) return;
  try {
    if (isAndroidTauriRuntime()) {
      const { removeActive } = await import('@tauri-apps/plugin-notification');
      const handles = banners.flatMap((b) => (b.handle ? [b.handle] : []));
      // THE PLUGIN READS AN EMPTY LIST AS "CANCEL EVERYTHING" (Android `removeActive`): never sent empty.
      if (handles.length === 0) return;
      await removeActive(handles);
    } else if (isIosTauriRuntime()) {
      const { invoke } = await import('@tauri-apps/api/core');
      const queued = await invoke<boolean>('remove_delivered_notices', {
        deepLinks: banners.map((b) => b.deepLink),
      });
      if (!queued) {
        console.error('[noticeShade] the native side refused to remove the notice banners');
        return;
      }
    }
    console.log(
      `[noticeShade] ${banners.length} notice banner(s) taken down - their notice is seen`
    );
  } catch (e) {
    console.warn(`[noticeShade] removing ${banners.length} notice banner(s) failed: ${String(e)}`);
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
  const gone = standing.filter((b) => seen(bannerRouteKey(b.deepLink), b.deepLink));
  await withdrawNoticeBanners(gone);
  return gone.length;
}
