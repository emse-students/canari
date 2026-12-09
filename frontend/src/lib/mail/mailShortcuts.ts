/** The part of a keyboard event the shortcuts read. */
export interface ShortcutEvent {
  key: string;
  target: EventTarget | null;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
  /** The key is HELD down: an auto-repeat, not a new press. */
  repeat?: boolean;
}

/** Whether the machine is a Mac (where the key labelled "delete" sends `Backspace`). */
function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);
}

/** The key that trashes a mail on this platform: `Delete`, or `Backspace` on a Mac. */
export function deleteShortcutKey(mac = isMacPlatform()): 'Delete' | 'Backspace' {
  return mac ? 'Backspace' : 'Delete';
}

/** Whether `target` takes typed text (an input, a textarea, a select, an editable region). */
function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  if (el.isContentEditable) return true;
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

/**
 * What a key asks of the Mail screen (desktop). The screen only dispatches: WHICH key means what is
 * decided here, once, and tested (`mailShortcuts.test.ts`).
 */
export type MailKeyAction =
  | 'select_all'
  | 'escape'
  | 'trash'
  | 'archive'
  | 'unread'
  | 'read'
  | 'reply'
  | 'reply_all'
  | 'forward'
  | 'compose'
  | 'search'
  | 'next'
  | 'previous'
  | 'help';

/** Plain letters (no modifier, no Shift): the action each asks. */
const LETTER_KEYS: Readonly<Record<string, MailKeyAction>> = {
  e: 'archive',
  r: 'reply',
  a: 'reply_all',
  f: 'forward',
  c: 'compose',
  j: 'next',
  k: 'previous',
};

/** Shift + letter: the action each asks. */
const SHIFT_LETTER_KEYS: Readonly<Record<string, MailKeyAction>> = {
  u: 'unread',
  i: 'read',
};

/** Whether `target` sits in a dialog or a menu: those own their keys, the list must not act behind them. */
function inOverlay(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  return el.closest('[role="dialog"],[role="alertdialog"],[role="menu"],dialog') !== null;
}

/**
 * The action `event` asks of the Mail screen, or `null`: Ctrl/Cmd+A select all, Escape, Delete (or
 * Backspace on a Mac) trash, E archive, Shift+U unread, Shift+I read, R reply, A reply all, F
 * forward, C compose, / search, J next, K previous, ? help. A held key (`repeat`) acts once: only J and K repeat. Nothing while a field has focus (a
 * letter there is typed text: Backspace must never trash a mail), inside a dialog or a menu, after
 * the event was handled, or with a modifier a shortcut does not use.
 */
export function mailKeyAction(event: ShortcutEvent, mac = isMacPlatform()): MailKeyAction | null {
  const action = rawKeyAction(event, mac);
  if (action !== null && event.repeat && !REPEATABLE.has(action)) return null;
  return action;
}

/** Only moving and the harmless ones may auto-repeat: a held Delete or E must not act on a whole run of mails. */
const REPEATABLE: ReadonlySet<MailKeyAction> = new Set(['next', 'previous']);

function rawKeyAction(event: ShortcutEvent, mac: boolean): MailKeyAction | null {
  if (event.defaultPrevented || isTypingTarget(event.target) || inOverlay(event.target))
    return null;
  const key = event.key;
  const letter = key.length === 1 ? key.toLowerCase() : key;
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && letter === 'a') {
    return 'select_all';
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (key === 'Escape') return 'escape';
  if (key === '?') return 'help';
  if (key === '/') return 'search';
  if (event.shiftKey) return SHIFT_LETTER_KEYS[letter] ?? null;
  if (key === deleteShortcutKey(mac)) return 'trash';
  return LETTER_KEYS[letter] ?? null;
}

/** The conversations a shortcut acts on: the ones selected, else the one open. */
export function shortcutTargets(state: {
  selected: readonly string[];
  openId: string | null;
}): string[] {
  if (state.selected.length > 0) return [...state.selected];
  return state.openId ? [state.openId] : [];
}

/**
 * The conversations the Delete key trashes: the ones selected, else the one open. Empty when the key
 * is not the platform's delete key (see {@link mailKeyAction}).
 */
export function deleteShortcutIds(
  event: ShortcutEvent,
  state: { selected: readonly string[]; openId: string | null },
  mac = isMacPlatform()
): string[] {
  return mailKeyAction(event, mac) === 'trash' ? shortcutTargets(state) : [];
}

/**
 * The conversation to open once `removed` leave `listed` (newest first): the one that took the place
 * of the first removed row (the next one down), else the one above, else `null`.
 */
export function nextConversationId(
  listed: readonly string[],
  removed: readonly string[]
): string | null {
  const first = listed.findIndex((id) => removed.includes(id));
  if (first < 0) return null;
  const rest = listed.filter((id) => !removed.includes(id));
  return rest[Math.min(first, rest.length - 1)] ?? null;
}

/**
 * The shortcuts the help sheet lists, in order: the action and the keys that press it. Ctrl is Cmd
 * on a Mac; the Delete entry is named by {@link deleteShortcutKey}, so it is not here.
 */
export const MAIL_SHORTCUT_HELP: readonly { action: MailKeyAction; keys: string }[] = [
  { action: 'select_all', keys: 'Ctrl+A' },
  { action: 'escape', keys: 'Esc' },
  { action: 'archive', keys: 'E' },
  { action: 'unread', keys: 'Shift+U' },
  { action: 'read', keys: 'Shift+I' },
  { action: 'reply', keys: 'R' },
  { action: 'reply_all', keys: 'A' },
  { action: 'forward', keys: 'F' },
  { action: 'compose', keys: 'C' },
  { action: 'search', keys: '/' },
  { action: 'next', keys: 'J' },
  { action: 'previous', keys: 'K' },
  { action: 'help', keys: '?' },
];
