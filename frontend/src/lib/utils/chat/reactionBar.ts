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
 * - the page going hidden (the app leaving the foreground) and Escape close it;
 * - registering a bar closes the one already open, so there is never more than one;
 * - a control of a surface (its scrim, activated by keyboard) asks through {@link closeReactionBar},
 *   so the close has one path and runs once.
 *
 * Nothing here is a timer: the open bar is a registration, the closing events are DOM events.
 */

/** Put on the element that holds a bar and its companions: a touch inside it is never "outside". */
export const REACTION_BAR_ATTR = 'data-reaction-bar';

/** Why a bar closed; the owner may react differently (focus returns only after the keyboard). */
export type ReactionBarCloseReason = 'outside' | 'hidden' | 'escape' | 'replaced' | 'requested';

type OpenBar = { key: string; close: (reason: ReactionBarCloseReason) => void };

let current: OpenBar | null = null;
let listening = false;

function closeCurrent(reason: ReactionBarCloseReason): void {
  const bar = current;
  if (!bar) return;
  current = null;
  detach();
  Log.d('reactionBar', `close ${bar.key}: ${reason}`);
  bar.close(reason);
}

function onPointerDown(event: Event): void {
  const target = event.target as Element | null;
  if (target && typeof target.closest === 'function' && target.closest(`[${REACTION_BAR_ATTR}]`)) {
    return;
  }
  closeCurrent('outside');
}

function onVisibilityChange(): void {
  if (document.visibilityState === 'hidden') closeCurrent('hidden');
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !current) return;
  // The bar is the topmost thing: Escape closes it and nothing under it (a viewer, a modal).
  event.stopPropagation();
  event.preventDefault();
  closeCurrent('escape');
}

function attach(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  // Capture: a surface that stops propagation (a zoomable viewer, a swipe row) must not hide its
  // touch from the one place that decides.
  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('visibilitychange', onVisibilityChange);
}

function detach(): void {
  if (!listening) return;
  listening = false;
  window.removeEventListener('pointerdown', onPointerDown, true);
  window.removeEventListener('keydown', onKeyDown, true);
  document.removeEventListener('visibilitychange', onVisibilityChange);
}

/**
 * Declares a bar open. `close` must set the owner's own state to closed; it is called by an outside
 * touch, Escape, the page going hidden and another bar opening. Returns the release to call when
 * the owner closes by any other means (its effect cleanup).
 */
export function registerReactionBar(
  key: string,
  close: (reason: ReactionBarCloseReason) => void
): () => void {
  Log.d('reactionBar', `open ${key}`);
  if (current) closeCurrent('replaced');
  const entry: OpenBar = { key, close };
  current = entry;
  attach();
  return () => {
    if (current !== entry) return;
    current = null;
    detach();
  };
}

/**
 * Closes the bar `key` if it is the open one, through the same path as every other closing gesture.
 * The pointer that preceded a click already closed it, so the click is then a no-op: one close.
 */
export function closeReactionBar(key: string): void {
  if (current?.key !== key) return;
  closeCurrent('requested');
}
