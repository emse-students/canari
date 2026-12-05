import { Log } from '$lib/utils/Log';
import { takeDownMailNotices, type MailNoticePlan } from './mailNotify';
import { itemNumber } from './mailWatchCursor';
import type { MessageSummary, Page } from './mailTypes';

/**
 * THE MAIL NOTICES THE PAGE'S WATCHER SHOWS ON iOS, AND WHEN EACH ONE GOES
 * (docs/wiki/mail-client-transport.md#a-notice-goes-when-its-mail-is-read-2026-12-01).
 *
 * The page posts a notice per new mail through the notification plugin, in the foreground and in a
 * `BGAppRefreshTask` run, and the delta looks only ABOVE the cursor: a mail read in the webmail, on
 * another device or in Canari's web client left its notice in the Notification Center for good.
 * The design is Android's native one (`mail/MailShown.kt`), in the page:
 *
 * - **The list.** The ids of the notices posted, written BEFORE they are posted, durable beside the
 *   cursor (`mail_watch/page_shown_<id>.json`, `mail_watch.rs`): a page killed between the two leaves
 *   an id whose take-down is a no-op, never a notice nothing will take down. A FLOOD (more than
 *   `MAX_SINGLE_NOTICES` at once, ONE notice) is kept as one group: its notice goes once none
 *   of its mails is still unread in the inbox, and a new flood replaces it, as its notice is replaced.
 * - **The recheck.** At every read of the delta - a run's start (the app back on screen) and each
 *   wake-up that reports a change, and each background refresh - ONE search asks which of exactly the
 *   listed ids are still unread in the inbox (`shownCheckRequest`, the query Android sends). A listed
 *   mail absent from the answer (deleted, moved) or present without the unread flag (read) has its
 *   notice taken down and leaves the list. No timer: the recheck rides the reads that already happen.
 * - **No reconciliation with the Notification Center.** iOS tells the plugin nothing when the reader
 *   swipes a notice away or taps it, and the list is never compared with `getDelivered`: an id whose
 *   notice is gone stays until its mail is read, deleted or moved, and its take-down is then a no-op -
 *   one id in one request, never a notice left up. Nothing reads the center, so nothing races a post.
 *
 * Every rule is pure here (`mailShownNotices.test.ts`); {@link pageShownNotices} is the file and the
 * take-down.
 */

/** The list: the single notices shown, and the mails the ONE flood notice stands for. */
export interface MailShownList {
  ids: number[];
  flood: number[];
}

/**
 * The most ids each half of the list follows - Android's `MAIL_SHOWN_CAP` and the delta's page size.
 * A single notice beyond it pushes the OLDEST out, and that one's notice is taken down with it, so
 * the list is always every notice the page may still be showing. A flood beyond it follows its
 * newest mails only: its notice goes once those are read.
 */
export const MAIL_SHOWN_CAP = 50;

/** The version of the list's text: another version is read as an empty list. */
const SHOWN_VERSION = 1;

const EMPTY: MailShownList = { ids: [], flood: [] };

/** The positive safe integers of `value`, each once; anything else dropped. */
function idsOf(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  return [...new Set(value.filter((v): v is number => Number.isSafeInteger(v) && v > 0))];
}

/**
 * The list `raw` holds; `null` when there is text that is not a list of this version (the caller says
 * so, and reads it as empty). No text is the empty list.
 */
export function mailShownRead(raw: string | null): MailShownList | null {
  if (raw === null) return EMPTY;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const o = parsed as { v?: unknown; ids?: unknown; flood?: unknown } | null;
  if (o?.v !== SHOWN_VERSION) return null;
  const ids = idsOf(o.ids);
  const flood = idsOf(o.flood ?? []);
  return ids && flood ? { ids, flood } : null;
}

/** The list's text. */
export function mailShownText(list: MailShownList): string {
  return JSON.stringify({ v: SHOWN_VERSION, ids: list.ids, flood: list.flood });
}

/** Every listed id, each once: what one recheck asks about. */
export function mailShownListed(list: MailShownList): number[] {
  return [...new Set([...list.ids, ...list.flood])];
}

/** The list once `plan` is posted, and the single notices pushed out beyond `cap` (to take down). */
export function mailShownAdded(
  list: MailShownList,
  plan: MailNoticePlan,
  cap = MAIL_SHOWN_CAP
): { list: MailShownList; pushedOut: number[] } {
  if (plan.kind === 'flood') {
    // The new flood notice REPLACES the last one: it stands for these mails, the newest first.
    return { list: { ids: list.ids, flood: plan.ids.slice(0, cap) }, pushedOut: [] };
  }
  const all = [...new Set([...list.ids.filter((id) => !plan.ids.includes(id)), ...plan.ids])];
  const over = Math.max(0, all.length - cap);
  return { list: { ids: all.slice(over), flood: list.flood }, pushedOut: all.slice(0, over) };
}

/**
 * Which of `listed` to take down, from `answer` (the page {@link shownCheckRequest} asked for): every
 * one not unread in it. `null` when the answer cannot prove it - a page that says more is held on the
 * server left unread mails it did not list, and none may be taken down on that word.
 */
