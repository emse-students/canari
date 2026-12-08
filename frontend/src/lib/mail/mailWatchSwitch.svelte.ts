import { SvelteMap } from 'svelte/reactivity';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';

/**
 * "NOTIFICATIONS DE NOUVEAUX MAILS" - ONE SWITCH PER ACCOUNT, PER DEVICE, OFF BY DEFAULT
 * (owner, 2026-11-27; docs/wiki/mail-client.md D11, charter principle 3: switched off in one gesture).
 *
 * Per DEVICE because what it costs is the device's: on Android a persistent connection and a
 * notification that stays shown, on an iPhone a background refresh. Kept in `localStorage` under the
 * account (`ACCOUNT_KEY.mailNotifications`), one of the D8 keys - a closed mailbox forgets it too.
 * Reactive: the controller (`mailWatch.svelte.ts`) and the settings row read the same value.
 */

const values = new SvelteMap<string, boolean>();

/**
 * Whether `userId` wants new-mail notifications on this device. A PURE read - it writes nothing, so a
 * `$derived` may call it: the value this document set ({@link setMailNotificationsWanted}), else the
 * storage's. Reactive through the map: a later set (or {@link forgetMailNotificationsSwitch}) re-runs
 * every reader.
 */
export function mailNotificationsWanted(userId: string, store: Storage = localStorage): boolean {
  const known = values.get(userId);
  if (known !== undefined) return known;
  try {
    return store.getItem(ACCOUNT_KEY.mailNotifications(userId)) === '1';
  } catch (err) {
    Log.w('MAIL-WATCH', `ERROR: the switch could not be read - treated as off (${String(err)})`);
    return false;
  }
}

/** Turns `userId`'s switch on or off on this device. */
export function setMailNotificationsWanted(
  userId: string,
  on: boolean,
  store: Storage = localStorage
): void {
  Log.i('MAIL-WATCH', `new-mail notifications switched ${on ? 'on' : 'off'}`);
  if (on) store.setItem(ACCOUNT_KEY.mailNotifications(userId), '1');
  else store.removeItem(ACCOUNT_KEY.mailNotifications(userId));
  values.set(userId, on);
  // A switch that was ever set settles the first-opening card for good.
  if (!promptAnswered(userId, store)) answerMailNotifPrompt(userId, store);
}

/**
 * Forgets what this module read for `userId` - the D8 erasure removed the key underneath it, so the
 * next read is the storage's (off).
 */
export function forgetMailNotificationsSwitch(userId: string): void {
  values.delete(userId);
  prompted.delete(userId);
}

/** The accounts whose first-opening card was answered in this document (reactive, like the switch). */
const prompted = new SvelteMap<string, boolean>();

/** Whether `userId` already answered the first-opening card, or ever set the switch, on this device. */
function promptAnswered(userId: string, store: Storage): boolean {
  const known = prompted.get(userId);
  if (known !== undefined) return known;
  try {
    return store.getItem(ACCOUNT_KEY.mailNotifPrompt(userId)) === '1';
  } catch (err) {
    // Unreadable: treated as answered, so a broken storage never nags at every opening.
    Log.w('MAIL-WATCH', `ERROR: the first-opening card state could not be read (${String(err)})`);
    return true;
  }
}

/**
 * Whether the first-opening card "be told of new mail?" is due: the switch is off AND was never set
 * nor the card answered on this device. DURABLE state, no timer: a pure read, so a `$derived` may call it.
 */
export function mailNotifPromptDue(userId: string, store: Storage = localStorage): boolean {
  return !mailNotificationsWanted(userId, store) && !promptAnswered(userId, store);
}

/** Records that `userId` answered the first-opening card ("later" or a turn-on): never shown again. */
export function answerMailNotifPrompt(userId: string, store: Storage = localStorage): void {
  Log.i('MAIL-WATCH', 'the first-opening notification card is answered - never shown again');
  prompted.set(userId, true);
  try {
    store.setItem(ACCOUNT_KEY.mailNotifPrompt(userId), '1');
  } catch (err) {
    Log.w('MAIL-WATCH', `ERROR: the card's answer was not kept on this device (${String(err)})`);
  }
}

/**
 * Turning the switch on, the ONE gesture the settings row and the first-opening card share: asks the
 * OS or browser notification permission FROM this gesture (never from the watcher), turns the switch
 * on when granted, and returns `'blocked'` when the device refuses (the switch stays off).
 */
export async function turnOnMailNotifications(
  userId: string,
  askPermission: () => Promise<boolean>,
  store: Storage = localStorage
): Promise<'on' | 'blocked'> {
  Log.d('MAIL-WATCH', 'turning the new-mail notifications on: asking the permission');
  if (!(await askPermission())) {
    Log.i('SETTINGS', 'new-mail notifications not turned on: the device refuses notifications');
    return 'blocked';
  }
  setMailNotificationsWanted(userId, true, store);
  return 'on';
}
