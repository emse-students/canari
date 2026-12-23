import { Log } from '$lib/utils/Log';
import { hasActiveTextSelection } from '$lib/utils/textSelection';

/**
 * A DOWNWARD DRAG ON A SCROLLING SURFACE CLOSES THE KEYBOARD (user report, 2026-12-23).
 *
 * This is `UIScrollView.keyboardDismissMode = .onDrag` ported to the page, decided and sourced in
 * `docs/wiki/frontend/keyboard-and-send-motion.md` (section 8). The native property cannot be used:
 * it listens to the WKWebView's OWN scroll view, and the thread scrolls inside a page `div`.
 *
 * The verdict is a pure function of the stroke ({@link classifyDismissDrag}), so it is explainable
 * and has no clock: the keyboard was open when the finger came down, the finger travelled down far
 * enough, mostly vertically, and lifted. It never prevents the touch, so the history keeps
 * scrolling underneath; a stroke that began at rest (no keyboard) is never read.
 */

/** Downward travel, in px, that makes a stroke a dismissal (a tap or a jittery press stays below). */
export const DISMISS_MIN_DOWN_PX = 48;
/** The stroke must be at least this many times taller than wide, or it is a sideways swipe. */
export const DISMISS_VERTICAL_RATIO = 1.5;

export type DismissDragInput = {
  /** A text field held focus (the keyboard was up) when the finger came down. */
  keyboardOpenAtStart: boolean;
  /** The touch began on a button, link, field or another gesture's region. */
  startedOnExcluded: boolean;
  /** A range of text is selected: the finger belongs to the selection. */
  selecting: boolean;
  /** Finger travel from touchstart to touchend (positive dy is DOWN). */
  dx: number;
  dy: number;
  /** The touch ended by `touchcancel` (a system gesture took it). */
  cancelled: boolean;
};

/** Why a stroke did or did not dismiss, for the log line and the tests. */
export type DismissVerdict =
  | 'dismiss'
  | 'keyboard-closed'
  | 'excluded-target'
  | 'selecting'
  | 'cancelled'
  | 'not-down-enough'
  | 'not-vertical';

/** The whole decision; see the file header. */
export function classifyDismissDrag(i: DismissDragInput): DismissVerdict {
  if (!i.keyboardOpenAtStart) return 'keyboard-closed';
  if (i.startedOnExcluded) return 'excluded-target';
  if (i.selecting) return 'selecting';
  if (i.cancelled) return 'cancelled';
  if (i.dy < DISMISS_MIN_DOWN_PX) return 'not-down-enough';
  if (i.dy < Math.abs(i.dx) * DISMISS_VERTICAL_RATIO) return 'not-vertical';
  return 'dismiss';
}

/** A text field (or contenteditable) is focused: on a phone, that IS the keyboard being up. */
export function isEditableFocused(doc: Document = document): boolean {
  const el = doc.activeElement;
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) {
    const nonText = ['button', 'checkbox', 'radio', 'range', 'file', 'submit', 'reset', 'color'];
    return !nonText.includes(el.type) && !el.readOnly && !el.disabled;
  }
  return false;
}

/** True when the touch began on something that owns the finger itself. */
export function startsOnExcludedTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    !!target.closest(
      'button, a[href], [role="button"], input, textarea, select, [contenteditable="true"], [data-swipe-reply], [data-message-bubble], [data-swipe-back-off], [data-keyboard-dismiss-off]'
    )
  );
}

/** Svelte action: wires the gesture on `node` (the scrolling surface). Touch only; a mouse never fires it. */
export function swipeDownDismissKeyboard(node: HTMLElement) {
  let startX = 0;
  let startY = 0;
  let tracking = false;
  let keyboardOpenAtStart = false;
  let startedOnExcluded = false;

  function onStart(e: TouchEvent) {
    tracking = e.touches?.length === 1;
    if (!tracking) return;
    keyboardOpenAtStart = isEditableFocused();
    startedOnExcluded = startsOnExcludedTarget(e.target);
    startX = e.touches[0]?.clientX ?? 0;
    startY = e.touches[0]?.clientY ?? 0;
  }

  function finish(e: TouchEvent, cancelled: boolean) {
    if (!tracking) return;
    tracking = false;
    const t = e.changedTouches?.[0];
    const verdict = classifyDismissDrag({
      keyboardOpenAtStart,
      startedOnExcluded,
      selecting: hasActiveTextSelection(),
      dx: t ? t.clientX - startX : 0,
      dy: t ? t.clientY - startY : 0,
      cancelled,
    });
    if (verdict !== 'dismiss') {
      // Only a stroke that began with the keyboard up is worth a line: every other scroll is noise.
      if (keyboardOpenAtStart) Log.d('keyboardDismiss', `kept the keyboard (${verdict})`);
      return;
    }
    Log.d('keyboardDismiss', 'downward drag with the keyboard open: closing it');
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  }

  const end = (e: TouchEvent) => finish(e, false);
  const cancel = (e: TouchEvent) => finish(e, true);
  node.addEventListener('touchstart', onStart, { passive: true });
  node.addEventListener('touchend', end, { passive: true });
  node.addEventListener('touchcancel', cancel, { passive: true });
  return {
    destroy() {
      node.removeEventListener('touchstart', onStart);
      node.removeEventListener('touchend', end);
      node.removeEventListener('touchcancel', cancel);
    },
  };
}
