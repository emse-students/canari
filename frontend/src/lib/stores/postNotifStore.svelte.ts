/**
 * Module-level singleton for post notification state.
 *
 * Shared between the desktop bell dropdown (PostNotificationBell) and the
 * mobile notifications page (/notifications), so both always show the same
 * unread count and list without a second network fetch.
 */
import { getPostNotifications } from '$lib/posts/api';
import { tapBellPostRead, tapBellRead } from '$lib/notifications/bellReadWritesOwed';
import { withdrawSeenNoticeBanners, routeKeyOf } from '$lib/notifications/noticeShade';
import { rowBannerKeys, rowRouteKey } from '$lib/notifications/noticeSeen';
import { hasNewCommentRow } from '$lib/posts/commentArrival';
import { playAppSound } from '$lib/utils/appSound';
import type { PostNotification } from '$lib/posts/api';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { unreadDeviceNoticeCount } from '$lib/utils/chat/deviceNotices.svelte';
import {
  BELL_SLOT,
  localCopiesAccess,
  onLocalCopiesOpen,
  readLocalCopy,
  writeLocalCopy,
} from '$lib/localCopies/localCopyStore.svelte';
import type { FeedStoreAccess } from '$lib/posts/feedStore';
import { getSavedUserId } from '$lib/stores/user';
import { onPeerNamesEnded } from '$lib/utils/users/peerNameDirectory';
import { seenPostsStore } from '$lib/posts/seenPosts.svelte';
import { withoutSupersededManagerRows } from '$lib/notifications/supersededRows';

/** The newest notifications kept on the device: the bell page asks for 50, the dropdown for 30. */
export const MAX_STORED_NOTIFICATIONS = 50;

let notifications = $state<PostNotification[]>([]);
let loading = $state(false);
/** The last load got no answer; reset by the next one that does. */
let unanswered = false;
/**
 * The list on screen is the device's SEALED COPY, not an answer: drawn at once (0 round trips) and
 * replaced by the first answer (slow-link chantier, gap 2).
 */
let fromCopy = $state(false);
/** The account the in-memory list belongs to; a list is never drawn or written under another. */
let listOwner: string | null = null;
/** Whether a server answer has landed in this launch: a copy read after it is never drawn. */
let answered = false;
/** Whether `seeRoute` already asked for the list in this sign-in. */
let listAsked = false;

function isStoredNotification(value: unknown): value is PostNotification {
  return !!value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string';
}

/**
 * THE ROWS THE READER SEES: the list without the campus trends for a post this device already
 * displayed (owner, 2026-11-24, "Verif sur l'appareil" - the server records no "seen", the device
 * does; `seenPosts.ts`). Classified on the row's `type`, never its text. The server still holds the
 * row, so a reader on another device sees it - the accepted limit.
 *
 * The decision is taken once per row, when it first appears (`seenPostsStore.decideRows`, which says
 * it - never with the post's id); this only reads it.
 */
function shownRows(): PostNotification[] {
  // And without the managers' row of a payment the reader is told to refund (`supersededRows.ts`).
  return withoutSupersededManagerRows(notifications.filter((n) => !seenPostsStore.withholdsRow(n)));
}

/** What was last handed to the sealed store, so an unchanged list is not sealed again. */
let lastSealed: string | null = null;

/**
 * Seals the newest rows (a no-op while no key is in hand, the list is another account's, or it is
 * what was sealed last - the 60 s poll answers the same list almost every time).
 */
function persist(): void {
  if (!listOwner || localCopiesAccess()?.userId !== listOwner) return;
  const items = notifications.slice(0, MAX_STORED_NOTIFICATIONS);
  const json = JSON.stringify(items);
  if (json === lastSealed) return;
  lastSealed = json;
  void writeLocalCopy(BELL_SLOT, { items });
}

/** A sign-out or a change of account: the list leaves memory with the account (never drawn for the next). */
onPeerNamesEnded(() => {
  notifications = [];
  fromCopy = false;
  listOwner = null;
  answered = false;
  listAsked = false;
  lastSealed = null;
});

/**
 * Copies opened (or re-keyed) for `access`: another account's list leaves memory; an empty list is
 * drawn from the stored copy; a list already held (an answer came before the key) is sealed.
 */
