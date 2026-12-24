/**
 * The seams between the live handlers, the message writers and the store of mutations whose message
 * is not here yet (`pendingMutations.ts` says what they are and why they are kept apart).
 *
 * **NO READ-THEN-WRITE GAP, FROM EITHER SIDE.** A mutation handler looks for its target, finds none,
 * and keeps the entry; a writer reads the entries, writes the body, and removes them. Interleaved, the
 * handler could keep its entry just after the writer read, and the entry would wait for a body that
 * had already landed. So each side WRITES FIRST AND LOOKS SECOND: the handler re-reads the target
 * after keeping the entry ({@link keepPendingMutation}), and the writer re-reads the entries after
 * writing the body ({@link settlePendingFor}). Whichever write lands second, its own look sees the
 * other's, so an entry is always settled by one of the two - and settling twice changes nothing,
 * because a deletion is final, an edit applies only over an older one and a reaction only over an
 * older state of the same pair. Each entry is removed only at the rank it was read at
 * (`deletePendingMutations`), so a newer one kept meanwhile survives the removal of an older.
 */
import type { Conversation, ChatMessage } from '$lib/types';
import type { IStorage, PendingMutation, StoredMessagePatch, StoredRowsById } from '$lib/db/types';
import { mergeStoredMessage } from '$lib/db/messagePayload';
import { classifyRowWriteFailure } from '$lib/db/rowWriteFailure';
import { isPushPreview } from './messageMerge';
import { markQuoteParentDeleted } from './deletedQuoteParents.svelte';
import {
  PENDING_MUTATION_LIMITS,
  settleAgainstPending,
  type SettledFields,
  type Settlement,
  type SettleTarget,
} from './pendingMutations';
import type { ReactionsByConversation } from './reactionsByConversation';

/** A keyed slot read and written whole - a `SvelteMap`, or the archive replay's accessors. */
export interface KeyedSlots<V> {
  get(key: string): V | undefined;
  set(key: string, value: V): unknown;
}

/** What keeping and settling an entry reads and writes. */
export interface PendingMutationDeps {
  storage: IStorage | null;
  deviceKey: () => string;
  conversations: KeyedSlots<Conversation>;
  /** What the screen draws a message's reactions from, by conversation and message. */
  messageReactions: Pick<ReactionsByConversation, 'get' | 'set'>;
  log: (msg: string) => void;
}

/** A short id for a log line. */
const short = (id: string) => id.slice(0, 8);

/**
 * THE TARGETS THIS SESSION PARKED AN ENTRY FOR, by conversation - what a checkpoint's hold retries
 * ({@link retryParkedMutations}). An entry parked against a row that already STANDS (an edit, a
 * deletion or a reaction whose write onto it failed) is settled by nothing else in this session: its
 * frame is acknowledged, and {@link settlePendingFor} runs only when that row is written again or
 * loaded (third review of #3851). Noted only once the entry is WRITTEN, so it is durable before it is
 * noted - which is why it never refuses a checkpoint. Ids only, never content.
 */
const parkedThisSession = new Map<string, Set<string>>();

/**
 * The parked targets said stuck and still stuck (`conversationId` NUL `messageId`): said once per
 * stall, forgotten when the target settles so a later stall is said again.
 */
const saidStuck = new Set<string>();

/** A target whose entries could not be written onto it, and why - see {@link settlePendingFor}. */
export interface StuckTarget {
  id: string;
  cause: unknown;
}

/** Notes that an entry waits for `messageId` in `conversationId` (see {@link parkedThisSession}). */
function noteParked(conversationId: string, messageId: string): void {
  const ids = parkedThisSession.get(conversationId) ?? new Set<string>();
  ids.add(messageId);
  parkedThisSession.set(conversationId, ids);
}

/**
 * Retries every target this session parked an entry for, once - called by a checkpoint's hold next
 * to the retry of the rows kept unstored. A target that does not stand (its message has not
 * arrived), that does not open here, or whose entries settled leaves the ledger; one whose row
 * STANDS and whose entries still cannot be written onto it stays, for the next hold, and is said at
 * ERROR once per id per session with its classified failure.
 *
 * IT NEVER REFUSES THE CHECKPOINT (fourth review of #3851): the entry is durable in the pending store
 * before it is noted here, and a reload's load of its row settles it (`settleLoadedRows`), so a
 * refusal would protect no copy of anything - it would only stop commits, joins and a send's durable
 * state, for the whole session when the merge fails deterministically. Resolves how many stay.
 */