export function mailShownCheckOf(
  listed: readonly number[],
  answer: Page<MessageSummary>
): number[] | null {
  if (answer.hasMore) return null;
  const unread = new Set(
    answer.items
      .filter((m) => m.flags.unread)
      .map((m) => itemNumber(m.id))
      .filter((n): n is number => n !== null)
  );
  return listed.filter((id) => !unread.has(id));
}

/**
 * The list once `gone` (read, deleted or moved) left it: the single notices to take down, and
 * whether the flood notice goes - once NONE of the mails it stands for is left.
 */
export function mailShownCleared(
  list: MailShownList,
  gone: readonly number[]
): { list: MailShownList; takeDown: number[]; floodGone: boolean } {
  const left = (ids: number[]) => ids.filter((id) => !gone.includes(id));
  const flood = left(list.flood);
  return {
    list: { ids: left(list.ids), flood },
    takeDown: list.ids.filter((id) => gone.includes(id)),
    floodGone: list.flood.length > 0 && flood.length === 0,
  };
}

/** Where the list's text is kept. `read` and `write` log their own failure and never throw. */
export interface MailShownStore {
  read(userId: string): Promise<string | null>;
  /** `true` when the text is durably written. */
  write(userId: string, raw: string): Promise<boolean>;
}

/** The app's file, beside the cursor (`mail_watch_shown_read` / `_write`, `mail_watch.rs`). */
export const nativeShownStore: MailShownStore = {
  async read(userId) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      return await invoke<string | null>('mail_watch_shown_read', { userId });
    } catch (err) {
      Log.w('MAIL-WATCH', `ERROR: the shown list could not be read (${String(err)})`);
      return null;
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

/** The notices one page shows, as the watcher uses them (`MailWatcherDeps.shown`). */
export interface ShownMailNotices {
  /** Every listed id: what the recheck asks about. */
  listed(): Promise<number[]>;
  /** Takes down the notices of `gone` (read, deleted or moved) and drops them from the list. */
  clear(gone: readonly number[]): Promise<void>;
  /** Lists what `plan` is about to post: called BEFORE the post (`postMailNotices`). */
  list(plan: MailNoticePlan): Promise<void>;
}

/** The take-down, injected so a test sees it; the plugin's by default. */
export type TakeDown = (itemIds: readonly number[], flood: boolean) => Promise<boolean>;

async function load(userId: string, store: MailShownStore): Promise<MailShownList> {
  const raw = await store.read(userId);
  const list = mailShownRead(raw);
  if (list === null) {
    Log.w(
      'MAIL-WATCH',
      'ERROR: the shown list is unreadable or of another version - read as empty'
    );
    return EMPTY;
  }
  return list;
}

/**
 * The list of `userId`'s page notices, kept in `store` (the app's file). Its calls run inside the
 * watcher's ONE delta chain (`MailWatcher.readAndNotify`), so a recheck and a post never interleave.
 */
export function pageShownNotices(
  userId: string,
  store: MailShownStore = nativeShownStore,
  takeDown: TakeDown = takeDownMailNotices
): ShownMailNotices {
  return {
    async listed() {
      return mailShownListed(await load(userId, store));
    },
    async clear(gone) {
      const cleared = mailShownCleared(await load(userId, store), gone);
      // Taken down FIRST, the list shortened second: a page killed between the two leaves ids whose
      // next take-down is a no-op.
      if (cleared.takeDown.length > 0 || cleared.floodGone) {
        await takeDown(cleared.takeDown, cleared.floodGone);
      }
      if (!(await store.write(userId, mailShownText(cleared.list)))) {
        Log.w(
          'MAIL-WATCH',
          'ERROR: the shown list was not shortened - the next recheck asks again'
        );
      }
    },
    async list(plan) {
      const added = mailShownAdded(await load(userId, store), plan);
      if (!(await store.write(userId, mailShownText(added.list)))) {
        Log.w(
          'MAIL-WATCH',
          `ERROR: ${plan.ids.length} notice(s) posted UNTRACKED - they will not be taken down when read`
        );
        return;
      }
      if (added.pushedOut.length > 0) {
        await takeDown(added.pushedOut, false);
        Log.i(
          'MAIL-WATCH',
          `${added.pushedOut.length} oldest notice(s) taken down: the list is at its cap`
        );
      }
    },
  };
}

/**
 * The list goes with the cursor (the switch off, D8, the account's local wipe - `forgetNativeMailWatch`,
 * whose `mail_watch_forget` deletes the file): every notice it names is taken down first, since no
 * watcher will take them down after that. Never throws.
 */
export async function takeDownShownMailNotices(
  userId: string,
  store: MailShownStore = nativeShownStore,
  takeDown: TakeDown = takeDownMailNotices
): Promise<void> {
  const list = await load(userId, store);
  if (list.ids.length === 0 && list.flood.length === 0) return;
  await takeDown(list.ids, list.flood.length > 0);
  Log.i('MAIL-WATCH', `the shown list goes: ${list.ids.length} notice(s) taken down`);
}
