import { Log } from '$lib/utils/Log';

/** The part of a keyboard event the Delete shortcut reads. */
export interface ShortcutEvent {
  key: string;
  target: EventTarget | null;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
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
 * The conversations the Delete key trashes: the ones selected, else the one open. Empty when the key
 * is not the platform's delete key, a modifier is held, the event was handled, or a field has focus
 * (a Backspace there erases a letter - it must never trash a mail).
 */
export function deleteShortcutIds(
  event: ShortcutEvent,
  state: { selected: readonly string[]; openId: string | null },
  mac = isMacPlatform()
): string[] {
  if (event.key !== deleteShortcutKey(mac)) return [];
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.defaultPrevented) {
    return [];
  }
  if (isTypingTarget(event.target)) {
    Log.d('MAIL-UI', 'the delete key is ignored: a field has focus');
    return [];
  }
  if (state.selected.length > 0) return [...state.selected];
  return state.openId ? [state.openId] : [];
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
