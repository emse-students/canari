import { Log } from '$lib/utils/Log';
import { takeDownMailNotices } from './mailNotify';
import {
  EMPTY_SHOWN_LIST,
  mailShownAdded,
  mailShownCleared,
  mailShownListed,
  mailShownRead,
  mailShownText,
  type MailNoticePlan,
  type MailShownList,
} from './mailShownRules';

/**
 * THE MAIL NOTICES THE PAGE'S WATCHER SHOWS ON iOS, AND WHEN EACH ONE GOES
 * (docs/wiki/mail-client-transport.md#a-notice-goes-when-its-mail-is-read-2026-12-01).
 *
 * The page posts a notice per new mail through the notification plugin, in the foreground and in a
 * `BGAppRefreshTask` run, and the delta looks only ABOVE the cursor: a mail read in the webmail, on
 * another device or in Canari's web client left its notice in the Notification Center for good.
 * The design is Android's native one (`mail/MailShown.kt`), in the page; the pure rules are
 * `mailShownRules.ts`, this module is the file, its lock and the take-down:
 *
 * - **The list.** The ids of the notices posted, written BEFORE they are posted, durable beside the
 *   cursor (`mail_watch/page_shown_<id>.json`, `mail_watch.rs`): a page killed between the two leaves
 *   an id whose take-down is a no-op, never a notice nothing will take down. A FLOOD (one notice for
 *   many mails) is kept as one group: its notice goes once none of its mails is still unread.
 * - **The recheck** (`MailWatcher.recheckShown`) asks which listed ids are still unread in the inbox
 *   at every read of the delta, and {@link ShownMailNotices.clear} takes the others down.
 * - **An id leaves the list only once its notice was taken down**: a take-down the plugin failed
 *   keeps its ids, and the next recheck (or the next end of the client) asks again.
 * - **A list that could not be READ is never written over**: a failed read is not "no list", and
 *   writing the empty list over it would orphan every notice it names.
 * - **One lock per account** ({@link onListLock}): every read-then-write of the file - a post's
 *   listing, a recheck's clear, the forget, the end of the client - runs in order, so the forget's
 *   take-down and erasure can never interleave with a recheck or a post of the watcher's chain.
 * - **No reconciliation with the Notification Center.** iOS tells the plugin nothing when the reader
 *   swipes a notice away or taps it, and the list is never compared with `getDelivered`: an id whose
 *   notice is gone stays until its mail is read, deleted or moved, and its take-down is then a no-op -
 *   one id in one request, never a notice left up. Nothing reads the center, so nothing races a post.
 */

/** What a read of the list's file gave: its text (`null`: no file), or a failure to read it. */
export type ShownRead = { kind: 'read'; raw: string | null } | { kind: 'failed' };

/** Where the list's text is kept. `read` and `write` log their own failure and never throw. */
export interface MailShownStore {
  read(userId: string): Promise<ShownRead>;
  /** `true` when the text is durably written. */
  write(userId: string, raw: string): Promise<boolean>;
}

/** The app's file, beside the cursor (`mail_watch_shown_read` / `_write`, `mail_watch.rs`). */
const nativeShownStore: MailShownStore = {
  async read(userId) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      return {
        kind: 'read',
        raw: await invoke<string | null>('mail_watch_shown_read', { userId }),
      };
    } catch (err) {
      Log.w('MAIL-WATCH', `ERROR: the shown list could not be read (${String(err)})`);
      return { kind: 'failed' };
    }
  },
  async write(userId, raw) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('mail_watch_shown_write', { userId, value: raw });
      return true;
    } catch (err) {
      Log.w('MAIL-WATCH', `ERROR: the shown list could not be written (${String(err)})`);
      return false;
    }
  },
};

/** How one {@link ShownMailNotices.clear} ended. */
type ClearOutcome =
  /** `notices` notices were taken down (the flood notice counts one) and the list shortened. */
  | { kind: 'cleared'; notices: number }
  /** Nothing was taken down and the list is unchanged (said at ERROR where it failed). */
  | { kind: 'failed' };