export async function retryParkedMutations(deps: PendingMutationDeps): Promise<number> {
  if (parkedThisSession.size === 0) return 0;
  let stuck = 0;
  // Taken whole first: what stays is noted again below, and must not be visited twice.
  const pending = new Map(parkedThisSession);
  parkedThisSession.clear();
  for (const [conversationId, ids] of pending) {
    let left: StuckTarget[];
    try {
      left = (await settlePendingFor(deps, conversationId, [...ids])).stuck;
    } catch (e) {
      left = [...ids].map((id) => ({ id, cause: e }));
    }
    // A target that left the ledger is said again if it stalls later: a NEW stall, not a repeat.
    const stillStuck = new Set(left.map(({ id }) => id));
    for (const id of ids) {
      if (!stillStuck.has(id)) saidStuck.delete(`${conversationId}\u0000${id}`);
    }
    for (const { id, cause } of left) {
      noteParked(conversationId, id);
      const key = `${conversationId}\u0000${id}`;
      if (saidStuck.has(key)) continue;
      saidStuck.add(key);
      console.error(
        `[PENDING] A PARKED MUTATION CANNOT BE MERGED ONTO ITS STORED ROW ${short(id)} of ${short(conversationId)}... (${classifyRowWriteFailure(cause)}) - it stays in the pending store, retried at every checkpoint and settled when the row next loads; the checkpoint is not refused for it (said once per id):`,
        cause
      );
    }
    stuck += left.length;
  }
  return stuck;
}

/** Entries the bounds evicted so far in this session, per conversation (see {@link countEvictions}). */
const evictedSoFar = new Map<string, number>();

/** The largest power of two at or below `n` (0 for 0). */
const powerFloor = (n: number) => (n <= 0 ? 0 : 2 ** (31 - Math.clz32(n)));

/**
 * Counts `n` evictions in `conversationId` and says so at warn each time the session's total for it
 * reaches a new power of two (1, 2, 4, 8, ...): a flood is visible, with its size, in a handful of
 * lines - never one line per put, which is the noise that hides the next defect.
 */
function countEvictions(conversationId: string, n: number): void {
  const before = evictedSoFar.get(conversationId) ?? 0;
  const after = before + n;
  evictedSoFar.set(conversationId, after);
  if (powerFloor(after) === powerFloor(before)) return;
  console.warn(
    `[PENDING] ${short(conversationId)}... is over its bounds of mutations awaiting their message (${PENDING_MUTATION_LIMITS.perSender} per sender, ${PENDING_MUTATION_LIMITS.perConversation} in all) - ${after} evicted this session, reactions first, then the oldest`
  );
}

/** A mutation whose target this caller could not find, with its frame's server time. */
export interface DeferredMutation {
  entry: Omit<PendingMutation, 'at'>;
  frameAt: number | undefined;
}

/**
 * Keeps `entry`, whose target is neither shown nor stored, then looks for the target once more - it
 * may have been written between the caller's look and this write - and settles it if it is there.
 *
 * `frameAt` is the frame's SERVER time, the order the store evicts in. A frame with none is not kept
 * (no delivery route of this build omits it, so reaching that branch is a defect upstream, said at
 * error), and neither is one older than the conversation's shared history floor: nothing below the
 * floor is ever answered, so its message can never arrive.
 */
export async function keepPendingMutation(
  deps: PendingMutationDeps,
  entry: Omit<PendingMutation, 'at'>,
  frameAt: number | undefined,
  why?: string
): Promise<void> {
  if (await parkPendingMutation(deps, entry, frameAt, why)) {
    await settlePendingFor(deps, entry.conversationId, [entry.messageId]);
  }
}

/**
 * Keeps `entry` for a target that STANDS and does not open on this device (sealed under another key,
 * or left under another conversation by a move) - as {@link settlePendingFor} keeps a peer's entry
 * for such a row: a key change in flight may open it again (a PIN reseal), and an act dropped here is
 * gone for good. Held to the same bounds as every entry, and said ONCE, here, with that reason. No
 * look follows: no write can land on a row this device cannot open, and the look would only say again
 * what this line says.
 */
export async function keepPendingMutationForUnreadable(
  deps: PendingMutationDeps,
  entry: Omit<PendingMutation, 'at'>,
  frameAt: number
): Promise<void> {
  await parkPendingMutation(deps, entry, frameAt, 'targets a row this device cannot open');
}

