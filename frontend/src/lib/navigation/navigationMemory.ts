import { Log } from '$lib/utils/Log';
import { recordArrival } from './backToOrigin';
import { currentEntryKey } from './historyEntry';
import { cancelRestore, rememberLeaving, restoreOnReturn } from './scrollMemory';

/**
 * THE TWO LAYOUT HOOKS OF THE HISTORY MEMORY, as functions so a test can drive them with a sequence
 * of navigations (`routes/+layout.svelte` calls these and nothing else of it).
 *
 * Both are skipped for a SHALLOW navigation of ANY type: a tab or query change, or a Back that
 * crosses one, is not a page the memory is about.
 */

/** The navigation fields the hooks read (SvelteKit's `Navigation`). */
export interface MemoryNavigation {
  type: string;
  shallow?: boolean;
  from: { url: URL; route?: { id: string | null } } | null;
  to: { url: URL } | null;
}

/** `beforeNavigate`: the entry being left keeps its offset, and any restore still waiting ends. */
export function onLeavingEntry(
  nav: MemoryNavigation,
  scrollTop: number,
  scroller?: HTMLElement | null
): void {
  if (nav.shallow) return;
  cancelRestore();
  // The tracked key, not `history.state`: on a popstate the browser has already switched it.
  rememberLeaving(currentEntryKey(), scrollTop, scroller);
}

/**
 * The element a hash in `url` names, if the page drew one: SvelteKit's own deep-link test, and the
 * only case where it has already scrolled the box (`scrollIntoView` moves every scrolling ancestor).
 * A hash that names nothing (an invite fragment, a stale anchor) is data, not a place.
 */
function hashTarget(url: URL | undefined): Element | null {
  const id = url?.hash.slice(1);
  if (!id) return null;
  let decoded = id;
  try {
    decoded = decodeURIComponent(id);
  } catch {
    Log.w('navigationMemory', `hash ${id} is not valid percent-encoding, read as written`);
  }
  return document.getElementById(decoded);
}

/**
 * `onNavigate`: the box opens the new page AT ITS TOP, BEFORE that page mounts (a hash is left to
 * `onArrivedAtEntry`, which can see the element). Doing it here and not after the mount is what
 * lets a page's own mount-time scroll win BY CONSTRUCTION: `/posts/[id]?comment=` scrolls its
 * comment into view as it mounts, and a reset placed after the mount (`afterNavigate`) would undo
 * it whenever its microtask ran first. No clock decides the order: the reset is simply earlier.
 *
 * Same-pathname semantics: every NON-shallow navigation resets, a query-only `goto` to the same
 * path included (only SvelteKit's shallow routing, `pushState`/`replaceState`, keeps the offset).
 * A popstate resets too, and `onArrivedAtEntry` then restores the entry's saved place on top.
 */
export function onNavigatingToEntry(nav: MemoryNavigation, scroller: HTMLElement | null): void {
  if (nav.shallow || !scroller || nav.to?.url.hash) return;
  if (scroller.scrollTop === 0) return;
  Log.d(
    'navigationMemory',
    `${nav.type} to ${nav.to?.url.pathname ?? '?'}: reset from ${Math.round(scroller.scrollTop)}px to the top before the page mounts`
  );
  scroller.scrollTop = 0;
}

/**
 * `afterNavigate`: registers the arrival, then reopens the page where it was left on a Back or
 * Forward. The top itself was placed by `onNavigatingToEntry` before the mount and is NOT touched
 * here (the page may have scrolled the box since); only a hash is settled here, because only now
 * can the element it names be looked up: it keeps the offset SvelteKit scrolled it to, and a hash
 * naming nothing (an invite fragment) is data, so the page opens at its top.
 *
 * THE BOX IS ONE ELEMENT KEPT ACROSS EVERY ROUTE (`.page-scroll-wrap`), and SvelteKit's own reset on
 * a link scrolls the WINDOW, which never scrolls here: without a reset a page opened at the offset
 * the previous one was left at (1.8.3, both phones: the dashboard's title under the header, a game
 * lesson 140 px down with its hint cut).
 */
export function onArrivedAtEntry(nav: MemoryNavigation, scroller: HTMLElement | null): void {
  if (nav.shallow) return;
  recordArrival(nav);
  if (nav.type === 'popstate' && restoreOnReturn(currentEntryKey(), scroller)) return;
  if (!scroller || !nav.to?.url.hash) return;
  const target = hashTarget(nav.to.url);
  if (target) {
    Log.d('navigationMemory', `${nav.type} to #${target.id}: the anchor keeps its offset`);
    return;
  }
  if (scroller.scrollTop === 0) return;
  Log.d(
    'navigationMemory',
    `${nav.type} to a hash naming nothing: reset from ${Math.round(scroller.scrollTop)}px to the top`
  );
  scroller.scrollTop = 0;
}
