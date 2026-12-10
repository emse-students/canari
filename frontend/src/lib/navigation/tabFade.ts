/**
 * THE ONE FADE EVERY MAIN TAB ARRIVES WITH (owner, 2026-12-10: the Discussions tab faded in smoothly
 * and Mail, the feed and the rest did not).
 *
 * The Discussions fade was a Svelte `in:fade` (400 ms, linear) on `MainChatPage`'s root, so it
 * belonged to ONE page. It is now a CSS class on the shell's page wrapper, `.tab-fade-in`
 * (`app.css`, the `--motion-*` tokens), added by `+layout.svelte` from `afterNavigate` through
 * {@link shouldFadeTabEntry}. A page therefore cannot forget it, and a new place in `APP_PLACES`
 * with a bar entry gets it by being listed.
 *
 * WHEN IT PLAYS: the destination is a tab (a place a bar or the rail draws) and the place CHANGED -
 * a navigation inside one tab (a conversation opened, a Back within it) is not an arrival. Never
 * for a swipe, which has its own slide (a view transition, or its CSS entrance where the API is
 * missing): both at once would stack two animations on one wrapper. The bottom bar is outside the
 * wrapper, so the fade cannot make it blink. Reduced motion is the global rule at the end of
 * `app.css`, which takes every CSS animation to ~0 ms.
 */
import { APP_PLACES, resolveActivePlaceId } from '$lib/navigation/places';

/** The class `app.css` animates; the layout adds and removes it. */
export const TAB_FADE_CLASS = 'tab-fade-in';

/** The id of the TAB a path belongs to, or null for any other page (a post, a profile, the camera). */
export function tabPlaceId(pathname: string): string | null {
  const id = resolveActivePlaceId(pathname);
  if (id === null) return null;
  const place = APP_PLACES.find((p) => p.id === id);
  return place && (place.mobileNav || place.desktopNav) ? id : null;
}

export type TabFadeContext = {
  /** Path left, or null on the first load. */
  fromPath: string | null;
  toPath: string;
  /** True when the navigation was a tab swipe (it slides instead). */
  swiped: boolean;
};

/** Whether this navigation plays the tab fade. Pure. */
export function shouldFadeTabEntry({ fromPath, toPath, swiped }: TabFadeContext): boolean {
  if (swiped || fromPath === null) return false;
  const to = tabPlaceId(toPath);
  if (to === null) return false;
  return to !== tabPlaceId(fromPath);
}