/**
 * {@link keepPendingMutation} for a batch of one conversation: every entry written, then ONE look
 * for all their targets ({@link settlePendingFor}) - never a store read per frame.
 */
export async function keepPendingMutations(
  deps: PendingMutationDeps,
  conversationId: string,
  batch: readonly DeferredMutation[]
): Promise<void> {
  const ids = new Set<string>();
  for (const { entry, frameAt } of batch) {
    if (await parkPendingMutation(deps, entry, frameAt)) ids.add(entry.messageId);
  }
  if (ids.size > 0) await settlePendingFor(deps, conversationId, [...ids]);
}

/** Writes one entry to the store, with the checks and the log; whether anything was written. */
async function parkPendingMutation(
  deps: PendingMutationDeps,
  entry: Omit<PendingMutation, 'at'>,
  frameAt: number | undefined,
  why = 'arrived before its message'
): Promise<boolean> {
  // `why` is what the log says of the entry: a peer's frame "arrived before its message"; the
  // user's own act says what its write met.
  const { storage, deviceKey, conversations, log } = deps;
  const what = `${entry.kind} of ${short(entry.messageId)} by ${short(entry.sender)}`;
  if (frameAt === undefined || !Number.isFinite(frameAt)) {
    console.error(
      `[PENDING] ${what} arrived before its message with no server time - nothing orders it in the store, not kept`
    );
    return false;
  }
  const floor = conversations.get(entry.conversationId)?.historyFloor ?? 0;
  if (frameAt < floor) {
    log(`[PENDING] ${what} predates the history floor - its message can never arrive, not kept`);
    return false;
  }
  if (!storage) {
    // Every inbound path of this build runs with a store; one without has nowhere to keep it.
    console.error(`[PENDING] ${what} arrived before its message and there is no store to keep it`);
    return false;
  }
  let write;
  try {
    write = await storage.putPendingMutation(
      { ...entry, at: frameAt },
      PENDING_MUTATION_LIMITS,
      deviceKey()
    );
  } catch (e) {
    console.error(`[PENDING] ${what} arrived before its message and could not be kept:`, e);
    return false;
  }
  if (write.evicted > 0) countEvictions(entry.conversationId, write.evicted);
  if (write.written) noteParked(entry.conversationId, entry.messageId);
  log(
    !write.written
      ? `[PENDING] ${what} ${why} - a later one of the same sender is already kept`
      : write.kept
        ? `[PENDING] ${what} ${why} - kept for it`
        : `[PENDING] ${what} ${why} - written, then evicted by the same write (its sender is over the bound and this was its lowest)`
  );
  return write.written;
}

/**
 * Settles the mutations a WALK collected for targets it did not show - the archive replay, whose
 * bodies are buffered for the whole walk and written only at its end. Held in memory for the walk
 * (unbounded, like the walk itself), so a mutation of a body this same walk writes is never sent
 * through the BOUNDED store, where a fresh sign-in's thousands of reactions would evict each other.
 *
 * Called after EACH write of the walk's buffers, with the mutations collected since the last one -
 * at the walk's end, and at every checkpoint mid-walk for a walk decrypting in place (rows before
 * ratchet: a checkpoint stores them before it exports): ONE batched read of the targets, each target
 * the store now holds settled by a compare-and-set (`settleAgainstPending`, against its author), and
 * only what still has no target - or waits for a proof of its author - is parked in the store
 * ({@link keepPendingMutations}), where "arrived before its message" is said. A target this walk
 * writes on a LATER page is therefore parked mid-walk, and the later write's `settlePendingFor`
 * settles it - the same mutation, written once, through the store meant for it.
 */
