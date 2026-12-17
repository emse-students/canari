/**
 * Global in-app notice store ("toast"), ONE small pill at a time (owner decision 2026-12-10,
 * `docs/wiki/decisions/2026-12-10/every-notice-is-a-small-pill-and-a-sent-mail-can-be-taken-back.md`).
 *
 * Usage: call `showToast(message)` (an error) or `showToast(message, 'info')` (a plain notice) from
 * anywhere; ToastContainer in +layout.svelte draws the current one and this store ends it.
 *
 * THERE IS NEVER A STACK: a new notice REPLACES the one showing, and the old one's timer dies with
 * it. Two exceptions: a pinned error (the page no longer works while it still looks alive) is
 * replaced only by another pinned one, a notice that arrives meanwhile is dropped and said; and a
 * pill carrying an ACTION (an Undo, a Retry) is HELD for its stay - what arrives meanwhile waits in
 * ONE slot behind it (an error before a plain notice) and shows the moment it ends, so the reader
 * is never denied the second of a decision and nothing important is lost.
 */
import { m } from '$lib/paraglide/messages';
import { Log } from '$lib/utils/Log';
import { playErrorSoundForUserAction } from '$lib/utils/appSound';

/** One button a notice carries - the "Undo" of a change that saved at once, the "Retry" of a failure. */
interface ToastAction {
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

/**
 * The FLOOR of a plain confirmation's stay (owner, 2026-12-17: "je n'ai meme pas le temps de lire"
 * at 1.5 s). A longer text stays longer, see {@link noticeStayMs}.
 */
export const NOTICE_MS = 3000;
/** The floor of an error's stay (a tap closes it sooner): it explains something that did not work. */
export const ERROR_MS = 5000;
/** Reading time added per word beyond the floor's budget, and the ceiling no text may exceed. */
export const NOTICE_WORD_MS = 300;
/** No computed stay exceeds this: a pill that must stay longer is an action or a pinned error. */
export const NOTICE_MAX_MS = 10000;
/** How long an "Undo" stays offered: it asks for a decision, so longer than a plain notice. */
export const UNDO_TOAST_MS = 5000;

let _current = $state<Toast | null>(null);
let _nextId = 0;
let _timer: ReturnType<typeof setTimeout> | null = null;
/** The ONE notice waiting behind a held pill (see the file header); `null` when none waits. */
/** When the running timer fires, and how much stay is left while the pill is paused. */
let _deadline = 0;
let _remainingMs: number | null = null;
let _queued: { message: string; type: Toast['type']; options: ToastOptions } | null = null;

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

/**
 * How long a pill stays when the caller says nothing: the kind's floor, or a second of settling
 * plus {@link NOTICE_WORD_MS} per word when the text is longer, never past {@link NOTICE_MAX_MS}.
 * Reading time follows the TEXT, not a constant tuned on the shortest message.
 */
export function noticeStayMs(message: string, floorMs: number): number {
  const words = message.trim().split(/\s+/).filter(Boolean).length;
  return Math.min(NOTICE_MAX_MS, Math.max(floorMs, 1000 + words * NOTICE_WORD_MS));
}

function clearTimer(): void {
  if (_timer !== null) clearTimeout(_timer);
  _timer = null;
}

/**
 * Show a notice, replacing the one showing - unless that one is pinned (this one is dropped) or held
 * behind an action (this one waits its turn). Safe to call from any context (components, stores,
 * composables). An `error` (the default) stays {@link ERROR_MS} and asks for the error sound; an
 * `info` stays {@link NOTICE_MS}, or {@link UNDO_TOAST_MS} when it carries an action.
 *
 * @returns the id of the pill now showing, or `null` when this notice was dropped or queued - the id
 *   lets an owner end its own pill ({@link dismissToast}), e.g. when its screen goes away.
 */
export function showToast(
  message: string,
  type: Toast['type'] = 'error',
  options: ToastOptions = {}
): number | null {
  const { action, pinned = false } = options;
  if (_current?.pinned && !pinned) {
    Log.w('TOAST', 'a notice arrived while a pinned error is up - dropped, the pinned one stays');
    return null;
  }
  if (pinned && !action) {
    Log.w(
      'TOAST',
      'ERROR: a pinned notice without an action can never close - shown as a plain error'
    );
  }
  const isPinned = pinned && !!action;
  if (_current?.action && !_current.pinned && !isPinned && !action) {
    // An error outranks a plain notice already waiting; otherwise the latest of a kind wins.
    if (!(_queued?.type === 'error' && type !== 'error')) {
      Log.d('TOAST', `a ${type} arrived while an action is on offer - queued behind it`);
      _queued = { message, type, options };
    } else {
      Log.d('TOAST', `a ${type} arrived behind a queued error - dropped, the error stays queued`);
    }
    return null;
  }
  const id = _nextId++;
  const stay =
    options.durationMs ??
    (action ? UNDO_TOAST_MS : noticeStayMs(message, type === 'error' ? ERROR_MS : NOTICE_MS));
  Log.d('TOAST', `show ${type}${isPinned ? ' (pinned)' : ''}${action ? ' with an action' : ''}`);
  clearTimer();
  _current = { id, message, type, action, pinned: isPinned, onDismiss: options.onDismiss };
  if (type === 'error') playErrorSoundForUserAction();
  _remainingMs = null;
  if (!isPinned) armTimer(id, stay);
  return id;
}

function armTimer(id: number, ms: number): void {
  _deadline = Date.now() + ms;
  _timer = setTimeout(() => dismissToast(id), ms);
}

/**
 * Stops the countdown while the reader's pointer is over the pill or it has the focus: a notice
 * being read is not a notice to take away. A no-op for a pinned pill (no timer) and a stale id.
 */
export function pauseToast(id: number): void {
  if (_current?.id !== id || _timer === null || _remainingMs !== null) return;
  _remainingMs = Math.max(0, _deadline - Date.now());
  clearTimer();
}

/** Resumes a paused countdown with what was left of it (see {@link pauseToast}). */
export function resumeToast(id: number): void {
  if (_current?.id !== id || _remainingMs === null) return;
  const left = _remainingMs;
  _remainingMs = null;
  // A floor of a second: leaving the pill must not take it away under the pointer's feet.
  armTimer(id, Math.max(1000, left));
}

/**
 * Says SEVERAL errors of one gesture as ONE pill (their sentences joined by a space). There is never
 * a stack, so calling {@link showToast} once per sentence would keep only the last and lose the
 * rest. Nothing is shown when `messages` is empty.
 */
export function showErrors(messages: readonly string[]): number | null {
  if (messages.length === 0) return null;
  return showToast(messages.join(' '));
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
  _remainingMs = null;
  _current = null;
  const next = _queued;
  _queued = null;
  if (next) {
    Log.d('TOAST', 'the held pill ended - the notice that waited shows now');
    showToast(next.message, next.type, next.options);
  }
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
