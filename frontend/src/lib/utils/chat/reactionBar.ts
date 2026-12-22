import { Log } from '$lib/utils/Log';

/**
 * THE ONE OWNER OF "A REACTION BAR IS OPEN" - and of every gesture that closes it (owner,
 * 2026-12-22: the bar closes on ANY touch outside it, as in Messenger and Instagram).
 *
 * Two surfaces draw a quick-reaction bar: the long-press sheet of a message and the full-screen
 * viewer of a media send. Each used to decide for itself when to close: the sheet had a scrim, the
 * viewer's bar had nothing at all and stayed over the picture for as long as the viewer was open,
 * and neither closed when the app went to the background. Each registers here while its bar is
 * open, and this module alone listens:
 *
 * - a pointer going down anywhere outside an element marked {@link REACTION_BAR_ATTR} closes the
 *   open bar (the touch that opens a media, starts a swipe or scrolls the thread is that touch);
 * - the page going hidden (the app leaving the foreground) closes it;
 * - registering a bar closes the one already open, so there is never more than one.
 *
 * Nothing here is a timer: the open bar is a registration, the closing events are DOM events.
 */

/** Put on the element that holds a bar and its companions: a touch inside it is never "outside". */
export const REACTION_BAR_ATTR = 'data-reaction-bar';

type OpenBar = { key: string; close: () => void };

let current: OpenBar | null = null;
let listening = false;

function closeCurrent(reason: string): void {
  const bar = current;
  if (!bar) return;
  current = null;
  detach();
  Log.d('reactionBar', `close ${bar.key}: ${reason}`);
  bar.close();
}

function onPointerDown(event: Event): void {
  const target = event.target as Element | null;
  if (target && typeof target.closest === 'function' && target.closest(`[${REACTION_BAR_ATTR}]`)) {
    return;
  }
  closeCurrent('pointer outside');
}

function onVisibilityChange(): void {
  if (document.visibilityState === 'hidden') closeCurrent('page hidden');
}

function attach(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  // Capture: a surface that stops propagation (a zoomable viewer, a swipe row) must not hide its
  // touch from the one place that decides.
  window.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('visibilitychange', onVisibilityChange);
}

function detach(): void {
  if (!listening) return;
  listening = false;
  window.removeEventListener('pointerdown', onPointerDown, true);
  document.removeEventListener('visibilitychange', onVisibilityChange);
}

/**
 * Declares a bar open. `close` must set the owner's own state to closed; it is called by an outside
 * touch, by the page going hidden and by another bar opening. Returns the release to call when the
 * owner closes by any other means (its effect cleanup).
 */
export function registerReactionBar(key: string, close: () => void): () => void {
  Log.d('reactionBar', `open ${key}`);
  if (current) closeCurrent(`${key} opened`);
  const entry: OpenBar = { key, close };
  current = entry;
  attach();
  return () => {
    if (current !== entry) return;
    current = null;
    detach();
  };
}
