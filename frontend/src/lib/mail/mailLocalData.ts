import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import { eraseMailLocalDrafts } from './mailLocalDraft';
import { forgetNativeMailWatch } from './mailWatchCursor';

/**
 * WHAT THE MAIL CLIENT KEEPS ON THE DEVICE, AND THE ONE ERASURE THAT MAY TOUCH IT
 * (docs/wiki/mail-client.md D8).
 *
 * An account the school closed erases, on the device, the mail data and NOTHING ELSE: this is an
 * ALLOWLIST of the keys the erasure may remove, never a prefix or a pattern, so the erasure cannot
 * reach a key the mail client did not write. Lot 2 keeps the sealed password at rest; lot 4 adds the
 * new-mail watcher's cursor (an address and an item id, never a subject or a sender) and the
 * account's "Notifications de nouveaux mails" switch. The Gravatar switch's OFF (D14) is deliberately NOT
 * here: an opt-out survives a closed mailbox. The rest of the mail store lives in memory
 * (`MailStore.reset`). A later lot that persists mail (a cached list, a draft) adds its key HERE, and
 * `mailLocalData.test.ts` asserts the list is exactly what the module says.
 */

/** Every `localStorage` key of `userId` that holds mail data. */
export function mailLocalKeys(userId: string): string[] {
  return [
    ACCOUNT_KEY.mailSealedPassword(userId),
    ACCOUNT_KEY.mailWatchCursor(userId),
    ACCOUNT_KEY.mailNotifications(userId),
  ];
}

/**
 * Removes {@link mailLocalKeys} of `userId` from `store`, and only those. Returns the keys that were
 * there and are now gone (for the caller's log and its test).
 */
export function eraseMailLocalData(userId: string, store: Storage = localStorage): string[] {
  const removed: string[] = [];
  for (const key of mailLocalKeys(userId)) {
    if (store.getItem(key) === null) continue;
    store.removeItem(key);
    removed.push(key);
  }
  // The kept mails being written (`mailLocalDraft.ts`) go with the mailbox: one key per composer slot,
  // erased by their own account-scoped prefix (never a wider pattern), winning over a write in flight.
  removed.push(...eraseMailLocalDrafts(userId, store));
  Log.i('MAIL', `the mailbox is closed: ${removed.length} mail entries erased on this device`);
  // The apps keep the watcher's cursor in a native file (`mail_watch.rs`): erased with the rest.
  void forgetNativeMailWatch(userId);
  return removed;
}
