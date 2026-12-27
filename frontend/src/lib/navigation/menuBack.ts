import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { Log } from '$lib/utils/Log';
import { MENU_SECTIONS } from './dashboardSections';
import { sectionOf } from './backToOrigin';

/**
 * BACK FROM A SCREEN REACHED FROM THE MENU RETURNS TO THE MENU, WHATEVER THE HISTORY HOLDS (owner
 * report, 2026-12-24: on a Galaxy A32, Back in the Agenda opened from the Menu left the app).
 *
 * The Android hardware Back steps the WebView history (`WryActivity`) and, with nothing left to
 * step, `MainActivity.onBackPressed` sends the app to the background. Every route reached from the
 * Menu relies on the Menu being the entry just below it, which is only true if the page was entered
 * through the Menu in THIS document: a landing on the screen itself (a notification, a link, a
 * recreated activity) or a WebView whose Back declines an entry has no such entry, and the press
 * left the app from a screen that is not a tab root. ONE rule, no case per screen: asked at the
 * moment the history is spent, a page whose section is one of the Menu's own ({@link MENU_SECTIONS},
 * derived from the Menu's table) answers by REPLACING itself with the Menu, so the next Back is the
 * ordinary Back of a tab root. A Back with history never gets here: the history walk already works.
 */

/** The Menu's route: the tab root every Menu screen backs out to. */
export const MENU_PATH = '/dashboard';

/**
 * Where a Back with no history entry left goes from `pathname`: the Menu for a screen of one of the
 * Menu's sections, null for a tab root, the Menu itself and every other page (they keep the
 * root-tab behaviour: the app goes to the background).
 */
export function menuBackTarget(pathname: string): string | null {
  const section = sectionOf(pathname);
  if (section === '' || !MENU_SECTIONS.has(section)) return null;
  return MENU_PATH;
}

/**
 * The page's answer to the native layer's "Back with nothing to step" (`window.__canariBackAtRoot`).
 *
 * @returns True when the page took the Back (it is navigating to the Menu), false to let the native
 *   layer send the app to the background.
 */
export function backAtRootFromNative(pathname: string = window.location.pathname): boolean {
  const target = menuBackTarget(pathname);
  if (!target) {
    Log.d(
      'menuBack',
      `native Back at ${sectionOf(pathname) || '/'}: a tab root or no Menu screen, the app leaves`
    );
    return false;
  }
  Log.d(
    'menuBack',
    `native Back with no history on a Menu screen (${sectionOf(pathname)}): replacing it with the Menu`
  );
  void goto(resolve(MENU_PATH), { replaceState: true }).catch((err) => {
    Log.w('menuBack', 'the replacement by the Menu failed', err);
  });
  return true;
}

/** Registers `window.__canariBackAtRoot` for the Android Back; returns the teardown. */
export function initMenuBack(): () => void {
  const host = window as unknown as Record<string, unknown>;
  host.__canariBackAtRoot = () => backAtRootFromNative();
  return () => {
    delete host.__canariBackAtRoot;
  };
}