async function openFor(access: FeedStoreAccess): Promise<void> {
  if (notifications.length > 0 && listOwner !== access.userId) {
    // Held for another account, or for nobody known: never drawn nor sealed under this one.
    notifications = [];
    fromCopy = false;
  }
  if (listOwner !== access.userId) answered = false;
  if (notifications.length > 0) {
    // The key changed, or the answer beat the key: seal what is held, even if sealed before.
    lastSealed = null;
    persist();
    return;
  }
  const items = await readLocalCopy(access, BELL_SLOT, (body) => {
    const list = (body as { items?: unknown } | null)?.items;
    return Array.isArray(list) && list.every(isStoredNotification)
      ? (list as PostNotification[])
      : null;
  });
  // An answer that landed while the read waited is newer than any copy.
  if (!items || answered || notifications.length > 0) return;
  notifications = items;
  listOwner = access.userId;
  fromCopy = true;
  console.log(`[postNotifStore] ${items.length} notification(s) drawn from the device, no network`);
}
onLocalCopiesOpen((access) => void openFor(access));

/**
 * Marks the named rows read HERE at once and owes the server the same fact (`bellReadWritesOwed.ts`):
 * a read made offline, or from the device copy, is no longer lost - it goes at the next reconnect,
 * also after a kill. A row the account does not hold is ignored by the server.
 */
async function markRead(ids: string[], why: string, upTo?: string): Promise<void> {
  const owner = getSavedUserId();
  if (!owner) {
    console.warn(`[postNotifStore] ${why}: no signed-in account - nothing marked`);
    return;
  }
  const read = new Set(ids);
  notifications = notifications.map((n) => (read.has(n.id) ? { ...n, read: true } : n));
  persist();
  const result = await tapBellRead(owner, ids, upTo);
  console.log(`[postNotifStore] ${why}: ${ids.length} row(s) read, server ${result}`);
}

/** Marks every unread row read (the list was opened). */
async function markRowsRead(): Promise<void> {
  const ids = notifications.filter((n) => !n.read).map((n) => n.id);
  if (ids.length === 0) return;
  // The list was opened: rows past the page it shows leave the server's unread state too (they gate
  // the per-post push claim there), bounded by the newest row seen so a replay never widens.
  const upTo = notifications.reduce<string | undefined>(
    (newest, n) => (n.createdAt && (!newest || n.createdAt > newest) ? n.createdAt : newest),
    undefined
  );
  await markRead(ids, 'markAllRead', upTo);
}

/** Marks the named rows read (a page that is their target was seen). */
async function markIdsRead(ids: string[]): Promise<void> {
  await markRead(ids, 'notices read, their page was seen');
}