/** The notices one page shows, as the watcher uses them (`MailWatcherDeps.shown`). */
export interface ShownMailNotices {
  /** Every listed id: what the recheck asks about (`[]` when the list could not be read). */
  listed(): Promise<number[]>;
  /** Takes down the notices of `gone` (read, deleted or moved) and drops them from the list. */
  clear(gone: readonly number[]): Promise<ClearOutcome>;
  /** Lists what `plan` is about to post: called BEFORE the post (`postMailNotices`). */
  list(plan: MailNoticePlan): Promise<void>;
}

/** The take-down of `userId`'s notices, injected so a test sees it; the plugin's by default. */
export type TakeDown = (itemIds: readonly number[], flood: boolean) => Promise<boolean>;

/** The plugin's take-down of `userId`'s notices - resolved only when one is asked. */
function pluginTakeDown(userId: string): TakeDown {
  return (itemIds, flood) => takeDownMailNotices(userId, itemIds, flood);
}

/** The tail of each account's lock. */
const locks = new Map<string, Promise<unknown>>();

/**
 * Runs `op` once every earlier op on `userId`'s list has settled: ONE read-then-write at a time, so
 * no op reads a list another is about to rewrite. Its result (or throw) is `op`'s.
 */
export function onListLock<T>(userId: string, op: () => Promise<T>): Promise<T> {
  const next = (locks.get(userId) ?? Promise.resolve()).then(op);
  const tail = next.catch(() => undefined);
  locks.set(userId, tail);
  void tail.then(() => {
    if (locks.get(userId) === tail) locks.delete(userId);
  });
  return next;
}

/** The list, or `null` when it could not be read (an unreadable TEXT reads as empty, said here). */
async function load(userId: string, store: MailShownStore): Promise<MailShownList | null> {
  const read = await store.read(userId);
  if (read.kind === 'failed') return null;
  const list = mailShownRead(read.raw);
  if (list === null) {
    Log.w(
      'MAIL-WATCH',
      'ERROR: the shown list is unreadable or of another version - read as empty'
    );
    return EMPTY_SHOWN_LIST;
  }
  return list;
}

/**
 * The list of `userId`'s page notices, kept in `store` (the app's file). Called from the watcher's
 * ONE delta chain (`MailWatcher.readAndNotify`), and each op holds the account's lock.
 */
export function pageShownNotices(
  userId: string,
  store: MailShownStore = nativeShownStore,
  takeDown: TakeDown = pluginTakeDown(userId)
): ShownMailNotices {
  return {
    listed: () =>
      onListLock(userId, async () => {
        const list = await load(userId, store);
        return list ? mailShownListed(list) : [];
      }),
    clear: (gone) =>
      onListLock(userId, async (): Promise<ClearOutcome> => {
        const list = await load(userId, store);
        if (list === null) {
          Log.w('MAIL-WATCH', 'ERROR: the shown list could not be read - nothing taken down');
          return { kind: 'failed' };
        }
        const cleared = mailShownCleared(list, gone);
        const notices = cleared.takeDown.length + (cleared.floodGone ? 1 : 0);
        // Taken down FIRST, the list shortened second, and only if the take-down was done: an id
        // leaves the list only once its notice is gone, so a failure is asked again next time.
        if (notices > 0 && !(await takeDown(cleared.takeDown, cleared.floodGone))) {
          Log.w('MAIL-WATCH', `ERROR: ${notices} notice(s) not taken down - they stay listed`);
          return { kind: 'failed' };
        }
        if (!(await store.write(userId, mailShownText(cleared.list)))) {
          Log.w(
            'MAIL-WATCH',
            'ERROR: the shown list was not shortened - the next recheck asks again'
          );
        }
        return { kind: 'cleared', notices };
      }),
    list: (plan) =>
      onListLock(userId, async () => {
        const list = await load(userId, store);
        if (list === null) {
          Log.w(
            'MAIL-WATCH',
            `ERROR: the shown list could not be read - ${plan.ids.length} notice(s) posted UNTRACKED, the list is not written over`
          );
          return;
        }
        const added = mailShownAdded(list, plan);
        let next = added.list;
        if (added.pushedOut.length > 0) {
          if (await takeDown(added.pushedOut, false)) {
            Log.i(
              'MAIL-WATCH',
              `${added.pushedOut.length} oldest notice(s) taken down: the list is at its cap`
            );
          } else {
            // Kept beyond the cap rather than orphaned: the next recheck takes them down when read.
            Log.w(
              'MAIL-WATCH',
              `ERROR: ${added.pushedOut.length} notice(s) beyond the cap not taken down - they stay listed`
            );
            next = { ids: [...added.pushedOut, ...added.list.ids], flood: added.list.flood };
          }
        }
        if (!(await store.write(userId, mailShownText(next)))) {
          Log.w(
            'MAIL-WATCH',
            `ERROR: ${plan.ids.length} notice(s) posted UNTRACKED - they will not be taken down when read`
          );
        }
      }),
  };
}

