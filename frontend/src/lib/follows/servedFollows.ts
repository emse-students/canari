/**
 * WHAT A FEED PAGE SAID ABOUT WHERE THE READER STANDS WITH ITS AUTHORS (`PostEntity.authorFollow`),
 * held until a chip asks. The server answers it with the page (weak-network audit, C2), so the
 * "Suivre" chips draw with the posts instead of one `me/follow-statuses` round trip behind them.
 *
 * WHY A HAND-OFF AND NOT THE LEDGER. `followState` imports `follows/api`, which imports
 * `posts/api` - the module that reads the page - so the page reader cannot write the ledger
 * directly. This module imports nothing, and `ensurePersonStatus` takes from it before it queues a
 * read.
 *
 * WHAT KEEPS IT TRUE. Only a LIVE answer is noted (never a stored copy of a page: that one may be
 * days old), each entry names the reader it was asked for and is taken by that reader only (an
 * answer landing after an account switch is another reader's), a take consumes it (the ledger
 * owns the fact from then on, and every write goes there), and the ledger's reset clears all of it.
 * A value this client does not know is ignored - a newer server's - and the chip asks as before.
 */
import type { FollowStatus } from './api';

/** What a served row states: where the reader stands with its author, or `null` for neither. */
const served = new Map<string, { reader: string; status: FollowStatus | null }>();

/** The rows of a feed page, as far as this module reads them. */
interface ServedRow {
  authorId?: string;
  authorFollow?: unknown;
}

/**
 * Notes what a live feed page stated for `reader`: `accepted` and `pending` as such, `none` as
 * `null`. Rows without the field (an older server, an association's post) note nothing.
 */
export function noteServedFollows(rows: readonly ServedRow[], reader: string | null): void {
  if (!reader) return;
  for (const row of rows) {
    const id = row.authorId;
    if (!id) continue;
    const fact = row.authorFollow;
    if (fact === 'accepted' || fact === 'pending') served.set(id, { reader, status: fact });
    else if (fact === 'none') served.set(id, { reader, status: null });
  }
}

/**
 * The status a page stated for `userId` to `reader`, consumed: `undefined` when none was stated
 * (or it was stated to another reader), `null` for "not following".
 */
export function takeServedFollow(
  userId: string,
  reader: string | null
): FollowStatus | null | undefined {
  const held = served.get(userId);
  if (!held) return undefined;
  served.delete(userId);
  return held.reader === reader ? held.status : undefined;
}

/** Forgets everything noted: the reader changed or a block moved (the ledger's own reset). */
export function clearServedFollows(): void {
  served.clear();
}
