/**
 * Global in-app notice store ("toast"), ONE small pill at a time (owner decision 2026-12-10,
 * `docs/wiki/decisions/2026-12-10/discreet-notices.md`).
 *
 * Usage: call `showToast(message)` (an error) or `showToast(message, 'info')` (a plain notice) from
 * anywhere; ToastContainer in +layout.svelte draws the current one and this store ends it.
 *
 * THERE IS NEVER A STACK: a new notice REPLACES the one showing, and the old one's timer dies with
 * it. A pinned error (the page no longer works while it still looks alive) is the one exception: it
 * is replaced only by another pinned one, and a notice that arrives meanwhile is dropped and said.
 */
import { m } from '$lib/paraglide/messages';
import { Log } from '$lib/utils/Log';
import { playErrorSoundForUserAction } from '$lib/utils/appSound';

/** One button a notice carries - the "Undo" of a change that saved at once, the "Retry" of a failure. */
export interface ToastAction {
  /** Localized button text. */
  label: string;
  /** Runs once, then the notice closes. */
  run: () => void;
}

export interface Toast {
  id: number;
  message: string;
  /** `error` (assertive, stays longer) or `info` (a short confirmation, polite). */
  type: 'error' | 'info';
  /** ONE action at most. */
  action?: ToastAction;
  /** `true` for a pinned error: only its action ends it, a tap on the pill does nothing. */
  pinned?: boolean;
  /** Runs when the READER taps the pill away; never on a timeout, the action or a replacement. */
  onDismiss?: () => void;
}

/** What a caller may say about a notice besides its text and kind. */
export interface ToastOptions {
  /** Overrides the default stay of the kind ({@link NOTICE_MS}, {@link ERROR_MS}, {@link UNDO_TOAST_MS}). */
  durationMs?: number;
  /** ONE action; a plain notice carrying one stays {@link UNDO_TOAST_MS}. */
  action?: ToastAction;
  /** An error no timeout and no tap ends: only `action` does. Needs an action. */
  pinned?: boolean;
  /** Runs only when the reader taps the pill away (an answer by dismissal), never on a timeout. */
  onDismiss?: () => void;
}

/** How long a plain confirmation stays: long enough to read two or three words, no longer. */
export const NOTICE_MS = 1500;
/** How long an error stays (a tap closes it sooner): it explains something that did not work. */
export const ERROR_MS = 5000;
/** How long an "Undo" stays offered: it asks for a decision, so longer than a plain notice. */
export const UNDO_TOAST_MS = 5000;

let _current = $state<Toast | null>(null);
let _nextId = 0;
let _timer: ReturnType<typeof setTimeout> | null = null;

/** Reactive current notice (read by ToastContainer); `null` when none is up. */
export const toastStore = {
  get current(): Toast | null {
    return _current;
  },
  /** The same, as a list of zero or one - for readers that iterate. NEVER more than one. */
  get toasts(): Toast[] {
    return _current ? [_current] : [];
  },
};

function clearTimer(): void {
  if (_timer !== null) clearTimeout(_timer);
  _timer = null;
}

/**
 * Show a notice, replacing the one showing. Safe to call from any context (components, stores,
 * composables). An `error` (the default) stays {@link ERROR_MS} and asks for the error sound; an
 * `info` stays {@link NOTICE_MS}, or {@link UNDO_TOAST_MS} when it carries an action.
 */
export function showToast(
  message: string,
  type: Toast['type'] = 'error',
  options: ToastOptions = {}
): void {
  const { action, pinned = false } = options;
  if (_current?.pinned && !pinned) {
    Log.w('TOAST', 'a notice arrived while a pinned error is up - dropped, the pinned one stays');
    return;
  }
  if (pinned && !action) {
    Log.w(
      'TOAST',
      'ERROR: a pinned notice without an action can never close - shown as a plain error'
    );
  }
  const id = _nextId++;
  const isPinned = pinned && !!action;
  const stay =
    options.durationMs ?? (type === 'error' ? ERROR_MS : action ? UNDO_TOAST_MS : NOTICE_MS);
  Log.d('TOAST', `show ${type}${isPinned ? ' (pinned)' : ''}${action ? ' with an action' : ''}`);
  clearTimer();
  _current = { id, message, type, action, pinned: isPinned, onDismiss: options.onDismiss };
  if (type === 'error') playErrorSoundForUserAction();
  if (!isPinned) _timer = setTimeout(() => dismissToast(id), stay);
}

/**
 * Announce a change that ALREADY saved, with an "Undo" button that runs `undo`.
 *
 * The change is never held back waiting for the notice to expire: undoing is a second, inverse
 * write, so closing the page while the notice is up loses nothing.
 */
export function showUndoToast(message: string, undo: () => void): void {
  showToast(message, 'info', { action: { label: m.common_undo_label(), run: undo } });
}

/** Immediately remove the notice with this id (a no-op when a newer one replaced it). */
export function dismissToastByReader(id: number): void {
  if (_current?.id !== id) return;
  Log.d('TOAST', 'the reader tapped the pill away');
  const { onDismiss } = _current;
  dismissToast(id);
  onDismiss?.();
}

/** Ends a pill by its id (the timer, the action); a no-op when it is no longer the current one. */
export function dismissToast(id: number): void {
  if (_current?.id !== id) return;
  clearTimer();
  _current = null;
}

/**
 * The duration of the pill's entrance and exit: `ms`, or 0 under `prefers-reduced-motion: reduce`
 * (nothing flies or fades then - the pill simply appears and goes). Read each time a pill appears,
 * so a setting changed while the app runs is honoured.
 */
export function noticeMotionMs(ms: number): number {
  const reduce =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return reduce ? 0 : ms;
}