export const postNotifStore = {
  get notifications(): PostNotification[] {
    return shownRows();
  },
  /**
   * Number of unread notifications: the server's, plus the new-device alerts this device raised
   * (`deviceNotices.svelte.ts`) - local entries of the same list, unread until the owner has seen
   * them (owner decision 2026-10-30). Counted here so every badge reads one number.
   */
  get unread(): number {
    return shownRows().filter((n) => !n.read).length + unreadDeviceNoticeCount();
  },
  get loading(): boolean {
    return loading;
  },
  /** True while the list on screen is the device's copy, not yet confirmed by the server. */
  get fromCopy(): boolean {
    return fromCopy;
  },
  /** Fetches the latest notifications from the backend and updates the store. */
  async load(limit = MAX_STORED_NOTIFICATIONS): Promise<void> {
    if (loading) return;
    loading = true;
    // THE ACCOUNT IS TAKEN BEFORE THE REQUEST, never when the answer lands (review of #3347, as
    // `feedWriteEpoch` does): a poll answered after a sign-out and a sign-in as someone else - no page
    // reload on mobile - is that account's list and must not be drawn or sealed under the new one.
    const owner = getSavedUserId();
    try {
      const answer = await getPostNotifications(limit);
      if (getSavedUserId() !== owner) {
        console.log('[postNotifStore] an answer for an account that has left - dropped');
        return;
      }
      // A new comment or reply row is the in-app sound's one decision point (never the first answer).
      const arrived = hasNewCommentRow(
        answered && listOwner === owner ? notifications : null,
        answer
      );
      if (arrived) {
        console.log('[postNotifStore] a new comment or reply arrived - the comment sound');
        playAppSound('comment');
      }
      notifications = answer;
      unanswered = false;
      answered = true;
      fromCopy = false;
      listOwner = owner;
      // EVERY trend row is decided HERE, the first time it appears (withheld if its post was already
      // displayed on this device, kept for good if not); an answer shorter than the page asked for
      // listed every row, which is what lets the record of displayed posts start ageing out.
      // `coversAll`: the answer listed every row (a short page) or filled the bell's whole page, past
      // which no row is ever shown. The automatic poll asks for that whole page.
      seenPostsStore.decideRows(
        answer,
        answer.length < limit || answer.length >= MAX_STORED_NOTIFICATIONS
      );
      // Only the full page seals: the dropdown's shorter one must not shrink the sealed list.
      if (limit >= MAX_STORED_NOTIFICATIONS) persist();
    } catch (e) {
      // Stale data is better than an error screen. A load that got NO ANSWER is the link, which the
      // session already reports: said once per spell, not on every minute's poll while offline. Any
      // other failure is this route's, and is a warning every time.
      if (!isTransportFailure(e)) {
        console.warn(
          `[postNotifStore] load failed, keeping ${fromCopy ? 'the device copy' : 'stale data'}:`,
          e
        );
      } else if (!unanswered) {
        unanswered = true;
        console.log(`[postNotifStore] no answer (${String(e)}) - stale data kept until one comes`);
      }
    } finally {
      loading = false;
    }
  },
  /**
   * THE LIST WAS OPENED: every row is read AND the banner of every notice the list shows leaves the
   * system shade - or leads to the list itself; a push with no row here (a live start, a join request)
   * stays. The banners are taken down even when no row was unread -
   * a row read on another device leaves this phone's banner standing otherwise.
   */
  async markAllRead(): Promise<void> {
    await markRowsRead();
    const shown = ['/notifications', ...notifications.flatMap(rowBannerKeys)];
    await withdrawSeenNoticeBanners((key) => key !== null && shown.includes(key));
  },
  /**
   * A PAGE WAS SEEN: the unread rows whose tap opens it are read, and the banners whose tap leads
   * there are taken down - the one mechanism for every kind that has a page (a booking notice on
   * Reservations, a follow request on its inbox, a comment on its post). Called from the layout on
   * every navigation; a page no row or banner leads to costs one read of the shade, native only.
   */
  async seeRoute(path: string): Promise<void> {
    const key = routeKeyOf(path);
    // The rows are the server's: a list not yet answered cannot say what is unread (the same wait
    // as `markAllRead`), so the answer is awaited, once, before the rows are judged.
    // ONCE per sign-in: a list that never answers (offline) is not re-asked at every page change.
    if (!answered && !loading && !listAsked) {
      listAsked = true;
      await postNotifStore.load();
    }
    const ids = notifications.filter((n) => !n.read && rowRouteKey(n) === key).map((n) => n.id);
    if (ids.length > 0) await markIdsRead(ids);
    await withdrawSeenNoticeBanners((bannerKey) => bannerKey === key);
  },
  /** Marks the notifications of one post read here, and owes the server the same (the post was opened). */
  async markPostRead(postId: string): Promise<void> {
    const owner = getSavedUserId();
    if (!owner) {
      console.warn('[postNotifStore] markPostRead: no signed-in account - nothing marked');
      return;
    }
    // IDEMPOTENT FROM DURABLE STATE: rows of this post that are all read already mean the server
    // was owed this exact write when they were marked (the owed ledger keeps it until delivered), so
    // a repeat rewrites nothing, persists nothing and owes nothing. A post with NO row here (the
    // list not answered yet) still owes one write: the server may hold unread rows we cannot see.
    const rows = notifications.filter((n) => n.postId === postId);
    const hasUnread = rows.some((n) => !n.read);
    if (rows.length > 0 && !hasUnread) {
      console.debug(
        `[postNotifStore] markPostRead ${postId.slice(0, 8)}: nothing unread - skipped`
      );
      return;
    }
    if (hasUnread) {
      notifications = notifications.map((n) => (n.postId === postId ? { ...n, read: true } : n));
      persist();
    }
    const result = await tapBellPostRead(owner, postId);
    console.log(`[postNotifStore] markPostRead ${postId.slice(0, 8)}: server ${result}`);
  },
};