/**
 * Takes down every notice `userId`'s list names and empties it - the mail client ends (a Canari
 * sign-out, an account switch, the server's mail off: `endCurrent`), and no watcher of that account
 * will take them down after this. A take-down that failed keeps the list, for the next end or the
 * next recheck. Never throws.
 */
export function endShownMailNotices(
  userId: string,
  store: MailShownStore = nativeShownStore,
  takeDown: TakeDown = pluginTakeDown(userId)
): Promise<void> {
  return onListLock(userId, async () => {
    const list = await load(userId, store);
    if (list === null) {
      Log.w('MAIL-WATCH', 'ERROR: the shown list could not be read - its notices stay up');
      return;
    }
    if (list.ids.length === 0 && list.flood.length === 0) return;
    if (!(await takeDown(list.ids, list.flood.length > 0))) {
      Log.w('MAIL-WATCH', 'ERROR: the shown notices were not taken down - the list is kept');
      return;
    }
    if (!(await store.write(userId, mailShownText(EMPTY_SHOWN_LIST)))) {
      Log.w('MAIL-WATCH', 'ERROR: the shown list was not emptied - its ids are asked again later');
    }
    Log.i('MAIL-WATCH', `the mail client ended: ${list.ids.length} shown notice(s) taken down`);
  });
}

/**
 * The list goes with the cursor (the switch off, D8, the account's local wipe -
 * `forgetNativeMailWatch`): its notices are taken down, then `forget` erases the native state (the
 * file with it), all under the account's lock so no recheck or post interleaves. A take-down that
 * failed writes the list BACK after the erasure, so the ids are not orphaned: a later end of the
 * client or a watcher's recheck asks again. Never throws.
 */
export function forgetShownMailNotices(
  userId: string,
  forget: () => Promise<void>,
  store: MailShownStore = nativeShownStore,
  takeDown: TakeDown = pluginTakeDown(userId)
): Promise<void> {
  return onListLock(userId, async () => {
    const list = await load(userId, store);
    if (list === null) {
      Log.w('MAIL-WATCH', 'ERROR: the shown list could not be read - its notices stay up');
      await forget();
      return;
    }
    const any = list.ids.length > 0 || list.flood.length > 0;
    const done = !any || (await takeDown(list.ids, list.flood.length > 0));
    await forget();
    if (!done) {
      Log.w(
        'MAIL-WATCH',
        'ERROR: the shown notices were not taken down - the list is written back'
      );
      await store.write(userId, mailShownText(list));
      return;
    }
    if (any) Log.i('MAIL-WATCH', `the shown list goes: ${list.ids.length} notice(s) taken down`);
  });
}
