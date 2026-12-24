import { SvelteMap, SvelteSet } from 'svelte/reactivity';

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
 * The set only ever grows within a session (a deleted message is never un-deleted) and is dropped
 * at sign-out and account switch ({@link resetDeletedQuoteParents}, called by the messaging teardown).
 */

const deleted = new SvelteSet<string>();
const asked = new SvelteSet<string>();
/** Ids asked for while no lookup was registered (the page registers it in `onMount`, after its children's effects). */
const waiting = new SvelteMap<string, SvelteSet<string>>();

/**
 * Reads the store for the given parent ids of a conversation; returns those that are tombstoned, or
 * `null` when the store could not be asked at all (no storage yet): those ids are then asked again.
 */
export type DeletedParentLookup = (
  conversationId: string,
  ids: string[]
) => Promise<string[] | null>;
let lookup: DeletedParentLookup | null = null;

const keyOf = (conversationId: string, parentId: string): string =>
  `${conversationId}\u0000${parentId}`;

/**
 * Installs the store lookup (the chat page, with its live context); null removes it. Installing one
 * drains every request made before it existed, so registration order never loses a request.
 */
export function setDeletedParentLookup(fn: DeletedParentLookup | null): void {
  lookup = fn;
  if (!fn) return;
  const queued = [...waiting];
  waiting.clear();
  console.debug(`[QUOTE] lookup registered, ${queued.length} conversation(s) waiting`);
  for (const [conversationId, ids] of queued)
    void resolveDeletedQuoteParents(conversationId, [...ids]);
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
  conversationId: string | undefined | null,
  parentId: string | undefined,
  held: { isDeleted?: boolean } | undefined
): boolean {
  if (!parentId) return false;
  if (held) return held.isDeleted === true;
  return !!conversationId && deleted.has(keyOf(conversationId, parentId));
}

/**
 * Asks the store, once per parent, whether quoted parents the thread does not hold are deleted, and
 * marks those that are. With no lookup registered yet the ids are queued and asked at registration.
 * Never throws: a failed read is logged and asked again next time.
 */
export async function resolveDeletedQuoteParents(
  conversationId: string,
  parentIds: readonly string[]
): Promise<void> {
  const fresh = parentIds.filter((id) => !asked.has(keyOf(conversationId, id)));
  if (fresh.length === 0) return;
  if (!lookup) {
    console.debug(`[QUOTE] no lookup yet: ${fresh.length} parent id(s) queued`);
    const q = waiting.get(conversationId) ?? new SvelteSet<string>();
    for (const id of fresh) q.add(id);
    waiting.set(conversationId, q);
    return;
  }
  console.debug(`[QUOTE] asking the store about ${fresh.length} unheld quoted parent(s)`);
  for (const id of fresh) asked.add(keyOf(conversationId, id));
  const forget = () => {
    for (const id of fresh) asked.delete(keyOf(conversationId, id));
  };
  try {
    const gone = await lookup(conversationId, fresh);
    if (gone === null) {
      console.warn('[QUOTE] the store cannot be asked yet - quoted parents will be asked again');
      forget();
      return;
    }
    for (const id of gone) markQuoteParentDeleted(conversationId, id);
  } catch (e) {
    console.error('[QUOTE] the store could not say whether quoted parents are deleted:', e);
    forget();
  }
}

/**
 * Forgets every deleted id, every asked id and every queued request: sign-out and account switch
 * (the messaging teardown), so one account's tombstones never mark another's quotes. The registered
 * lookup stays: it belongs to the page, not to the account.
 */
export function resetDeletedQuoteParents(): void {
  console.debug('[QUOTE] deleted-parent state forgotten');
  deleted.clear();
  asked.clear();
  waiting.clear();
}
