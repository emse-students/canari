import { SvelteSet } from 'svelte/reactivity';

/**
 * A REPLY'S QUOTE IS DERIVED FROM ITS PARENT'S CURRENT STATE, NEVER REWRITTEN (charter, principle 1:
 * a deleted message must not linger in a quote).
 *
 * A reply stores a snapshot of its parent's preview. Rewriting every stored reply when the parent is
 * deleted would touch rows this device may not hold and could miss a device that learns of the
 * deletion later, so the snapshot is left alone and the DISPLAY asks one question instead: "is the
 * parent deleted now?". The answer comes from, in order:
 *
 * 1. the parent row, when the thread holds it (`isDeleted`);
 * 2. {@link markQuoteParentDeleted}, called by every deletion that reaches this device, KEYED BY
 *    PARENT ID so it also works when the parent was never loaded (an old message the thread has not
 *    paged to);
 * 3. {@link resolveDeletedQuoteParents}, which asks the store about parents that are neither held nor
 *    marked (a reload, a deletion that landed while the app was closed).
 *
 * The set only ever grows within a session: a deleted message is never un-deleted.
 */

const deleted = new SvelteSet<string>();
const asked = new SvelteSet<string>();

/** Reads the store for the given parent ids of a conversation; returns those that are tombstoned. */
export type DeletedParentLookup = (conversationId: string, ids: string[]) => Promise<string[]>;
let lookup: DeletedParentLookup | null = null;

const keyOf = (conversationId: string, parentId: string): string =>
  `${conversationId}\u0000${parentId}`;

/** Installs the store lookup (the chat page, with its live context); null removes it. */
export function setDeletedParentLookup(fn: DeletedParentLookup | null): void {
  lookup = fn;
}

/** Records that `parentId` of `conversationId` was deleted, whether or not the thread holds it. */
export function markQuoteParentDeleted(conversationId: string, parentId: string): void {
  console.debug(`[QUOTE] parent ${parentId.slice(0, 8)} marked deleted`);
  deleted.add(keyOf(conversationId, parentId));
}

/**
 * Whether a quote of `parentId` must show the deleted placeholder. `held` is the parent row when the
 * thread holds it. Reactive (reads the set).
 */
export function isQuoteParentDeleted(
  conversationId: string | undefined,
  parentId: string | undefined,
  held: { isDeleted?: boolean } | undefined
): boolean {
  if (!parentId) return false;
  if (held) return held.isDeleted === true;
  return conversationId !== undefined && deleted.has(keyOf(conversationId, parentId));
}

/**
 * Asks the store, once per parent, whether quoted parents the thread does not hold are deleted, and
 * marks those that are. Never throws: a failed read is logged and the quote keeps its snapshot
 * until the next mount asks again.
 */
export async function resolveDeletedQuoteParents(
  conversationId: string,
  parentIds: readonly string[]
): Promise<void> {
  const fresh = parentIds.filter((id) => !asked.has(keyOf(conversationId, id)));
  if (fresh.length === 0 || !lookup) return;
  console.debug(`[QUOTE] asking the store about ${fresh.length} unheld quoted parent(s)`);
  for (const id of fresh) asked.add(keyOf(conversationId, id));
  try {
    for (const id of await lookup(conversationId, fresh))
      markQuoteParentDeleted(conversationId, id);
  } catch (e) {
    console.error('[QUOTE] the store could not say whether quoted parents are deleted:', e);
    for (const id of fresh) asked.delete(keyOf(conversationId, id));
  }
}

/** Test seam: forgets everything. */
export function resetDeletedQuoteParents(): void {
  deleted.clear();
  asked.clear();
  lookup = null;
}
