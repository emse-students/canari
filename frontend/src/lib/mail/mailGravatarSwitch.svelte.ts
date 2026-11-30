import { SvelteMap } from 'svelte/reactivity';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';

/**
 * "PHOTOS GRAVATAR DES EXPEDITEURS" - ONE SWITCH PER ACCOUNT, PER DEVICE, ON BY DEFAULT
 * (owner, 2026-11-30: *"J'aimerais que ce soit pratique comme GMail"*; docs/wiki/mail-client.md D14,
 * charter principle 3: switched off in one gesture).
 *
 * ON by default, so the storage holds only the OFF: `'0'` under `ACCOUNT_KEY.mailGravatar`, one of
 * the D8 keys (a closed mailbox forgets it, and the next reader starts on again). Reactive: the
 * settings row and every sender face read the same value.
 */

const values = new SvelteMap<string, boolean>();

/**
 * Whether `userId` wants the Gravatar of a non-member sender on this device. A PURE read: the value
 * this document set, else the storage's (absent = on). An unreadable storage is treated as OFF - the
 * direction that sends nothing to anyone.
 */
export function mailGravatarWanted(userId: string, store: Storage = localStorage): boolean {
  const known = values.get(userId);
  if (known !== undefined) return known;
  try {
    return store.getItem(ACCOUNT_KEY.mailGravatar(userId)) !== '0';
  } catch (err) {
    Log.w(
      'MAIL-FACE',
      `ERROR: the Gravatar switch could not be read - treated as off (${String(err)})`
    );
    return false;
  }
}

/** Turns `userId`'s Gravatar switch on or off on this device. */
export function setMailGravatarWanted(
  userId: string,
  on: boolean,
  store: Storage = localStorage
): void {
  Log.i('MAIL-FACE', `sender Gravatars switched ${on ? 'on' : 'off'}`);
  if (on) store.removeItem(ACCOUNT_KEY.mailGravatar(userId));
  else store.setItem(ACCOUNT_KEY.mailGravatar(userId), '0');
  values.set(userId, on);
}

/**
 * Forgets what this module read for `userId` - the D8 erasure removed the key underneath it, so the
 * next read is the storage's (on).
 */
export function forgetMailGravatarSwitch(userId: string): void {
  values.delete(userId);
}
