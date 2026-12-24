/**
 * MARKING BELL ROWS READ, OWED TO THE DURABLE BASE (`utils/chat/owedWrites.ts`; offline audit row 44).
 *
 * A read mark is MONOTONE: a row never goes back to unread, so the write is a SET of "these rows are
 * read" and replaying it any number of times lands on the same state (the server ignores an id that
 * is not the reader's and a row already read). Two shapes, one kind:
 * - a BATCH of rows the reader saw (the list was opened, a page that rows lead to was seen), keyed
 *   by the rows themselves ({@link bellRowsTarget}): two batches never replace each other (a
 *   latest-wins entry would drop the older rows) and the same batch tapped twice is one entry. It
 *   names the rows seen, never "everything": a blanket "read all" replayed hours later would mark
 *   rows that arrived meanwhile without anybody seeing them (charter 2, the essential is never lost);
 * - the rows of ONE POST (the post was opened, `post:<id>`), which covers a row the list never
 *   held; one entry per post, latest wins.
 *
 * The screen marks the rows read at once; this only owes the server the same fact.
 */
import { markPostNotificationsReadByIds, markPostNotificationsReadForPost } from '$lib/posts/api';
import {
  isTerminalRefusal,
  oweAndSend,
  type OwedWrite,
  type SetWriteResult,
} from '$lib/utils/chat/owedWrites';

/** Owed kind of a bell read mark; the target names the rows or the post. */
export const OWED_BELL_READ = 'bell-read';

type BellReadPayload = { ids: string[]; upTo?: string } | { postId: string };

/** FNV-1a over the text, as 8 hex digits: a short stable name, not a secret. */
function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** The distinct ids, sorted: the same rows in any order are the same batch. */
function normalise(ids: readonly string[]): string[] {
  return [...new Set(ids)].sort();
}

/** The target of a batch: the count and a digest of the sorted ids, so one batch is one entry. */
export function bellRowsTarget(ids: readonly string[], upTo?: string): string {
  const rows = normalise(ids);
  return `rows:${rows.length}:${fnv1a(rows.join(',') + '|' + (upTo ?? ''))}`;
}

/** Handler of {@link OWED_BELL_READ}: marks the rows read; a refusal is logged and ends the entry. */
export async function deliverBellRead(entry: OwedWrite, _userId: string): Promise<void> {
  const p = entry.payload as BellReadPayload;
  try {
    if ('postId' in p) {
      console.log(`[BELL-OWED] rows of post ${p.postId.slice(0, 8)} read`);
      await markPostNotificationsReadForPost(p.postId);
    } else {
      console.log(`[BELL-OWED] ${p.ids.length} row(s) read`);
      await markPostNotificationsReadByIds(p.ids, p.upTo);
    }
  } catch (error) {
    if (isTerminalRefusal(error)) {
      // Nothing to tell: the screen already shows the rows read and the next list read says what
      // the server holds. The refusal is the server's word, so the entry ends.
      console.warn(`[BELL-OWED] ${entry.key} refused: ${String(error)}`);
    }
    throw error;
  }
}

/** The rows `ids` were seen: owes the server their read mark (nothing for an empty batch). */
export async function tapBellRead(
  readerId: string,
  ids: readonly string[],
  upTo?: string
): Promise<SetWriteResult | 'empty'> {
  const rows = normalise(ids);
  if (rows.length === 0) {
    console.log('[BELL-OWED] no row to mark - nothing owed');
    return 'empty';
  }
  return oweAndSend(readerId, {
    kind: OWED_BELL_READ,
    target: bellRowsTarget(rows, upTo),
    payload: (upTo ? { ids: rows, upTo } : { ids: rows }) satisfies BellReadPayload,
  });
}

/** The post `postId` was opened: owes the server the read mark of every row about it. */
export function tapBellPostRead(readerId: string, postId: string): Promise<SetWriteResult> {
  return oweAndSend(readerId, {
    kind: OWED_BELL_READ,
    target: `post:${postId}`,
    payload: { postId } satisfies BellReadPayload,
  });
}
