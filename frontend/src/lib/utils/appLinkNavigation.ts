import { gotoAppPath } from '$lib/navigation/gotoAppPath';
import { isClaimedAppLinkPath } from '$lib/mobile/appSiteAssociation';
import { inAppPathFromHref, inAppPathFromPublicUrl, isPublicAppUrl } from '$lib/utils/publicAppUrl';
import { describeDeepLink } from '$lib/utils/logSanitize';
import { noteOpenRoutedNowhere } from '$lib/utils/chat/resumeOpening.svelte';

/** The line that says how the history moved around an in-app push (see {@link navigateInAppFromHref}). */
export function historyEvidenceLine(
  before: number,
  after: number,
  activeAtClick: boolean | undefined
): string {
  return `[appLink] history length ${before} -> ${after}, user activation at the click: ${activeAtClick === undefined ? 'unknown' : activeAtClick}`;
}

/**
 * Navigates to an in-app route when `href` is a public Canari URL or a supported relative path.
 * Returns true when navigation was handled, false when `href` names no in-app route or the
 * navigation failed (said, never thrown).
 *
 * The path is of unknown origin (a link in a message, an App Link), so `gotoAppPath` asks the route
 * table before navigating; it used to hand it to `goto` and load the document when that failed,
 * which under SvelteKit 3 is learning from a rejection what `match` says up front.
 */
export async function navigateInAppFromHref(href: string): Promise<boolean> {
  const path = inAppPathFromHref(href);
  if (!path) return false;

  const shape = describeDeepLink(new URL(path, 'https://app.invalid').href);
  // The evidence that separates the causes of a Back that leaves the app (Samsung report,
  // 2026-12-24): the history length around the push, and whether the click still held user
  // activation when this ran. The push happens after an async route load, outside the click's task.
  const before = history.length;
  const active = navigator.userActivation?.isActive;
  console.log('[appLink] In-app navigation ->', shape);
  try {
    await gotoAppPath(path);
    console.log(historyEvidenceLine(before, history.length, active));
    return true;
  } catch (err) {
    console.error('[appLink] In-app navigation failed:', err);
    return false;
  }
}

/**
 * Navigates to an in-app route when `url` is a public Canari web link.
 * Returns true when navigation was handled.
 */
export async function navigateInAppFromPublicUrl(url: string): Promise<boolean> {
  return navigateInAppFromHref(url);
}

/**
 * Opens a public Canari URL handed to the app from OUTSIDE - an App Link, or
 * `fr.emse.canari://open?url=` from a page leaving an in-app browser - and says whether it did.
 *
 * Only a path the app CLAIMS opens: the same test the system applied before delivering an App
 * Link, so a URL that arrives by the custom scheme, which anyone can write, cannot reach anything
 * a link could not. A relative or malformed value is refused before its pathname is read.
 *
 * A navigation that then fails is said to a resume holding the conversation it found on screen
 * (`noteOpenRoutedNowhere`): nothing will be shown in its place.
 */
export function openClaimedAppLink(href: string): boolean {
  if (!isPublicAppUrl(href) || !inAppPathFromPublicUrl(href)) return false;
  if (!isClaimedAppLinkPath(new URL(href.trim()).pathname)) return false;
  void navigateInAppFromPublicUrl(href).then((navigated) => {
    if (!navigated) noteOpenRoutedNowhere('a claimed app link whose navigation failed');
  });
  return true;
}