export async function settleWalkedMutations(
  deps: PendingMutationDeps,
  conversationId: string,
  walked: readonly DeferredMutation[]
): Promise<void> {
  const { storage, deviceKey, log } = deps;
  if (!storage || walked.length === 0) return;
  const byId = new Map<string, DeferredMutation[]>();
  for (const d of walked) {
    const list = byId.get(d.entry.messageId) ?? [];
    list.push(d);
    byId.set(d.entry.messageId, list);
  }
  let found: StoredRowsById;
  try {
    found = await storage.getMessagesByIds(conversationId, [...byId.keys()], deviceKey());
  } catch (e) {
    console.error(
      `[PENDING] the store could not say which of ${byId.size} replayed target(s) of ${short(conversationId)}... it holds - their mutations are kept for them:`,
      e
    );
    found = { rows: new Map(), unreadable: new Set() };
  }
  const park: DeferredMutation[] = [];
  // The entries of each target the store holds, as the settlement reads them.
  const present = new Map<string, PendingMutation[]>();
  for (const [id, list] of byId) {
    if (found.unreadable.has(id)) {
      // Kept, as `settlePendingFor` keeps them: the row may open again (a key change in flight), and
      // a mutation dropped here is gone for good - its frame is consumed.
      console.warn(
        `[PENDING] ${list.length} replayed mutation(s) of ${short(id)} target a row this device cannot open - kept for it`
      );
      park.push(...list);
    } else if (found.rows.has(id)) {
      present.set(
        id,
        list.map((d) => ({ ...d.entry, at: d.frameAt ?? 0 }))
      );
    } else {
      park.push(...list);
    }
  }
  // ONE compare-and-set over every present target; a target merged again keeps its LAST outcome,
  // the one taken against the row that was written.
  const outcomes = new Map<string, { settlement: Settlement; author: string }>();
  if (present.size > 0) {
    try {
      await storage.mergeMessages(
        conversationId,
        [...present.keys()],
        (current) => {
          const entries = present.get(current.id);
          if (!entries) return null;
          const next = settleAgainstPending(current, settleableNow(current, entries));
          outcomes.set(current.id, { settlement: next, author: current.senderId });
          return next.fields ? mergeStoredMessage(current, settledStoredPatch(next.fields)) : null;
        },
        deviceKey()
      );
    } catch (e) {
      console.error(
        `[PENDING] the replayed mutations of ${present.size} message(s) of ${short(conversationId)}... were not persisted - kept for them:`,
        e
      );
      outcomes.clear();
    }
  }
  let settled = 0;
  for (const [id, entries] of present) {
    const list = byId.get(id) ?? [];
    const done = outcomes.get(id);
    if (!done) {
      park.push(...list);
      continue;
    }
    logDiscarded(done.settlement, done.author);
    if (done.settlement.fields) {
      showSettled(deps, conversationId, id, done.settlement.fields);
      settled++;
    }
    // What the row did not take - retained for a proven copy of an unproven body, or an edit held
    // back from a preview (`settleableNow`) - goes to the store; what it consumed or refused does not.
    const done_ = new Set([...done.settlement.consumed, ...done.settlement.discarded]);
    list.forEach((d, k) => {
      if (!done_.has(entries[k])) park.push(d);
    });
  }
  log(
    `[PENDING] ${walked.length} replayed mutation(s) of ${short(conversationId)}...: ${settled} message(s) took theirs, ${park.length} wait in the store`
  );
  await keepPendingMutations(deps, conversationId, park);
}

/**
 * The entries waiting for `ids` in `conversationId`, grouped by message - what a writer folds into
 * the bodies it is about to write ({@link settleAgainstPending}). Empty when there is no store or the
 * read fails, which is said: the entries then stay, and the writer's {@link settlePendingFor} after
 * its write settles them.
 */
export async function pendingFor(
  deps: Pick<PendingMutationDeps, 'storage' | 'deviceKey'>,
  conversationId: string,
  ids: readonly string[]
): Promise<Map<string, PendingMutation[]>> {
  const read = await readPending(deps, conversationId, ids);
  return read.ok ? read.waiting : new Map();
}

/**
 * {@link pendingFor}, with a FAILED read (said here) kept apart from an empty one - an answer the
 * retry must not read as "none".
 */
async function readPending(
  deps: Pick<PendingMutationDeps, 'storage' | 'deviceKey'>,
  conversationId: string,
  ids: readonly string[]
): Promise<{ ok: true; waiting: Map<string, PendingMutation[]> } | { ok: false; cause: unknown }> {
  const out = new Map<string, PendingMutation[]>();
  if (!deps.storage || ids.length === 0) return { ok: true, waiting: out };
  let read;
  try {
    read = await deps.storage.getPendingMutations(conversationId, ids, deps.deviceKey());
  } catch (e) {
    console.error(
      `[PENDING] the mutations awaiting ${ids.length} message(s) of ${short(conversationId)}… could not be read:`,
      e
    );
    return { ok: false, cause: e };
  }
  if (read.removedUnreadable > 0) {
    // Found under this key's tags, so written under this key: bytes that no longer open are damaged,
    // and nothing could ever apply them. Removed by the read itself, said once for the batch.
    console.warn(
      `[PENDING] ${read.removedUnreadable} mutation(s) awaiting messages of ${short(conversationId)}... no longer open under this device's key - removed`
    );
  }
  for (const entry of read.entries) {
    const list = out.get(entry.messageId) ?? [];
    list.push(entry);
    out.set(entry.messageId, list);
  }
  return { ok: true, waiting: out };
}

