import type { PageKey, StoredMessage } from '$lib/db/types';
import { comparePageKeys, oldestPageKey } from '$lib/db/messagePayload';
import { isNoticeRow } from './messageOrder';
import { messageTime } from './messageTime';
import { parseEnvelope } from '$lib/envelope';

/** The least a row must say for the offer to read it: who wrote it, what it holds, when, deleted or not. */
type OfferRow = Pick<StoredMessage, 'senderId' | 'content' | 'serverTimestamp'> & {
  /** A stored row's ms, or a screen row's date. */
  timestamp: number | Date;
  isDeleted?: boolean;
  isSystem?: boolean;
};

/**
 * Is this row something a history grant gives a newcomer to READ: a message of the conversation?
 *
 * The bundle itself carries every stored row (notices and tombstones included), so the offer cannot
 * borrow a filter from it; THIS is the one predicate of what is worth offering. A system notice
 * (created, added, renamed) is not a message, a call record is (it is conversation activity,
 * `isNoticeRow`), and a deleted message reaches a newcomer as a bare tombstone with nothing to read.
 */
export function isHistoryCarriedRow(row: OfferRow): boolean {
  if (row.isDeleted === true) return false;
  return !isNoticeRow(row);
}

/** Whether `rows` hold a readable message dated strictly before `noticeAt`. */
export function sendableBefore(rows: readonly OfferRow[], noticeAt: number): boolean {
  return rows.some((row) => isHistoryCarriedRow(row) && messageTime(row) < noticeAt);
}

/** One page of the local store below `before`, newest first (the store's own paging). */
export type StorePageReader = (before: PageKey | undefined) => Promise<StoredMessage[]>;

/**
 * Whether the LOCAL STORE holds a readable message dated before `noticeAt`, walking its pages from
 * `from` downwards until one is found or the store runs out (a short page ends it). The walk is
 * bounded by the number of notices and tombstones standing in the way, never by the conversation's
 * size, and it reads what a grant can send: this device's own store.
 */
export async function storeHoldsSendableBefore(
  read: StorePageReader,
  from: PageKey | undefined,
  noticeAt: number,
  pageSize: number
): Promise<boolean> {
  let before = from;
  for (;;) {
    const page = await read(before);
    if (sendableBefore(page, noticeAt)) return true;
    if (page.length < pageSize) return false;
    const lowest = oldestPageKey(page);
    if (!lowest || (before && comparePageKeys(lowest, before) >= 0)) {
      // The page did not move the cursor: stopping is the only way not to read the same page for ever.
      console.error(
        '[HISTORY_GRANT] offer walk stalled on a store page with no lower key - read as nothing before'
      );
      return false;
    }
    before = lowest;
  }
}

/** Where one person of an addition stands for a history grant: still to send, already given, or gone. */
export type GrantStanding = 'available' | 'received' | 'left';

/** One person an addition named, with where they stand for a grant. */
export interface GrantPerson {
  id: string;
  name: string;
  standing: GrantStanding;
}

/**
 * The standing of `who` from the two facts this client holds: the roster (a person removed since has
 * nothing to receive) and the `historyGranted` notices already in the conversation (a grant that went
 * out is a notice every member drew, this device's own included, written only after the send).
 */
export function grantStanding(
  who: string,
  facts: { onRoster: boolean; grantedTo: ReadonlySet<string> }
): GrantStanding {
  if (!facts.onRoster) return 'left';
  return facts.grantedTo.has(who) ? 'received' : 'available';
}

/** How many rows are dated strictly before `at`: what tells a store read's verdict is still current. */
export function rowsBefore(rows: readonly OfferRow[], at: number): number {
  let n = 0;
  for (const row of rows) if (messageTime(row) < at) n++;
  return n;
}

/** Is this row the notice of an ADDITION (`memberAdded`)? */
export function isMemberAddedRow(row: Pick<StoredMessage, 'content'>): boolean {
  const env = parseEnvelope(row.content);
  return env.kind === 'system' && env.notice?.event === 'memberAdded';
}

/** The id of the newest `memberAdded` row naming `who`, or `undefined`. */
export function latestAdditionOf(
  rows: readonly (OfferRow & { id: string })[],
  who: string,
  canon: (id: string) => string
): string | undefined {
  let best: { id: string; at: number } | undefined;
  for (const row of rows) {
    const env = parseEnvelope(row.content);
    if (env.kind !== 'system' || env.notice?.event !== 'memberAdded') continue;
    if (!(env.notice.targets ?? []).some((t) => canon(t) === who)) continue;
    const at = messageTime(row);
    if (!best || at >= best.at) best = { id: row.id, at };
  }
  return best?.id;
}

/**
 * The people who hold a grant for THEIR LATEST ADDITION, read from the notices in `rows`: a
 * `historyGranted` notice marks its people, and a later `memberAdded` naming them clears the mark -
 * removed then added again is a new window that the earlier grant did not cover.
 */
export function grantedNewcomersIn(
  rows: readonly OfferRow[],
  canon: (id: string) => string
): Set<string> {
  const out = new Set<string>();
  const ordered = [...rows].sort((a, b) => messageTime(a) - messageTime(b));
  for (const row of ordered) {
    const env = parseEnvelope(row.content);
    if (env.kind !== 'system') continue;
    const event = env.notice?.event;
    if (event !== 'historyGranted' && event !== 'memberAdded') continue;
    for (const t of env.notice?.targets ?? []) {
      if (event === 'historyGranted') out.add(canon(t));
      else out.delete(canon(t));
    }
  }
  return out;
}

/**
 * Sends one grant per person, one after the other. A failure is kept for THAT person and the others
 * still go; a person already in `done` is never sent again, which is what makes a retry of the same
 * dialog safe. `done` is updated in place as each send resolves.
 */
export async function sendGrantsPerPerson(
  ids: readonly string[],
  done: Set<string>,
  send: (id: string) => Promise<void>
): Promise<Map<string, unknown>> {
  const failed = new Map<string, unknown>();
  for (const id of ids) {
    if (done.has(id)) continue;
    try {
      await send(id);
      done.add(id);
    } catch (e) {
      console.error(
        `[HISTORY_GRANT] grant to ${id.slice(0, 8)} failed: ${String(e).slice(0, 120)}`
      );
      failed.set(id, e);
    }
  }
  return failed;
}
