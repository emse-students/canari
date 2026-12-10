import { SvelteMap } from 'svelte/reactivity';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import {
  DEFAULT_MAIL_SWIPE_SETTING,
  parseMailSwipeChoice,
  type MailSwipeChoice,
  type MailSwipeSetting,
} from './mailGestures';

/**
 * WHAT EACH SWIPE OF A MAIL ROW DOES - ONE SETTING PER ACCOUNT, PER DEVICE (owner, 2026-12-10;
 * docs/wiki/decisions/2026-12-10/mail-swipe-actions-are-a-setting.md).
 *
 * Kept in `localStorage` like the other mail preferences (none of them sync). Absent, unreadable or
 * malformed storage reads as the DEFAULT, which is the swipe as it was before the setting: a broken
 * value never disables a gesture. Reactive: the settings rows and the list read the same value.
 */

const values = new SvelteMap<string, MailSwipeSetting>();

/** The stored setting of `userId`, each side falling back to its default when unreadable. */
function readStored(userId: string, store: Storage): MailSwipeSetting {
  try {
    const raw = store.getItem(ACCOUNT_KEY.mailSwipe(userId));
    if (raw === null) return DEFAULT_MAIL_SWIPE_SETTING;
    const parsed = JSON.parse(raw) as { left?: unknown; right?: unknown };
    const left = parseMailSwipeChoice(parsed?.left);
    const right = parseMailSwipeChoice(parsed?.right);
    if (left === null || right === null) {
      Log.w('MAIL-UI', 'ERROR: a stored swipe choice is unknown - the default side is used');
    }
    return {
      left: left ?? DEFAULT_MAIL_SWIPE_SETTING.left,
      right: right ?? DEFAULT_MAIL_SWIPE_SETTING.right,
    };
  } catch (err) {
    Log.w('MAIL-UI', `ERROR: the swipe setting could not be read - defaults used (${String(err)})`);
    return DEFAULT_MAIL_SWIPE_SETTING;
  }
}

/** The swipe setting of `userId` on this device. A pure read. */
export function mailSwipeSetting(userId: string, store: Storage = localStorage): MailSwipeSetting {
  return values.get(userId) ?? readStored(userId, store);
}

/** Sets one side of `userId`'s swipe on this device. */
export function setMailSwipeChoice(
  userId: string,
  side: keyof MailSwipeSetting,
  choice: MailSwipeChoice,
  store: Storage = localStorage
): void {
  const next = { ...mailSwipeSetting(userId, store), [side]: choice };
  Log.i('MAIL-UI', `the ${side} swipe is now: ${choice}`);
  values.set(userId, next);
  try {
    store.setItem(ACCOUNT_KEY.mailSwipe(userId), JSON.stringify(next));
  } catch (err) {
    Log.w('MAIL-UI', `ERROR: the swipe setting could not be saved (${String(err)})`);
  }
}

/**
 * Drops the in-memory setting of `userId` (the account was erased): the next read goes to the storage,
 * which no longer holds it, so the DEFAULT swipe applies again.
 */
export function forgetMailSwipeSetting(userId: string): void {
  Log.d('MAIL-UI', 'the in-memory swipe setting is forgotten');
  values.delete(userId);
}

/**
 * Another tab wrote (or cleared) the storage: this document's copy is re-read, so a list open here
 * follows a change made in the settings of another tab. `key === null` is `localStorage.clear()`.
 */
export function onMailSwipeStorageEvent(
  event: Pick<StorageEvent, 'key'>,
  store: Storage = localStorage
): void {
  const prefix = ACCOUNT_KEY.mailSwipe('');
  if (event.key === null) {
    Log.d('MAIL-UI', 'the storage was cleared - the swipe settings are forgotten');
    values.clear();
    return;
  }
  if (!event.key.startsWith(prefix)) return;
  const userId = event.key.slice(prefix.length);
  Log.d('MAIL-UI', 'the swipe setting changed in another tab - it is read again');
  values.set(userId, readStored(userId, store));
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => onMailSwipeStorageEvent(event));
}