/**
 * The entries already said by {@link logDiscarded} in this session, by their identity and rank. A
 * retained entry is settled again at every look at its message, and saying it each time is the
 * noise that hides the next defect: each entry is said ONCE.
 */
const saidEntries = new Set<string>();

/** Whether `entry` (at its rank) is said for the first time, recording that it now is. */
function firstSaying(entry: PendingMutation, verdict: 'discarded' | 'retained'): boolean {
  const key = [
    verdict,
    entry.conversationId,
    entry.messageId,
    entry.sender,
    entry.kind,
    entry.slot,
    entry.rank,
  ].join('\u0000');
  if (saidEntries.has(key)) return false;
  saidEntries.add(key);
  return true;
}

/**
 * Logs what a settlement refused, ONCE per entry: each entry discarded for good (only a message's
 * author may delete or edit it), and each one retained because the body's author is a claim nobody
 * proved.
 */
export function logDiscarded(
  settlement: Pick<Settlement, 'discarded' | 'retained'>,
  author: string
): void {
  for (const entry of settlement.discarded) {
    if (!firstSaying(entry, 'discarded')) continue;
    console.warn(
      `[PENDING] Discarded a ${entry.kind} of ${short(entry.messageId)} by ${short(entry.sender)} - its author is ${short(author)}, and only an author may ${entry.kind} it`
    );
  }
  for (const entry of settlement.retained) {
    if (!firstSaying(entry, 'retained')) continue;
    console.log(
      `[PENDING] Kept a ${entry.kind} of ${short(entry.messageId)} by ${short(entry.sender)} for a proven copy - the body's author ${short(author)} is a claim nobody proved`
    );
  }
}

/** The stored half of a settlement. */
export function settledStoredPatch(fields: SettledFields): StoredMessagePatch {
  return { ...fields };
}

/** A shown message with a settlement applied. */
export function settledChatMessage(msg: ChatMessage, fields: SettledFields): ChatMessage {
  return {
    ...msg,
    ...(fields.isDeleted ? { isDeleted: true } : {}),
    ...(fields.content !== undefined ? { content: fields.content } : {}),
    ...(fields.isEdited ? { isEdited: true } : {}),
    ...(fields.editedAt !== undefined ? { editedAt: new Date(fields.editedAt) } : {}),
    ...(fields.reactions ? { reactions: fields.reactions } : {}),
  };
}

/**
 * The entries `target` can take NOW. A push PREVIEW ({@link isPushPreview}) is not the body:
 * an edit applied to its caption is laid under the body when the body arrives (the upgrade takes
 * the body's content), so an edit of a preview waits - kept, never consumed - for the upgrade,
 * which settles it against the body itself. A deletion (absorbing) and reactions (unioned by the
 * upgrade) apply to a preview as to any row.
 */
export function settleableNow(
  target: Pick<SettleTarget, 'isDeleted' | 'content'> & { isFcmPreview?: boolean },
  entries: readonly PendingMutation[]
): PendingMutation[] {
  if (!isPushPreview(target)) return [...entries];
  return entries.filter((e) => e.kind !== 'edit');
}

/**
 * Settles every entry waiting for `ids` whose message now exists, and removes those entries.
 *
 * **AN ENTRY IS CONSUMED ONLY ONCE THE ROW AT REST CARRIES IT.** A writer shows a message before it
 * stores it, so a message can be shown and not stored yet: the settlement is applied to what is shown
 * and the entries are KEPT, for the writer's own look after its write. Consuming them against memory
 * alone lost the mutation at rest, and a reload brought the body back. A message still absent keeps
 * its entries; a stored row this device cannot open is left alone, and so are they.
 *
 * Resolves the targets that are STUCK, each with its failure: entries wait for them, and either their
 * row stands and the entries could not be written onto it, or the store could not be read to say -
 * what {@link retryParkedMutations} says. Never throws for a store failure: each is said where it
 * happens.
 */
