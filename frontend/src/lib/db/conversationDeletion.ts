/**
 * A CONVERSATION'S DELETION OWNS THE WRITERS STILL HOLDING ITS ROWS (third review of #4505).
 *
 * A writer that keeps rows in memory and writes them later - the archive walk's buffer, written at
 * every checkpoint - decides at each write whether the conversation was deleted here. Checked against
 * the store's "deleted here" record alone, a deletion committed between that check and the write
 * brought the rows back under a deleted conversation. The overlap is deleted, not reconciled:
 *
 * - the deletion MARKS the conversation before anything else ({@link isConversationBeingDeleted}),
 *   synchronously, so a write that starts after it refuses itself (transient: it is retried, and
 *   once the deletion committed it finds the record and drops its rows);
 * - it then WAITS for every write already started ({@link registerConversationWriter}), so none
 *   lands after the rows are deleted;
 * - and only then commits. A write therefore starts either before the mark - and is over before the
 *   deletion deletes - or after it, and writes nothing. No clock, no retry loop.
 *
 * The store gate (`gateStorage`, the one handle every caller holds) routes `deleteConversation`
 * through {@link deleteConversationOwningWriters}, the wait OUTSIDE the gate and only the commit
 * inside: a writer's next store call may wait behind a key change, which drains only what is inside.
 */
import { appendLog } from '$lib/utils/sessionLog';

/**
 * A write refused because a deletion of its conversation is in progress: TRANSIENT by type (it is
 * not a `RowRefusedError`), so the writer keeps its rows and retries; the retry after the
 * deletion committed finds the "deleted here" record and drops them.
 */
export class ConversationBeingDeletedError extends Error {
  constructor(readonly conversationId: string) {
    super(
      `the conversation ${conversationId.slice(0, 8)}... is being deleted - nothing is written into it now`
    );
    this.name = 'ConversationBeingDeletedError';
  }
}

/** Resolves once the writer's write in flight, if any, is over (never rejects). */
type InFlight = () => Promise<void>;

const writers = new Map<string, Set<InFlight>>();
const deleting = new Map<string, number>();

/**
 * Registers a writer that holds rows of `conversationId` in memory; `inFlight` answers its write in
 * progress. Returns its removal, called once the writer holds nothing more.
 */
export function registerConversationWriter(conversationId: string, inFlight: InFlight): () => void {
  let set = writers.get(conversationId);
  if (!set) writers.set(conversationId, (set = new Set()));
  set.add(inFlight);
  return () => {
    set.delete(inFlight);
    if (set.size === 0 && writers.get(conversationId) === set) writers.delete(conversationId);
  };
}

/** Whether a deletion of `conversationId` has started and not ended: a writer must not write now. */
export function isConversationBeingDeleted(conversationId: string): boolean {
  return (deleting.get(conversationId) ?? 0) > 0;
}

/**
 * Runs `commit` - the store's deletion of `conversationId` - after marking it and waiting for every
 * write in flight of a registered writer. The mark is lifted when `commit` settles, whichever way.
 */
export async function deleteConversationOwningWriters(
  conversationId: string,
  commit: () => Promise<void>
): Promise<void> {
  deleting.set(conversationId, (deleting.get(conversationId) ?? 0) + 1);
  try {
    const inFlight = [...(writers.get(conversationId) ?? [])];
    if (inFlight.length > 0) {
      appendLog(
        `[DB] deleting ${conversationId.slice(0, 8)}... waits for ${inFlight.length} writer(s) holding its rows before it commits`
      );
    }
    for (const writer of inFlight) await writer();
    await commit();
  } finally {
    const left = (deleting.get(conversationId) ?? 1) - 1;
    if (left > 0) deleting.set(conversationId, left);
    else deleting.delete(conversationId);
  }
}
