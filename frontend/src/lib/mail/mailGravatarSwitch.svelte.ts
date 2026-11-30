import { SvelteMap } from 'svelte/reactivity';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import { stopMailGravatarAsks } from './mailGravatarFaces.svelte';

/**
 * "PHOTOS GRAVATAR DES EXPEDITEURS" - ONE SWITCH PER ACCOUNT, PER DEVICE, ON BY DEFAULT
 * (owner, 2026-11-30: *"J'aimerais que ce soit pratique comme GMail"*; docs/wiki/mail-client.md D14,
 * charter principle 3: switched off in one gesture).
 *
 * ON by default, so the storage holds only the OFF: `'0'` under `ACCOUNT_KEY.mailGravatar`, kept on
 * purpose when a mailbox is closed or the member signs out (an opt-out survives them); only the
 * account's deletion sweeps it. Reactive: the
 * settings row and every sender face read the same value. Turning it OFF also drops every ask
 * waiting or in flight (`stopMailGravatarAsks`), so no hash leaves after the gesture.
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
  if (!on) stopMailGravatarAsks();
}