export async function settlePendingFor(
  deps: PendingMutationDeps,
  conversationId: string,
  ids: readonly string[]
): Promise<{ stuck: StuckTarget[] }> {
  const { storage, deviceKey, conversations, log } = deps;
  if (!storage) return { stuck: [] };
  const read = await readPending(deps, conversationId, ids);
  if (!read.ok) return { stuck: ids.map((id) => ({ id, cause: read.cause })) };
  const waiting = read.waiting;
  if (waiting.size === 0) return { stuck: [] };

  const shown = new Map(
    (conversations.get(conversationId)?.messages ?? []).map((row) => [row.id, row])
  );
  let stored: Map<string, SettleTarget>;
  let unreadable: Set<string>;
  try {
    const read = await storage.getMessagesByIds(conversationId, [...waiting.keys()], deviceKey());
    stored = read.rows;
    unreadable = read.unreadable;
  } catch (e) {
    console.error(
      `[PENDING] the store could not say which of ${waiting.size} message(s) of ${short(conversationId)}... it holds - their mutations stay kept:`,
      e
    );
    return { stuck: [...waiting.keys()].map((id) => ({ id, cause: e })) };
  }

  const consumed: PendingMutation[] = [];
  const stuck: StuckTarget[] = [];
  for (const [id, entries] of waiting) {
    const atRest = stored.get(id);
    if (!atRest) {
      const onScreen = shown.get(id);
      if (!onScreen) continue;
      const now = settleableNow(onScreen, entries);
      if (now.length === 0) continue;
      const settlement = settleAgainstPending(onScreen, now);
      if (settlement.fields) showSettled(deps, conversationId, id, settlement.fields);
      log(
        unreadable.has(id)
          ? `[PENDING] ${short(id)} is shown and its stored row does not open on this device - ${entries.length} mutation(s) applied to the screen, kept in case the row opens again`
          : `[PENDING] ${short(id)} is shown and not stored yet - ${entries.length} mutation(s) applied to the screen, kept for its write`
      );
      continue;
    }
    // Settled against the row at rest - what must carry the entries - INSIDE the compare-and-set:
    // `merge` sees the row as it stands at the write, never the copy read above.
    let settlement: Settlement | null = null;
    try {
      await storage.mergeMessages(
        conversationId,
        [id],
        (current) => {
          const next = settleAgainstPending(current, settleableNow(current, entries));
          settlement = next;
          return next.fields ? mergeStoredMessage(current, settledStoredPatch(next.fields)) : null;
        },
        deviceKey()
      );
    } catch (e) {
      // Not removed: the entries are kept and settle again at the next look.
      console.error(`[PENDING] the settled state of ${short(id)} was not persisted:`, e);
      stuck.push({ id, cause: e });
      continue;
    }
    const done = settlement as Settlement | null;
    if (!done) {
      log(`[PENDING] ${short(id)} left the store before its mutations settled - they stay kept`);
      continue;
    }
    logDiscarded(done, atRest.senderId);
    consumed.push(...done.consumed);
    if (!done.fields) continue;
    showSettled(deps, conversationId, id, done.fields);
    log(
      `[PENDING] ${short(id)} met ${done.consumed.length} mutation(s) that arrived before it - ${shown.has(id) ? 'shown and stored' : 'stored, not shown'}`
    );
  }
  if (consumed.length === 0) return { stuck };
  try {
    await storage.deletePendingMutations(consumed, deviceKey());
  } catch (e) {
    // Settling them again is a no-op (see the module header), so a failed removal costs a re-read.
    console.error(`[PENDING] ${consumed.length} settled mutation(s) were not removed:`, e);
  }
  return { stuck };
}

/** Applies settled `fields` to what the screen draws of message `id`. */
function showSettled(
  deps: Pick<PendingMutationDeps, 'conversations' | 'messageReactions'>,
  conversationId: string,
  id: string,
  fields: SettledFields
): void {
  if (fields.reactions) deps.messageReactions.set(conversationId, id, fields.reactions);
  // A settled deletion reaches the quotes of the message, shown or not.
  if (fields.isDeleted) markQuoteParentDeleted(conversationId, id);
  const c = deps.conversations.get(conversationId);
  if (!c || !c.messages.some((row) => row.id === id)) return;
  deps.conversations.set(conversationId, {
    ...c,
    messages: c.messages.map((row) => (row.id === id ? settledChatMessage(row, fields) : row)),
  });
}
