import { swallowed } from '$lib/utils/swallowed';
import type { HistoryPage } from '$lib/mls-client/historyTypes';
import { startVisibleStopwatch } from '$lib/utils/visibleClock';
import type { WalkPhase } from './historyReplayMeter';
import { fromBase64 } from '$lib/utils/hex';
import type { IStorage, StoredMessage } from '$lib/db';
import type { StoredMessagePatch } from '$lib/db/types';
import { mergeStoredMessage } from '$lib/db/messagePayload';
import {
  ConversationRefusedError,
  mergeMessagesIsolated,
  saveMessagesIfAbsentIsolated,
} from '$lib/db/rowWriteFailure';
import { reportRowHealth } from '$lib/mls-client/rowHealthReport';
import { movedKeyOf } from './conversationMoves';
import {
  ConversationBeingDeletedError,
  isConversationBeingDeleted,
  registerConversationWriter,
} from '$lib/db/conversationDeletion';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import type { ChatMessage, Conversation, MessageReaction, ReadWatermarks } from '$lib/types';
import type { IMlsService } from '$lib/mlsService';
import {
  isInsideExclusion,
  keepOutsideOwnWindows,
  readOwnWithheldWindows,
} from './historyEntitlement';
import type { ExclusionWindow } from '$lib/mls-client/mlsDeliveryApi';
import type { MlsBatchProcessResult } from '$lib/mls-client/IMlsService';
import type { MlsDecryptSession } from '$lib/mls-client/mlsDecryptSession';
import { RowHoldRefusedError, type RowOwed } from '$lib/mls-client/rowsOwed';
import { SYSTEM_EVENTS_OWING_THEIR_ROW } from '$lib/mls-client/messagePipeline/systemEventsOwingTheirRow';
import {
  applyReplaySystemEvent,
  replayMutationIsAuthorised,
  type PendingHistoryMessage,
} from './historySystemEvents';
import { decodeAppMessage } from '$lib/proto/codec';
import { recordAuthorship, type RecordedAuthorship } from '$lib/crypto/messageAuthorship';
import { drainForkFindings } from '$lib/mls-client/integrityFindings';
import { resolveDisplayNames } from '$lib/utils/users/displayName';
import { chat_system_message_deleted } from '$lib/paraglide/messages';
import { applyEditToBody, editFitsBody, envelopeBodyText } from '$lib/envelope';
import {
  appMsgToEnvelope,
  isOwnMessage,
  isSystemSender,
  mapStoredMessagesToChatMessages,
  resolveMessageTimestamp,
} from '$lib/utils/chat/messageUtils';
import { parseServerTimestampMs } from '$lib/mls-client/incomingDelivery';
import { noteServerTime } from '$lib/utils/chat/serverClock';
import {
  frameFingerprint,
  noteFrameDispatchFailed,
  noteFrameProcessed,
} from '$lib/mls-client/inboundFrameLedger';
import { checkVerifiedSender } from '$lib/mls-client/verifiedSender';
import { isFrameFromThisDevice } from '$lib/mls-client/ownDeviceFrame';
import { classifyIncomingDecryptError } from '$lib/mls-client/mlsDecryptError';
import { markEpochGap } from '$lib/utils/chat/epochGapRegistry';
import { escalateReconciliation } from '$lib/utils/chat/historyReconcile';
import { normalizeMessageId } from '$lib/utils/chat/messageUtils';
import { yieldToMainThread } from '$lib/utils/scheduling/yieldToMainThread';
import { applyReaction, mergeReactions } from '$lib/utils/chat/messageReactions';
import { mergeReadWatermarks } from '$lib/utils/chat/readState';
import { mergeHistoryFloor } from '$lib/utils/chat/historyWindow';
import { holdsGroupState } from './groupUsability';
import { boundSeenEntries, enforceSeenLedgerBudget, noteLedgerWritten } from './seenLedgerBounds';
import { readStateLedger, stageStateLedger, STATE_LEDGER } from '$lib/mls-client/stateLedgers';
import { ADDRESSABLE_HALF, canonicalUserId } from '$lib/mls-client/leafIdentity';
import { editSupersedes } from './editPrecedence';
import {
  settlePendingFor,
  settleWalkedMutations,
  type DeferredMutation,
  type PendingMutationDeps,
} from './pendingMutationStore';
import type { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

/**
 * The newest time THE SERVER stamped on a page of its history log (`timestamp` is the `receivedAt`
 * the delivery service wrote when it accepted the frame), or `undefined` for a page that states none.
 *
 * WHY THE REPLAY NOTES IT (third review of #2824, 1). A device that joined every group by external
 * commit and restored everything from this replay receives no live frame until the next message, so
 * `serverClock` knew nothing and the server read mark could not move (`serverMarkCeiling`): a
 * conversation read in that window showed its badge again after a restart. These rows ARE the
 * server's word, the same value that dates each replayed row - and ONLY they are read here: nothing
 * a frame's plaintext carries (a relayed bundle row's `serverTimestamp`, a read mark's `at`) reaches
 * the clock, so a replay can never raise it past what the server sent.
 */
export function newestServerRowTime(
  rows: ReadonlyArray<{ timestamp?: unknown }>
): number | undefined {
  let newest: number | undefined;
  for (const row of rows) {
    const at = parseServerTimestampMs(row.timestamp);
    if (at !== undefined && (newest === undefined || at > newest)) newest = at;
  }
  return newest;
}

/**
 * The in-memory key of a group's seen-ciphertext set. It was also its `localStorage` key until
 * 2026-10-26; the set itself now lives in the MLS state ({@link STATE_LEDGER.seen}).
 */
function seenHistoryKey(userId: string, groupId: string): string {
  return ACCOUNT_KEY.seenCipher(userId, groupId);
}

/** Return the localStorage key used to persist the last-processed Redis stream ID for incremental history fetching. */
function lastStreamIdKey(userId: string, groupId: string): string {
  return ACCOUNT_KEY.lastStreamId(userId, groupId);
}

/** Return the localStorage key used to persist per-ciphertext retry counters for undecryptable history frames. */
function retryCipherKey(userId: string, groupId: string): string {
  return ACCOUNT_KEY.retryCipher(userId, groupId);
}

/**
 * Max number of separate replay runs an `epoch-gap` / `wrong-epoch` history frame may stay
 * un-seen (retryable) before it is treated as permanently undecryptable and consumed. Bounds the
 * per-sync refetch storm caused by frames that no epoch catch-up can ever resolve (an external
 * joiner's pre-join / forked-epoch ciphertexts) while still leaving room for a genuinely transient
 * gap to heal across a few reconnects. [[M2]]
 */
const MAX_HISTORY_DECRYPT_RETRIES = 6;

/**
 * Decides how a recoverable history decrypt failure (`epoch-gap` / `wrong-epoch`) should be
 * handled given how many prior replay runs already left this exact ciphertext un-seen. Returns
 * the incremented attempt count and whether the frame should stay retryable (`retry: true` -> keep
 * it un-seen so a later epoch catch-up can decrypt it) or be given up on (`retry: false` -> mark it
 * seen to stop the per-sync refetch storm from a frame no catch-up can ever resolve). [[M2]]
 */
export function nextHistoryRetryDecision(priorAttempts: number): {
  attempts: number;
  retry: boolean;
} {
  const attempts = priorAttempts + 1;
  return { attempts, retry: attempts < MAX_HISTORY_DECRYPT_RETRIES };
}

/** Load the per-ciphertext retry counters from localStorage (fingerprint -> failed-replay count). */
function loadRetryCipherCounts(userId: string, groupId: string): Map<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(retryCipherKey(userId, groupId)) ?? '[]');
    return new Map(Array.isArray(raw) ? raw : []);
  } catch (err) {
    console.warn(
      `[HISTORY] Retry counters for ${groupId.slice(0, 8)} are unreadable, restarting from zero - ` +
        `a permanently undecryptable frame gets ${MAX_HISTORY_DECRYPT_RETRIES} more refetches: ${String(err)}`
    );
    return new Map();
  }
}

/** Persist the retry counters, capped at 2 000 entries (keeps the most-recently-touched) to bound growth. */
function saveRetryCipherCounts(userId: string, groupId: string, counts: Map<string, number>): void {
  const MAX_ENTRIES = 2000;
  const entries = [...counts.entries()];
  const bounded =
    entries.length > MAX_ENTRIES ? entries.slice(entries.length - MAX_ENTRIES) : entries;
  try {
    if (bounded.length === 0) {
      localStorage.removeItem(retryCipherKey(userId, groupId));
    } else {
      localStorage.setItem(retryCipherKey(userId, groupId), JSON.stringify(bounded));
    }
  } catch (err) {
    console.warn(
      `[HISTORY] Retry counters for ${groupId.slice(0, 8)} were not persisted (${bounded.length} ` +
        `entries) - the ladder restarts at zero on the next replay: ${String(err)}`
    );
  }
}

/** Read the last-processed Redis stream ID from localStorage; returns undefined if not set. */
export function readHistoryStreamCursor(userId: string, groupId: string): string | undefined {
  return localStorage.getItem(lastStreamIdKey(userId, groupId)) ?? undefined;
}

function loadLastStreamId(userId: string, groupId: string): string | undefined {
  return readHistoryStreamCursor(userId, groupId);
}

/** Persist the latest processed Redis stream ID so the next history fetch is incremental. */
function saveLastStreamId(userId: string, groupId: string, streamId: string): void {
  try {
    localStorage.setItem(lastStreamIdKey(userId, groupId), streamId);
  } catch (err) {
    console.warn(
      `[HISTORY] Stream cursor ${streamId} for ${groupId.slice(0, 8)} was not persisted - the next ` +
        `replay refetches from the previous cursor: ${String(err)}`
    );
  }
}

/**
 * ONE set per (user, group), shared by the archive replay and by live delivery.
 *
 * The sharing is a CORRECTNESS requirement, not a saved parse. The replay loads this set when it
 * starts and mutates it for the whole walk, and every checkpoint stages it into the MLS state
 * ({@link stagePendingHistoryMarks}). A live mark held in a separate copy would be erased by
 * that write - made from a set taken before the mark existed - and the false loss it exists to
 * prevent would return at the next reload, unchanged. Two writers and one durable slot is
 * last-write-wins; the only fix is that there be one object.
 */
const seenCache = new Map<string, Set<string>>();

/**
 * Load the set of already-seen ciphertext fingerprints for a group, hydrating the shared cache once
 * from the ledger the MLS state carries (`stateLedgers.ts`).
 */
function loadSeenCipherHashes(userId: string, groupId: string): Set<string> {
  const cacheKey = seenHistoryKey(userId, groupId);
  const cached = seenCache.get(cacheKey);
  if (cached) return cached;
  let hydrated: Set<string>;
  try {
    const stored: unknown = JSON.parse(readStateLedger(userId, STATE_LEDGER.seen(groupId)) ?? '[]');
    hydrated = new Set(
      Array.isArray(stored) ? stored.filter((e): e is string => typeof e === 'string') : []
    );
  } catch (err) {
    console.warn(
      `[HISTORY] The seen-ciphertext set for ${groupId.slice(0, 8)} is unreadable, starting empty - ` +
        `every archived frame is replayed as new until it is rebuilt: ${String(err)}`
    );
    hydrated = new Set();
  }
  seenCache.set(cacheKey, hydrated);
  return hydrated;
}

/**
 * Stages the seen-ciphertext set INTO THE MLS STATE the checkpoint is about to export. Fingerprints
 * and row keys each keep their own cap and the number of ledgers per user is capped too
 * ({@link ./seenLedgerBounds}), so the state cannot grow without limit and one namespace cannot
 * evict the other.
 */
function stageSeenCipherHashes(userId: string, groupId: string, hashes: Set<string>): void {
  stageStateLedger(userId, STATE_LEDGER.seen(groupId), JSON.stringify(boundSeenEntries(hashes)));
  for (const evicted of noteLedgerWritten(userId, groupId)) {
    stageStateLedger(userId, STATE_LEDGER.seen(evicted), null);
    forgetEvictedSeenLedger(userId, evicted);
  }
}

/** Drops this document's copy of a ledger the bound evicted, so no later write puts it back. */
function forgetEvictedSeenLedger(userId: string, groupId: string): void {
  const evictedKey = seenHistoryKey(userId, groupId);
  seenCache.delete(evictedKey);
  pendingCheckpointMarks.delete(evictedKey);
}

/**
 * Makes room in the MLS state for a key-group frame about to be decrypted and KEPT
 * (mls-desync-prevention section 11): the seen ledgers are brought within what the kept frames, this
 * one's `reserve` included, leave them - BEFORE the decrypt spends its generation, so the state the
 * next checkpoint exports holds both within `APP_LEDGERS_BYTE_BUDGET`.
 */
export function makeRoomToKeepFrame(userId: string, reserve: number): void {
  for (const evicted of enforceSeenLedgerBudget(userId, reserve)) {
    forgetEvictedSeenLedger(userId, evicted);
  }
}

/**
 * Drops this document's in-memory sets for `userId`, because the MLS state is being OPENED and its
 * ledgers are the only truth from now on (`BaseMlsService.openStateLedgers`).
 *
 * A set kept from before - an earlier login in this document - may hold marks whose ratchet advance
 * the state being opened does not: its last checkpoint may never have landed. Kept, they would SKIP
 * frames whose generation is unspent, the unsurvivable direction.
 */
export function forgetSeenCipherCaches(userId: string): void {
  const prefix = seenHistoryKey(userId, '');
  // Deleting the entry being visited is defined for a Map: iteration carries on with the next.
  for (const key of seenCache.keys()) if (key.startsWith(prefix)) seenCache.delete(key);
  for (const [key, entry] of pendingCheckpointMarks) {
    if (entry.userId === userId) pendingCheckpointMarks.delete(key);
  }
}

/**
 * Record that this device has CONSUMED a frame's ratchet generation outside the archive replay.
 *
 * Live delivery and the queue drain both decrypt frames the shared archive also holds, and neither
 * moves this device's position in that archive. The replay later walks the same row, finds a
 * generation already spent, and reports it as real loss - for a message the device received
 * perfectly, displayed, and still holds. That is a false alarm on the one signal that must never
 * cry wolf, and on prod it fired on every device's own ordinary traffic.
 *
 * The mark is keyed on the frame's BYTES because they are the only thing the two paths share: an
 * archive row is addressed by a Redis stream id, a live envelope by a `queued_message` uuid, and
 * the two namespaces never intersect - the server discards the stream id at write time. The
 * ciphertext does intersect: the SAME string is written to the stream and published in the
 * envelope, with no re-encoding anywhere between them.
 *
 * NOT called from the Android background decrypt. That path loads a throwaway copy of the state and
 * never writes `mls.bin` back (`src-tauri/src/mobile/background.rs`), so the foreground genuinely
 * does read the frame again from its queue; marking it consumed there would skip a message that
 * nobody has read.
 *
 * DURABLE WITH THE CHECKPOINT THAT HOLDS ITS ADVANCE, NOT ON ITS OWN (2026-10-17). The in-memory
 * set answers every question of this session the instant the mark is added; the stored copy only
 * has to survive a reload, and a reload restores the ratchet as the last checkpoint left it. So
 * the mark waits for {@link stagePendingHistoryMarks}, like the replay's. It used to be written on
 * its own microtask, which coalesced only the marks of ONE synchronous turn: a queue drain awaits
 * between frames, so every frame re-stringified a set capped at five thousand entries into
 * `localStorage` - and each of those writes declared a fingerprint durable before the ratchet
 * advance it stands for was, the direction that tells the next replay to skip a frame (see
 * {@link stagePendingHistoryMarks}).
 */
export function markHistoryFrameConsumed(
  userId: string,
  groupId: string,
  fingerprint: string
): void {
  if (!userId || !groupId) return;
  const seen = loadSeenCipherHashes(userId, groupId);
  if (seen.has(fingerprint)) return;
  seen.add(fingerprint);
  noteMarksPending(userId, groupId);
}

/**
 * THE ONE GESTURE EVERY SUCCESSFUL DECRYPT OWES, both ledgers at once.
 *
 * `markHistoryFrameConsumed` is the durable half and `noteFrameProcessed` the in-memory ring; they
 * answer different questions over different lifetimes and every consumer needs both, so a consumer
 * that has to remember two calls is a consumer that will make one. `setupMessageHandler` had a
 * private `noteConsumed` doing exactly this and its docblock enumerated "both call sites" - of
 * ITSELF. **There were four other places that hand bytes to `processIncomingMessage`**, and two of
 * them spend a generation with no trace: the buffered-message replay that runs when a Welcome lands,
 * and `attemptCommitReplay`, which re-applies missed commits and whose own comment says a commit
 * consumes its generation exactly like a message does.
 *
 * WHAT THAT COSTS IS A FALSE ACCUSATION OF LOSS, and it is the loudest line the app has. The archive
 * replay later walks the same row, MLS refuses it (`SecretReuseError` - the generation is spent),
 * and the client reports `frame never read here and unreadable for good` and asks a peer to
 * reconcile history it already holds. Measured on TAB-3b, 2026-09-07: the seen set for that group
 * held 1 691 frame fingerprints and 1 800 row keys, and NOT ONE of the accused frames' fingerprints
 * - a set that works, missing exactly the frames these two paths consumed.
 *
 * `historyFrameConsumptionSeam.test.ts` asserts that every caller of `processIncomingMessage` in the
 * tree either reaches this or is listed there with its reason, because "remember to call it" is the
 * obligation that produced the defect.
 *
 * @param userId this device's account
 * @param groupId the MLS group whose ratchet advanced
 * @param frame the exact bytes handed to MLS - the only thing the live and archive paths share
 */
export function noteFrameConsumed(userId: string, groupId: string, frame: Uint8Array): void {
  const fingerprint = frameFingerprint(frame);
  noteFrameProcessed(groupId, fingerprint);
  markHistoryFrameConsumed(userId, groupId, fingerprint);
}

/**
 * TAKES BACK {@link noteFrameConsumed} for a frame that decrypted and whose DISPATCH THREW (review of
 * #3851): its generation is spent, its effect never landed. Without this the server's next copy
 * failed `SecretReuseError`, found the marks, and was acknowledged as a duplicate - the effect lost
 * for good. With the ring entry turned into a failed dispatch and the durable mark removed (the set
 * re-registered, so the next checkpoint writes it without the mark), that copy - in this session or
 * after a reload - is judged a LOSS and raises the id-addressed reconcile.
 *
 * Removing a mark is the survivable direction: at worst a frame read is re-accused, never skipped.
 */
export function retractFrameConsumed(userId: string, groupId: string, fingerprint: string): void {
  noteFrameDispatchFailed(groupId, fingerprint);
  if (!userId || !groupId) return;
  if (loadSeenCipherHashes(userId, groupId).delete(fingerprint)) noteMarksPending(userId, groupId);
}

/**
 * Has this device already consumed this exact ciphertext, in ANY session?
 *
 * The mirror of {@link markHistoryFrameConsumed}, and it exists because the ledger was one-way.
 * Live delivery told the replay what it had consumed; the replay told live delivery nothing, so a
 * frame the replay had just decrypted arrived live moments later, found a spent generation, and was
 * reported as a LOST frame for a message this device was already displaying (WP-FALSELOSS-2,
 * measured on prod 2026-08-13: three MSG checks dirty, `copiesOnReceiver: 1` in the very record
 * carrying the loss).
 *
 * The in-memory ring (`hasFrameBeenProcessed`) cannot answer this. It holds 200 frames per group and
 * dies with the page, so it can only speak for what THIS session delivered live - and a consumption
 * made by the replay, or by any earlier session, is invisible to it by construction. This set is the
 * durable half, keyed on the frame's bytes for the reason spelt out above: the two paths share no
 * identifier, only the ciphertext.
 */
export function hasHistoryFrameBeenConsumed(
  userId: string,
  groupId: string,
  fingerprint: string
): boolean {
  if (!userId || !groupId) return false;
  return loadSeenCipherHashes(userId, groupId).has(fingerprint);
}

/**
 * Groups whose shared set holds marks that no checkpoint has taken yet - from the archive replay
 * and from every live consumer alike ({@link markHistoryFrameConsumed}).
 *
 * They deliberately do NOT drain on their own: a mark may only reach the disk WITH the ratchet
 * advance that justifies it, so it waits for a checkpoint to carry it. That is also what bounds the
 * writes: one per group per checkpoint, however many frames a drain decrypts.
 */
const pendingCheckpointMarks = new Map<string, { userId: string; groupId: string }>();

/**
 * Declares that something was marked for this group that no checkpoint carries yet.
 *
 * Idempotent - it is a `Map.set`, so the walk may call it on every mark without cost, which is
 * exactly why it is called there rather than once at the top: registering before anything is marked
 * would make every checkpoint write a set it did not change.
 */
function noteMarksPending(userId: string, groupId: string): void {
  if (!userId || !groupId) return;
  pendingCheckpointMarks.set(seenHistoryKey(userId, groupId), { userId, groupId });
}

/**
 * Stages every pending group's marks INTO THE MLS STATE the checkpoint is about to export - the
 * replay's and, since 2026-10-17, live delivery's ({@link markHistoryFrameConsumed}).
 *
 * Called by `BaseMlsService.persistCheckpoint` immediately before the platform's export, with
 * nothing awaited in between on the web, where the export is synchronous on this thread. Every mark
 * staged here follows a decrypt that completed before this call, so the export - taken now on the
 * web, a moment later on native, whose decrypts all complete before their marks are made - holds
 * its ratchet advance. And because the marks travel IN the state (`stateLedgers.ts`), they reach the
 * disk with that advance or not at all.
 *
 * ## What it replaced, and the window that closed (KILL-2, 2026-10-26)
 *
 * The marks used to be written to `localStorage` AFTER the checkpoint landed, because the two
 * orderings of two stores are not symmetric: a mark ahead of its ratchet SKIPS a frame whose
 * generation was never spent - a message lost for good - while a ratchet ahead of its mark only
 * re-accuses a frame that was read. That chose the survivable direction and left its window open,
 * and the window was not microseconds: `localStorage` reaches the disk seconds after the write, so a
 * browser killed in that delay kept the ratchet and lost the marks. KILL-2 measured the result - a
 * read receipt consumed seconds before the kill was re-walked, MLS answered `SecretReuseError`, and
 * the client accused it of `frame never read here and unreadable for good` and asked for a reconcile.
 * One write holding both has no direction to choose.
 *
 * ## Why the end of the walk was the wrong moment, still true
 *
 * `flushEncryptedInternal` is not gated by the bulk-ingest depth (only `persistNow` is), so any
 * structural mutation DURING a walk lands a checkpoint that makes the ratchet durable mid-walk.
 * Marks committed only at the end of the walk were behind it - proved by insertion order on TAB-3b,
 * 2026-09-07, where all six accused row keys sat at the END of a 3 511-entry set. Every checkpoint
 * stages what is pending, so none of them leaves marks behind.
 *
 * A group marked again after this call stays pending (a later mark re-registers it), so the next
 * checkpoint carries the rest.
 *
 * @param userId this device's account - marks for other accounts are never staged
 * @returns how many groups were staged
 */
export function stagePendingHistoryMarks(userId: string): number {
  if (!userId) return 0;
  let staged = 0;
  for (const [key, entry] of pendingCheckpointMarks) {
    if (entry.userId !== userId) continue;
    pendingCheckpointMarks.delete(key);
    const set = seenCache.get(key);
    if (!set) continue;
    stageSeenCipherHashes(userId, entry.groupId, set);
    staged++;
  }
  return staged;
}

/**
 * The end of an archive walk: its marks join the shared seen set - registered for the next
 * checkpoint - when its rows were written AND its session's advance is the live client's
 * (`installed`), and are dropped otherwise, said once with the count (2026-12-02).
 *
 * ONE LINE FOR A REFUSED INSTALL (review of #4382): the refusal itself was said at WARN where it was
 * decided (`installUnlessOvertaken`, a failed finalize); here its two consequences - the marks
 * dropped, the stream cursor not committed (`replayConversationHistory`) - are one INFO line.
 *
 * WHAT A DROP COSTS, by session kind. A WORKER session whose install was refused discarded its
 * advance: the frames are unspent in the live client, and the next replay decrypts them again. A
 * SEQUENTIAL session (Tauri, the web fallback) advanced the live client IN PLACE as it decrypted, so
 * a walk that threw before its rows leaves an advance with neither rows nor marks: the next replay
 * finds those frames spent (`SecretReuseError`), accuses them and reconciles - a peer re-sends what
 * this device lacks. A re-accusation, never the silent loss a mark ahead of its rows was.
 */
function publishWalkMarks(
  userId: string,
  groupId: string,
  marks: ReadonlySet<string>,
  rowsWritten: boolean,
  installed: boolean
): void {
  if (!installed) {
    console.info(
      `[History] the walk of ${groupId.slice(0, 8)}... was not installed (its refusal is said above): ${marks.size} mark(s) dropped and its stream cursor not committed - the next replay walks it again`
    );
    return;
  }
  if (marks.size === 0) return;
  if (!rowsWritten) {
    console.warn(
      `[History] ${marks.size} mark(s) of the walk of ${groupId.slice(0, 8)}... dropped: its rows were not all written or its advance was not installed - the next replay walks those rows again`
    );
    return;
  }
  const seen = loadSeenCipherHashes(userId, groupId);
  for (const key of marks) seen.add(key);
  noteMarksPending(userId, groupId);
}

/** @internal Drops the shared sets between Vitest cases, so one case cannot answer another's question. */
export function resetSeenCipherCacheForTests(): void {
  seenCache.clear();
  pendingCheckpointMarks.clear();
}

/**
 * The body a replayed row is stored with, from the two sources that can claim it: the frame just
 * decrypted from the archive (`pm`) and the row this device already holds (`prev`).
 *
 * A deletion wins outright, from either source - a tombstone is final, and writing the row without
 * it would put the deleted plaintext back on disk.
 *
 * An EDIT is the interesting case and it is a split: the TEXT is this device's, because the event
 * that produced it may already be in `seenCipherHashes` and will never replay again, while the BODY
 * is the archive's, because only the body carries the reply reference and the media reference.
 * This used to keep `prev.content` whole, which was right while an edit wrote a whole body - it does
 * not (`applyEditToBody`), so a row edited before that fix holds a bare text and has lost its quote.
 * A replay is the one occasion the original frame is in hand again, so it is repaired here.
 */
export function replayedRowBody(
  prev: Pick<StoredMessage, 'content' | 'isDeleted' | 'isEdited'> | undefined,
  pm: { content: string; isDeleted?: boolean }
): string {
  if (prev?.isDeleted || pm.isDeleted) return chat_system_message_deleted();
  if (prev?.isEdited) return applyEditToBody(pm.content, envelopeBodyText(prev.content));
  return pm.content;
}

/**
 * A PROVEN stored row against a MARKED copy of it. The copy's sender, body and time are a relayer's
 * word and never move; what it carries on a proof of its own does - the vetting applied an author's
 * signed tombstone or edit to it (`writeMergedPending` keeps `deleteProof` / `editProof` only then),
 * and dropping it here would leave a row its author deleted visible for ever. Reactions merge pair by
 * pair, as vetted.
 */
function provenRowUnderMarkedCopy(
  prev: StoredMessage,
  pm: Omit<PendingHistoryMessage, 'ingestSequence'>
): StoredMessage {
  const reactions = mergeReactions(prev.reactions ?? [], pm.reactions ?? []);
  const kept: StoredMessage = reactions ? { ...prev, reactions } : prev;
  // A mutation's proof names the author it was verified against: the MARKED copy's claimed sender.
  // It speaks for the proven row only when that is the same author.
  if (prev.isDeleted || canonicalUserId(pm.senderId) !== canonicalUserId(prev.senderId)) {
    return kept;
  }
  if (pm.isDeleted && pm.deleteProof) {
    console.debug(
      `[HISTORY_REPLAY] a signed deletion carried by an unverified copy tombstones proven ${at8(prev.id)}`
    );
    const tombstone: StoredMessage = {
      ...kept,
      isDeleted: true,
      content: chat_system_message_deleted(),
      deleteProof: pm.deleteProof,
    };
    // A tombstone keeps only its own proof - the original bytes go with the body.
    delete tombstone.authorship;
    delete tombstone.editProof;
    delete tombstone.isEdited;
    delete tombstone.editedAt;
    return tombstone;
  }
  if (
    pm.isEdited &&
    pm.editProof &&
    typeof pm.editedAt === 'number' &&
    editSupersedes({ editedAt: pm.editedAt, content: pm.content }, prev)
  ) {
    console.debug(
      `[HISTORY_REPLAY] a signed edit carried by an unverified copy applies to proven ${at8(prev.id)}`
    );
    // The signed TEXT onto the proven row's own body: the copy's envelope (reply, media) is the
    // relayer's word and stays out.
    return {
      ...kept,
      content: applyEditToBody(prev.content, envelopeBodyText(pm.content)),
      isEdited: true,
      editedAt: pm.editedAt,
      editProof: pm.editProof,
    };
  }
  return kept;
}

/** The first eight characters of an id, for a log line. */
function at8(id: string): string {
  return `${id.slice(0, 8)}…`;
}

/**
 * What the archive replay's post-save pass writes onto ONE stored row, from the row as it stands
 * now - `null` when nothing changes. Pure, so a compare-and-set may call it again on a fresher row:
 *
 * - first what a replayed bundle was allowed to change (`bundleVetting.ts`);
 * - then the reactions, MERGED pair by pair (`mergeReactions`, last write wins) - never the replay's
 *   array written over one a live frame extended meanwhile;
 * - then the author's deletion, or else the author's edit - which a tombstone refuses (it is final)
 *   and so does a later edit the row already carries (`editSupersedes`), the rules the live path
 *   applies. The stored row is the first place the author is known for a mutation whose message
 *   was not in memory when its event was replayed, so the claim is checked HERE too.
 */
export function replayedMutationsOnto(
  current: StoredMessage,
  replayed: {
    patch?: StoredMessagePatch;
    reactions?: MessageReaction[];
    deletion?: { by: string; proof?: RecordedAuthorship };
    edit?: { by: string; content: string; editedAt: Date; proof?: RecordedAuthorship };
  }
): StoredMessage | null {
  let next = replayed.patch ? mergeStoredMessage(current, replayed.patch) : current;
  if (replayed.reactions) {
    const merged = mergeReactions(next.reactions ?? [], replayed.reactions);
    if (merged) next = { ...next, reactions: merged };
  }
  const { deletion, edit } = replayed;
  if (deletion && replayMutationIsAuthorised(next, deletion.by, 'delete')) {
    next = {
      ...next,
      isDeleted: true,
      content: chat_system_message_deleted(),
      // The original bytes go with the message; the author's signed tombstone stays.
      authorship: null,
      editProof: null,
      ...(deletion.proof ? { deleteProof: deletion.proof } : {}),
    };
  } else if (
    edit &&
    !next.isDeleted &&
    editFitsBody(next.content, edit.content) &&
    editSupersedes({ editedAt: edit.editedAt.getTime(), content: edit.content }, next) &&
    replayMutationIsAuthorised(next, edit.by, 'edit')
  ) {
    next = {
      ...next,
      isEdited: true,
      // The author's signed edit, so a bundle this device writes proves the edited body.
      ...(edit.proof ? { editProof: edit.proof } : {}),
      // The accumulator holds the replacement TEXT; the body it replaces is this row's, and only
      // here is it known - see `applyEditToBody`.
      content: applyEditToBody(next.content, edit.content),
      editedAt: edit.editedAt.getTime(),
    };
  }
  return next === current ? null : next;
}

/**
 * The stored row a replay page writes for one queued message, given the row this device already
 * stores under its id (`prev`, read before the batch write). A replay re-reads what earlier runs
 * wrote, so the stored row is evidence:
 *
 * - **Never downgraded.** A stored row that is not marked keeps its sender, body, time and proofs
 *   against a copy that is MARKED - only what that copy carries on its own proof moves onto it
 *   ({@link provenRowUnderMarkedCopy}).
 * - **A proven copy replaces an unverified row entirely.** The stored row's sender, body and edit
 *   state were a relayer's word; only a tombstone survives, applied on its author's grounds.
 * - **A proof is kept** when the incoming copy carries none for the same state - re-replaying a
 *   frame without its proof does not erase the one stored.
 */
export function replayedStoredRow(
  pm: Omit<PendingHistoryMessage, 'ingestSequence'>,
  prev: StoredMessage | undefined,
  at: { id: string; conversationId: string; userId: string }
): StoredMessage {
  if (prev && !prev.restoredUnverified && pm.restoredUnverified) {
    return provenRowUnderMarkedCopy(prev, pm);
  }
  const base =
    prev?.restoredUnverified && !pm.restoredUnverified && !prev.isDeleted ? undefined : prev;
  const deleted = base?.isDeleted === true || pm.isDeleted === true;
  const edited = base?.isEdited === true || pm.isEdited === true;
  const authorship = pm.authorship ?? base?.authorship;
  const editProof = pm.editProof ?? base?.editProof;
  const deleteProof = pm.deleteProof ?? base?.deleteProof;
  return {
    id: at.id,
    conversationId: at.conversationId,
    senderId: pm.senderId.toLowerCase(),
    // Preserve deleted/edited content from DB if the mutation event was already processed in a
    // prior run and is now in seenCipherHashes (`base`), combined with the state the history_bundle
    // carried (`pm`), so fresh installs reflect deletions and edits without replaying the events.
    content: replayedRowBody(base, pm),
    // No lookup: this path builds rows from the bundle, and what we already hold is `base`.
    timestamp: resolveMessageTimestamp(
      pm,
      () => undefined,
      isOwnMessage(pm.senderId, at.userId)
    ).getTime(),
    ...(deleted ? { isDeleted: true } : {}),
    ...(edited ? { isEdited: true } : {}),
    // What we already hold wins - it came from the edit event itself - and the bundle supplies it on
    // a fresh install, which would otherwise show "edited" with no time for ever.
    ...(base?.editedAt || pm.editedAt ? { editedAt: base?.editedAt ?? pm.editedAt } : {}),
    ...((pm.reactions ?? []).length > 0 ? { reactions: pm.reactions } : {}),
    ...(pm.serverTimestamp != null ? { serverTimestamp: pm.serverTimestamp } : {}),
    // The authors' signatures and the mark, at rest with the row, so this device relays the proofs
    // in its own bundles and shows the mark after a reload. A tombstone keeps only its own proof.
    ...(authorship && !deleted ? { authorship } : {}),
    ...(editProof && edited && !deleted ? { editProof } : {}),
    ...(deleteProof && deleted ? { deleteProof } : {}),
    ...(pm.restoredUnverified ? { restoredUnverified: true } : {}),
    // THIS DEVICE's record of a reel's 410 (RC-6): a local fact no bundle carries, so it is read
    // from `prev` - even when `base` drops a marked copy - or a replay would revert the tombstone.
    ...(prev?.mediaPurgedAt ? { mediaPurgedAt: prev.mediaPurgedAt } : {}),
  };
}

/**
 * Memory's rows after a replay page wrote `written`, under the storage rule: a row memory holds
 * MARKED unverified that the page wrote PROVEN - a decrypted original, or a copy a bundle proved - is
 * replaced entirely by the written row, and only a tombstone survives. Memory takes it in the same
 * pass rather than staying marked until a reload. Every other memory row is left as it is: the page
 * merges what it may change on those through its own accumulators.
 *
 * @returns The new message list, or `null` when nothing was replaced.
 */
export function provenRowsIntoMemory(
  messages: ChatMessage[],
  written: StoredMessage[],
  userId: string
): ChatMessage[] | null {
  const proven = new Map<string, StoredMessage>();
  for (const row of written) if (!row.restoredUnverified) proven.set(row.id, row);
  let replaced = 0;
  const next = messages.map((held) => {
    const row = held.restoredUnverified ? proven.get(held.id) : undefined;
    if (!row) return held;
    replaced++;
    const [fresh] = mapStoredMessagesToChatMessages([row], userId);
    if (!held.isDeleted || fresh.isDeleted) return fresh;
    // A tombstone was applied on its author's grounds and survives the proven body.
    const tombstone: ChatMessage = {
      ...fresh,
      isDeleted: true,
      content: chat_system_message_deleted(),
    };
    delete tombstone.isEdited;
    delete tombstone.editedAt;
    return tombstone;
  });
  if (replaced === 0) return null;
  console.debug(
    `[HISTORY_REPLAY] ${replaced} unverified row(s) in memory replaced by a proven copy`
  );
  return next;
}

// Lives with the other message helpers so the outbox can map a stored row without this module;
// re-exported so every existing import keeps one name.
export { mapStoredMessagesToChatMessages };

/**
 * Makes a replay's durable progress markers (Redis stream cursor + retry counters) persistent -
 * the seen-ciphertext marks are written by the checkpoint itself ({@link stagePendingHistoryMarks}). It MUST run only AFTER an encrypted MLS checkpoint that started after the replay
 * has LANDED, so durable progress can never move ahead of the durable ratchet state (otherwise a
 * crash would skip messages whose ratchet advance was lost, forcing a costly re-add). Closing the
 * bulk-ingest window does NOT give that - the persister starts its checkpoint there without
 * awaiting it - so the thunk is handed to {@link withMlsBulkIngest}, which runs it once that
 * checkpoint resolved and never when it failed.
 */
export type MlsReplayCommit = () => void;

/**
 * Replays stored ciphertext messages for a conversation: decrypts them via a paged MLS
 * decrypt session, writes the results to local DB and the reactive conversation state.
 *
 * Decryption advances the MLS ratchet but this function does NOT persist progress markers
 * itself. It returns a {@link MlsReplayCommit} thunk (or `undefined` if there is nothing to
 * commit / on failure); the caller hands the thunk to {@link withMlsBulkIngest}, which runs it
 * once a checkpoint covering the replay has landed.
 */
/**
 * Decides whether a history replay run should flag a group as forked-behind (stale epoch gap).
 * True only when the group is held locally, replay hit an `epoch-gap` (missing commit), and the
 * local epoch did NOT advance during the replay (no catch-up commit resolved it). A transient gap
 * fixed by a commit in the same run must not be flagged, or a healthy group catching up would be
 * needlessly forgotten + re-Welcomed (churn).
 */
export function shouldFlagStaleEpochGap(
  groupWasLocal: boolean,
  sawEpochGap: boolean,
  epochBefore: number,
  epochAfter: number
): boolean {
  return groupWasLocal && sawEpochGap && epochAfter === epochBefore;
}

/**
 * THE REPLAYED SYSTEM EVENTS APPLIED UNDER A PAGE'S ROW MARK (rows before ratchet, reviews of #4505):
 * every event `applyReplaySystemEvent` handles, read 2026-12-06 - none awaits the network or a
 * checkpoint, so its row is in the walk's buffers before any checkpoint may export the frame's
 * advance:
 *
 * - the live handler's list (`SYSTEM_EVENTS_OWING_THEIR_ROW`), and the purely local events - a read
 *   mark or receipt and a pin fold into the walk's buffers, the negotiation events are ignored;
 * - the NOTICES draw their names from what this device holds (`visibleNoticeContentKnown`), a name not
 *   held stays an id that the hex-id pass names once the row is stored (`retroactivelyResolveHexIds`)
 *   and the renderer names from the ids the notice carries;
 * - `nickname` reads the roster from the local tree (`getGroupMemberIdentities`: WASM, or one Rust
 *   call under the manager mutex, which no checkpoint holds while it waits for its rows);
 * - `channel_invitation` builds its card locally;
 * - `history_bundle` is vetted against local keys only (the tree and the pins), and filtered on our
 *   own windows read BEFORE the page's mark ({@link readOwnWithheldWindows}, once per walk).
 *
 * AN ALLOWLIST, KEPT: an event not on it is applied after the mark settled, so an event added to the
 * replay later is safe by default. Adding one here means reading its whole path for a request and a
 * checkpoint first.
 */
export const REPLAY_EVENTS_UNDER_THE_MARK: ReadonlySet<string> = new Set([
  ...SYSTEM_EVENTS_OWING_THEIR_ROW,
  'read_watermark',
  'read_receipt',
  'pin',
  'unpin',
  'history_digest',
  'history_pull',
  'groupRenamed',
  'groupNamed',
  'memberAdded',
  'memberRemoved',
  'memberLeft',
  'groupImageChanged',
  'historyGranted',
  'groupDeleted',
  'nickname',
  'channel_invitation',
  'history_bundle',
]);

/** What the post-save pass folds onto one stored row - compared by reference to tell a change. */
type PostSaveValues = Parameters<typeof replayedMutationsOnto>[1];

/** A replayed system event, applied in the page loop or after the page's row mark settled. */
type DeferredReplayEvent = {
  parsed: NonNullable<ReturnType<typeof decodeAppMessage>>;
  msg: HistoryPage['rows'][number];
  authorship?: NonNullable<ReturnType<typeof recordAuthorship>>;
};

export async function replayConversationHistory(params: {
  mlsService: IMlsService;
  id: string;
  contactName: string;
  userId: string;
  /** The key the store is sealed with NOW, read at each store access: a replay can span a PIN change. */
  deviceKey: () => string;
  /** Write decrypted messages directly to local DB (DB-first architecture). */
  storage: IStorage | null;
  getConversation: (contactName: string) => Conversation | undefined;
  setConversation: (contactName: string, next: Conversation) => void;
  /** Persists the conversation's metadata row - which is where the read watermarks live. */
  saveConversation?: (contactName: string) => Promise<void>;
  messageReactions: ReactionsByConversation;
  log: (msg: string) => void;
  /** First page already fetched (e.g. login batch history) - skipped on the first loop iteration. */
  primedFirstPage?: HistoryPage;
  /**
   * Told how long the walk waited in each place it can wait, so a slow boot replay names its cause
   * (`HistoryReplayMeter`). Visible milliseconds; absent for a replay nobody is measuring.
   */
  onWalkPhase?: (phase: WalkPhase, visibleMs: number) => void;
}): Promise<MlsReplayCommit | undefined> {
  const {
    mlsService,
    id,
    contactName,
    userId,
    deviceKey,
    storage,
    getConversation,
    setConversation,
    saveConversation,
    messageReactions,
    log,
    primedFirstPage,
    onWalkPhase,
  } = params;
  /** Runs `work` and reports its visible duration under `phase`, whatever way it ends. */
  const timedWalk = async <T>(phase: WalkPhase, work: () => Promise<T>): Promise<T> => {
    if (!onWalkPhase) return work();
    const watch = startVisibleStopwatch();
    try {
      return await work();
    } finally {
      onWalkPhase(phase, watch.visibleMs());
    }
  };

  // Stale-behind detection: a group present in local WASM whose replay hits an epoch gap
  // (missing commit) is forked behind the server. We capture the epoch on entry to tell a real
  // gap from a transient one that a catch-up commit resolves during this same replay.
  /**
   * THE HELD SET UNKNOWN IS NOT "NOT HELD" (`IMlsService.heldGroupsKnown`): nothing may be decided
   * from a group's absence while the listing has not filled it. Walking would refuse and consume
   * every frame of a group the device may well hold, so the walk is not run and the line accuses.
   */
  if (!mlsService.heldGroupsKnown()) {
    console.error(
      `[HISTORY] ${id.slice(0, 8)}... archive replay not run (held: unknown - the group listing failed) - nothing fetched, nothing consumed, stream cursor unmoved`
    );
    return undefined;
  }
  const groupWasLocal = holdsGroupState(mlsService, id);
  /**
   * A GROUP THIS DEVICE DOES NOT HOLD IS NOT WALKED: nothing fetched, nothing consumed, the cursor
   * unmoved (2026-12-05).
   *
   * Every frame would be refused (`Group not found`) and the walk's `finally` consumed each refusal:
   * row marked seen, stream cursor past it. For a device ADMITTED whose Welcome has not landed yet,
   * the frames from its Welcome's epoch on become readable the moment it lands - and the replay the
   * landing fires (`onWelcomeProcessed`, forced) started after them, so they existed here only if a
   * peer re-sent them (principle 2, the essential is never lost). The live path already answers the
   * same fact the opposite way (`dispositionOfUnreadableFrame`: no ACK, "the join has not landed").
   * It also cost a decrypt session per walk for nothing - on the web the global MLS mutex and a
   * whole-client snapshot shipped to a worker - and one refusal line per frame.
   *
   * WHY it is not held, this line cannot know (a join in flight, a state dropped on a removal, a
   * group never joined), so it states the fact and nothing else.
   */
  if (!groupWasLocal) {
    log(
      `[HISTORY] ${id.slice(0, 8)}... archive replay not run (held: false) - nothing fetched, nothing consumed, stream cursor unmoved`
    );
    return undefined;
  }
  const epochBefore = mlsService.getEpoch(id);
  let sawEpochGap = false;
  /**
   * A frame in this replay will never be readable here, so a peer has to re-encrypt it. Carried to
   * the end of the replay rather than acted on where it is discovered: a page can hold forty such
   * frames and they are all one difference.
   */
  let sawUnreadableFrame = false;

  /**
   * HOW MANY THEY WERE, AND A FEW BY NAME - the reasoning directly above, applied to the LOG.
   *
   * The reconciliation was already carried to the end of the replay because "a page can hold forty
   * such frames and they are all one difference"; the LINE was still printed per frame, which is the
   * same claim made forty times. Measured on 2026-08-28 during HEAL-NEW-3: 8259 of these out of 8976
   * console lines on a device enrolling into eleven groups with history - 92% of the console, all of
   * it one sentence - with a `GET /api/users/me/blocks -> 500` sitting three lines inside it that no
   * reader would have found. A device cannot read anything sent before it joined; that is the ratchet
   * working, not an incident, so the bulk is expected by construction and only its SIZE informs.
   *
   * COUNTED, NEVER SILENCED, and the fingerprints kept as a bounded sample rather than dropped: the
   * frame key is what lets a loss here be lined up with the live path's `LOST frame` line, which is
   * why it was printed at all, and a handful compares exactly as well as all of them.
   */
  let unreadableFrames = 0;
  const unreadableSample: string[] = [];
  const UNREADABLE_SAMPLE_MAX = 5;

  let session: MlsDecryptSession | null = null;
  /** The walk's marks, published only once its rows are written and its advance installed. */
  const walkMarks = new Set<string>();
  /** Set once every row the walk decrypted has been handed to the store. */
  let walkRowsWritten = false;
  /**
   * The cursor commit, built at the end of the walk and returned only once the session's advance is
   * known to be installed (review of #4382): committed over a refused install, the stream cursor
   * skipped the frames whose advance was discarded, and the walk the drop line promises never ran.
   */
  let cursorCommit: MlsReplayCommit | undefined;
  /** The session's install verdict, read in the `finally` (`MlsDecryptSession.finish`). */
  let walkInstalled: boolean;
  /**
   * The walk's buffered rows, registered with every checkpoint while its session decrypts IN PLACE
   * (`IMlsService.addRowBuffer`) - `null` before such a session opened and once its rows are written.
   */
  let unregisterRows: (() => void) | null = null;
  /** Set in the `finally`: a buffer still registered then unregisters itself at its next stored write. */
  let walkEnded = false;
  /**
   * Writes what the walk holds in memory and has not written yet (`writeWalkRowsOnce`), one write at
   * a time: the walk's end and a checkpoint asking mid-walk may both call it. Assigned once the
   * walk's buffers exist; a checkpoint reaches it only through a session opened later still.
   */
  let writeWalkRows: () => Promise<void> = async () => {};
  /**
   * The row mark of the page being decrypted IN PLACE (`IMlsService.oweRow`), settled once its local
   * effects are in the walk's buffers - and by the `catch` and the `finally` on every other way out.
   */
  let settlePage: RowOwed = () => {};
  /** Unregisters the walk's row buffer, once its rows are written. */
  /**
   * The walk's registration with a deletion of its conversation (`registerConversationWriter`): held
   * while the walk may still write, ended once it ended and holds nothing more.
   */
  let unregisterWriter: (() => void) | null = null;
  /**
   * The ids a deletion of this conversation may name: the store deletes by the conversation's map KEY
   * (`useConversations`, `sessionAuth`, `sessionConnection`), the walk writes under its group id, and
   * the two may differ - so the walk registers, and checks the mark and the record, under both.
   */
  const walkKeys = [...new Set([id, contactName])];
  const endWriterIfDone = (): void => {
    if (!walkEnded || unregisterRows !== null) return;
    unregisterWriter?.();
    unregisterWriter = null;
  };
  const releaseRowBuffer = (): void => {
    unregisterRows?.();
    unregisterRows = null;
    endWriterIfDone();
  };
  /** Whether the walk's write is failing now: said once per episode, and its end once. */
  let walkWriteFailing = false;
  /**
   * {@link writeWalkRows}, with its failure said ONCE PER EPISODE (review of #4505): every checkpoint
   * retries a failed write, and a line per refusal repeated the cause at the rate checkpoints are
   * asked. The first failure is said at ERROR with its cause, the write that lands ends the episode
   * in one line, and every refusal in between is a {@link RowHoldRefusedError} the checkpoint names
   * at debug only.
   */
  const writeWalkRowsSaid = async (): Promise<void> => {
    try {
      await writeWalkRows();
    } catch (e) {
      if (e instanceof ConversationBeingDeletedError) {
        // An ordinary deletion, not a store failure: said at INFO, outside the failure episode.
        console.info(
          `[HISTORY] ${id.slice(0, 8)}... the walk's write waits for the deletion of its conversation - retried once it committed, which drops the rows`
        );
        throw new RowHoldRefusedError(
          `the archive walk of ${id.slice(0, 8)}... waits for its conversation's deletion`,
          e
        );
      }
      if (!walkWriteFailing) {
        walkWriteFailing = true;
        console.error(
          `[HISTORY] ${id.slice(0, 8)}... the walk's rows or mutations could not be written (a transient failure) - every checkpoint stores them first and is refused until they land (a commit, a join, a send):`,
          e
        );
      }
      throw new RowHoldRefusedError(
        `the archive walk of ${id.slice(0, 8)}... has rows not stored yet`,
        e
      );
    }
    if (walkWriteFailing) {
      walkWriteFailing = false;
      console.info(`[HISTORY] ${id.slice(0, 8)}... the walk's rows landed - checkpoints resume`);
    }
  };
  /**
   * Registers the walk's buffers with every checkpoint (`IMlsService.addRowBuffer`), once: each
   * checkpoint stores them before it exports, and the first that stores them after the walk ended
   * unregisters them.
   */
  const registerRowBuffer = (): void => {
    if (unregisterRows) return;
    // A checkpoint iterates a SNAPSHOT of the buffers, so it may call this one after its release:
    // released, it returns at once.
    let released = false;
    const unregister = mlsService.addRowBuffer(async () => {
      if (released) return;
      await writeWalkRowsSaid();
      if (walkEnded) releaseRowBuffer();
    });
    unregisterRows = () => {
      released = true;
      unregister();
    };
  };
  try {
    // Incremental fetch: only retrieve messages after the last processed stream ID.
    // This avoids re-delivering messages whose ratchet keys have already been consumed
    // (which would produce TooDistantInThePast / CiphertextGenerationOutOfBounds errors).
    // Fix #7: If DB was cleared (e.g. browser storage wipe) without clearing localStorage,
    // the cursor points past messages that no longer exist locally. Reset it so the full
    // history is re-fetched.
    let afterStreamId = loadLastStreamId(userId, id);
    const cursorBeforeDbCheck = afterStreamId;
    if (afterStreamId && storage) {
      try {
        // A COUNT, NEVER A READ: this runs for every conversation on every cold start, and
        // `getMessages` decrypted the whole conversation to answer it (see `countMessages`).
        if ((await storage.countMessages(id)) === 0) {
          try {
            localStorage.removeItem(lastStreamIdKey(userId, id));
          } catch (err) {
            console.warn(
              `[HISTORY] The stale cursor for ${id.slice(0, 8)} could not be cleared - this run ` +
                `refetches from the start anyway, the next one will not: ${String(err)}`
            );
          }
          afterStreamId = undefined;
        }
      } catch (err) {
        console.warn(
          `[HISTORY] Could not read the store for ${id.slice(0, 8)} to check the cursor against - ` +
            `proceeding with ${cursorBeforeDbCheck}, which points past a wiped store if it is one: ${String(err)}`
        );
      }
    }
    let fetchCursor = afterStreamId;
    let fetchedAnyPage = false;

    // Track the highest stream ID we process so the next sync starts from there.
    let latestStreamId: string | undefined;

    /**
     * Move this device's position past a row the replay does not need to decrypt.
     *
     * Monotonic and row-by-row on purpose: the cursor only ever advances over entries actually
     * walked, in stream order, so it can never JUMP over a frame that is genuinely missing. That is
     * why "consuming a frame live advances the archive position" is implemented as a mark plus this
     * walk rather than as a direct write of the cursor - a frame delivered live while an earlier one
     * had already fallen out of the server queue would otherwise carry the cursor past a real hole,
     * and turn a repairable gap into a permanent one.
     */
    const advancePast = (rowId?: string): void => {
      if (rowId && (!latestStreamId || rowId > latestStreamId)) latestStreamId = rowId;
    };

    const seenCipherHashes = loadSeenCipherHashes(userId, id);
    /**
     * Records one of the walk's marks - IN THE WALK'S OWN SET, never the shared one (2026-12-02).
     *
     * A mark staged before the rows of the frames it covers are stored, or before the advance it
     * describes is the live client's, is a mark AHEAD of what a checkpoint holds: a checkpoint taken
     * mid-walk sealed it, a kill then a reload restored it, and the next replay SKIPPED frames whose
     * rows were never written - or whose advance a refused install discarded. So the walk's marks
     * join the shared set only once its rows are written and its session's advance is installed
     * ({@link publishWalkMarks}, in the `finally`), and are dropped otherwise: the next replay walks
     * those rows again. ONE gesture at every site, for the reason the old one was.
     */
    const markSeen = (key: string): void => {
      walkMarks.add(key);
    };
    /**
     * Whether a key is read already - in the shared set OR in this walk's own (review of #4382): a
     * row this walk recorded on an earlier page is not in the shared set until the walk ends, and
     * asking only that set would decrypt it a second time.
     */
    const alreadySeen = (key: string): boolean => seenCipherHashes.has(key) || walkMarks.has(key);

    // Per-ciphertext retry ledger: how many prior replay runs left this frame un-seen because it
    // failed with a recoverable epoch-gap / wrong-epoch. Bounds the refetch storm from frames no
    // catch-up can ever resolve (external joiner's pre-join / forked-epoch ciphertexts). [[M2]]
    const retryCounts = loadRetryCipherCounts(userId, id);
    let retryUpdated = false;

    let addedMsg = 0;
    let mlsUpdated = false;

    /**
     * This device's own rows in the shared archive, skipped rather than offered to MLS.
     *
     * Counted rather than logged per row: it is the expected, structural case - the archive is one
     * stream per group and has to hold what we sent - so a line each would be exactly the noise
     * this change removes. Reported once, and only alongside a replay that did something.
     */
    let ownFramesSkipped = 0;
    /**
     * Frames belonging to a group this device has been REMOVED from.
     *
     * Counted rather than logged per frame for the same reason as `ownFramesSkipped`: an evicted
     * group's entire retained backlog arrives here, one frame at a time, and a line each would bury
     * whatever else the replay found. Counted rather than ignored because zero and "all of them"
     * are the two readings a reader needs, and only a number tells them apart.
     */
    let evictedFramesSkipped = 0;
    /**
     * Frames the server queued inside the device's own withheld windows, unreadable by construction
     * (`past-epoch-application`): not a loss, so they raise no reconciliation.
     * Counted for the same reason as the two above.
     */
    let preEntitlementFramesSkipped = 0;
    const myDeviceId = mlsService.getDeviceId();
    // The store of mutations that came before their message, reached through this replay's own
    // accessors: the conversation is filed under `contactName` in memory and under `id` at rest.
    const pendingDeps: PendingMutationDeps = {
      storage,
      deviceKey,
      conversations: {
        get: () => getConversation(contactName),
        set: (_key, next) => setConversation(contactName, next),
      },
      messageReactions,
      log,
    };
    // The mutations of a target this walk does not show - stored, buffered in this walk, or not here
    // yet. Held IN MEMORY until the walk's bodies are written (unbounded, like the walk's own
    // buffers), then settled in one batch: only a target the store still lacks reaches the BOUNDED
    // pending store, so a fresh sign-in's thousands of reactions never evict each other there.
    const walked: DeferredMutation[] = [];

    // Collect reaction mutations so we can persist them to DB in one pass after
    // the main message batch write (reactions reference messages from previous
    // sessions that are already in DB).
    const reactionUpdates = new Map<string, MessageReaction[]>(); // msgId → final state
    // What a replayed history_bundle changed on a held row (an upgrade, a vetted tombstone or
    // edit), merged onto the stored row in the same post-save pass.
    const rowPatches = new Map<string, StoredMessagePatch>();
    // delete_message / edit_message events from history: collected here and persisted
    // to DB after the main batch save so the DB reload in loadExistingConversations
    // reflects the correct state without a second network round-trip.
    // Each carries WHO claims the mutation: the author check needs the stored row, which is only
    // read after the batch save.
    const deletedMessages = new Map<string, { by: string; proof?: RecordedAuthorship }>();
    const editedMessages = new Map<
      string,
      { content: string; editedAt: Date; by: string; proof?: RecordedAuthorship }
    >();
    // Read state accumulated over the whole page: one instant per participant, merged as `max`,
    // applied to the conversation once at the end. It is conversation-level state, so it is not
    // affected by the batch save below at all - which is exactly what made the per-message version
    // fragile enough to need a repair pass of its own.
    const readWatermarkUpdates: ReadWatermarks = {};
    const serverReadWatermarkUpdates: ReadWatermarks = {};
    // The shared history floor the page carried, merged the same way and applied in the same write.
    // A box rather than a number, because the handler that fills it cannot reassign a local.
    const historyFloorUpdate = { at: 0 };

    // Batch-collect decoded messages to flush in one UI update at the end.
    // The reactions/isDeleted/isEdited fields are optional and come only from the
    // history_bundle path (migration) - AddMessageToChatOptions does not include them
    // because addMessageToChat does not need them (the mutations arrive via separate MLS
    // events during a normal session).
    const pendingMessages: PendingHistoryMessage[] = [];
    // The same queued objects, by message id: a replayed bundle naming one updates it in place
    // (`applyReplaySystemEvent`) instead of queueing a second row the batch write would store last.
    const pendingById = new Map<string, PendingHistoryMessage>();
    const queuePending = (pm: PendingHistoryMessage): void => {
      pendingMessages.push(pm);
      const id = normalizeMessageId(pm.messageId);
      if (id) pendingById.set(id, pm);
    };
    let historyIngestSeq = 0;
    /** Queues a decoded message into the page batch (assigns ingest order, bumps the count). */
    const pushPendingMessage = (entry: Omit<PendingHistoryMessage, 'ingestSequence'>): void => {
      queuePending({
        ...entry,
        // DERIVED HERE, ONCE, FOR EVERY WRITER THAT REACHES THIS SEAM. Two of them do: the system
        // events this replay renders itself, which pass the flag, and the history_bundle loop, which
        // copies a peer's rows verbatim and never did. The second produced a duplicated group notice
        // rendered as an ordinary bubble from "Utilisateur" - the same event the stream had already
        // replayed as a centred pill, under a different id. The flag is not the bundle's to carry:
        // the sender id already says it, and saying it twice is how the two answers came apart.
        isSystem: entry.isSystem === true || isSystemSender(entry.senderId),
        ingestSequence: historyIngestSeq++,
      });
      addedMsg++;
    };

    /**
     * How far each buffer has been written: the queued rows and the deferred mutations by index, the
     * post-save pass by the values it last stored (a row is merged again only when one changed). A
     * replayed `history_bundle` may rewrite a queued row IN PLACE (`applyReplaySystemEvent` upgrades
     * `pendingById` entries): the rows it changed are written again ({@link rowsToRewrite}), never
     * every queued row.
     */
    let rowsWrittenUpTo = 0;
    let walkedSettledUpTo = 0;
    const rowsToRewrite = new Set<PendingHistoryMessage>();
    const postSaveStored = new Map<string, PostSaveValues>();
    /** The conversation-level state merged into memory and not saved yet. */
    let conversationUnsaved = false;
    /** Set once this device recorded the conversation's deletion: nothing more of this walk is written. */
    let walkDropped = false;
    /** The move is said once per walk, not at every checkpoint's write. */
    let moveSaid = false;
    /**
     * WHETHER THE WALK'S UNWRITTEN ROWS ARE DROPPED - only on a POSITIVE fact that the conversation
     * was removed here (second review of #4505): an allowlist, never "absent from memory". Absent is
     * also a thread MOVED under another key (a duplicate DM folded onto the group a Welcome joined,
     * or the boot merge - {@link movedKeyOf}), whose rows are ROUTED, never dropped: they are written
     * under their own group id, where the move's re-key and the next boot's merge fold them in. And
     * absent is a conversation not in memory at all, whose rows are owed all the same - their
     * ratchet advance is spent. What removes one is the store's "deleted here" record
     * (`IStorage.wasConversationDeleted`, written by every deletion and purge); a write after it
     * would resurrect what the reader removed.
     */
    const conversationRemoved = async (): Promise<boolean> => {
      // A deletion in progress owns this conversation's writers (`conversationDeletion.ts`): a
      // write that starts now refuses itself, transient, and finds the record once it committed.
      for (const key of walkKeys) {
        if (isConversationBeingDeleted(key)) throw new ConversationBeingDeletedError(key);
      }
      if (getConversation(contactName) === undefined) {
        const moved = movedKeyOf(contactName);
        if (moved !== null) {
          if (!moveSaid) {
            moveSaid = true;
            log(
              `[HISTORY] ${id.slice(0, 8)}... moved to "${moved}" during its archive walk - its rows are written under their group id, the re-key and the next boot's merge fold them in`
            );
          }
          return false;
        }
      }
      // Read whether or not memory still shows it: a purge may delete the row before the map entry.
      for (const key of walkKeys) {
        if ((await storage?.wasConversationDeleted?.(key)) === true) return true;
      }
      return false;
    };
    /**
     * ONE WRITE OF WHAT THE WALK HOLDS AND HAS NOT WRITTEN: the queued rows, the conversation-level
     * state, the post-save mutation pass, then the deferred mutations. Idempotent - a row written
     * twice is merged onto itself (`mergeMessages`), a watermark or a floor merged twice changes
     * nothing - because a walk decrypting IN PLACE runs it at every checkpoint (rows before ratchet,
     * `IMlsService.addRowBuffer`) as well as at its end. It awaits the store only: never a
     * checkpoint, never the network.
     *
     * CLASSIFIED AT THE THROW (review of #4505): a row the store refuses for what it is is dropped at
     * ERROR (`saveMessagesIfAbsentIsolated`, `mergeMessagesIsolated`), and so is a conversation row
     * ({@link ConversationRefusedError}) - kept, either would refuse every checkpoint for good, and a
     * reload would build it again. Only a failure a retry can pass is thrown, and kept.
     */
    const writeWalkRowsOnce = async (): Promise<void> => {
      if (walkDropped) return;
      if (await conversationRemoved()) {
        walkDropped = true;
        const unwritten = new Set([...rowsToRewrite, ...pendingMessages.slice(rowsWrittenUpTo)]);
        console.error(
          `[HISTORY] ${id.slice(0, 8)}... was deleted here during its archive walk - ${unwritten.size} unwritten row(s) and ${walked.length - walkedSettledUpTo} deferred mutation(s) dropped, never written back`
        );
        return;
      }
      const from = rowsWrittenUpTo;
      const to = pendingMessages.length;
      const rewriting = [...rowsToRewrite];
      const batch = [...new Set([...rewriting, ...pendingMessages.slice(from, to)])];
      // The decoded messages not written yet, in a single batch DB write.
      if (batch.length > 0 && storage) {
        // What the store holds under the batch's ids - scoped to this conversation, by primary key,
        // its cost the batch's - decides which rows are NEW (written only where none stands) and
        // which are KNOWN. A known row is never written from this read: it is rewritten by a
        // compare-and-set (`mergeMessages`) from the row as it stands AT THE WRITE, so a deletion,
        // an edit or a reaction the live drain stored meanwhile is what the merge starts from.
        const ids = batch.map((pm) => normalizeMessageId(pm.messageId) ?? crypto.randomUUID());
        const at = (msgId: string) => ({ id: msgId, conversationId: id, userId });
        let stored: Map<string, StoredMessage> = new Map();
        try {
          stored = (await storage.getMessagesByIds(id, ids, deviceKey())).rows;
        } catch (err) {
          console.warn(
            `[HISTORY] Could not read the stored rows for ${id.slice(0, 8)} before the batch write - ` +
              `every replayed row is written only where none stands: ${String(err)}`
          );
        }
        const replayedById = new Map(batch.map((pm, i) => [ids[i], pm]));
        const toStore: StoredMessage[] = [...replayedById].map(([msgId, pm]) =>
          replayedStoredRow(pm, stored.get(msgId), at(msgId))
        );
        const known = toStore.filter((row) => stored.has(row.id)).map((row) => row.id);
        if (known.length > 0) {
          // A poison row costs itself, never the batch (`mergeMessagesIsolated`).
          await mergeMessagesIsolated(
            storage,
            id,
            known,
            (current) => {
              const pm = replayedById.get(current.id);
              return pm ? replayedStoredRow(pm, current, at(current.id)) : null;
            },
            deviceKey(),
            'the archive replay'
          );
        }
        // A poison row costs itself, never the page (`saveMessagesIfAbsentIsolated`).
        await saveMessagesIfAbsentIsolated(
          storage,
          toStore.filter((row) => !stored.has(row.id)),
          deviceKey(),
          'the archive replay'
        );
        // What reached this device before these messages lands with them now.
        await settlePendingFor(
          pendingDeps,
          id,
          toStore.map((row) => row.id)
        );
        // Memory takes what storage now holds for a row it shows unverified, in the same pass.
        const convoForProven = getConversation(contactName);
        const provenMessages =
          convoForProven && provenRowsIntoMemory(convoForProven.messages, toStore, userId);
        if (convoForProven && provenMessages) {
          setConversation(contactName, { ...convoForProven, messages: provenMessages });
        }
      }
      rowsWrittenUpTo = Math.max(rowsWrittenUpTo, to);
      for (const pm of rewriting) rowsToRewrite.delete(pm);

      // The conversation-level state the page carried - read watermarks and the shared floor - applied
      // in one step. Neither is part of the message pass below and neither ever was a per-message
      // concern: what they cost is one entry per participant, whether the page held ten messages or
      // ten thousand.
      const convoForRead = getConversation(contactName);
      if (convoForRead) {
        const mergedWatermarks = mergeReadWatermarks(
          convoForRead.readWatermarks,
          readWatermarkUpdates
        );
        const mergedServerWatermarks = mergeReadWatermarks(
          convoForRead.serverReadWatermarks,
          serverReadWatermarkUpdates
        );
        const mergedFloor = mergeHistoryFloor(convoForRead.historyFloor, historyFloorUpdate.at);
        if (mergedWatermarks || mergedServerWatermarks || mergedFloor !== null) {
          setConversation(contactName, {
            ...convoForRead,
            ...(mergedWatermarks ? { readWatermarks: mergedWatermarks } : {}),
            ...(mergedServerWatermarks ? { serverReadWatermarks: mergedServerWatermarks } : {}),
            ...(mergedFloor !== null ? { historyFloor: mergedFloor } : {}),
          });
          // Owed only where there is a writer to owe it to.
          if (saveConversation) conversationUnsaved = true;
        }
      }
      // SAVED UNTIL IT LANDS: memory already holds the merge, so a retry finds nothing to merge and
      // must still write it. A transient failure is thrown, so kept; a row the store refuses for what
      // it is is dropped at ERROR - it would refuse every checkpoint for good.
      if (conversationUnsaved && saveConversation) {
        try {
          await saveConversation(contactName);
        } catch (err) {
          if (!(err instanceof ConversationRefusedError)) throw err;
          reportRowHealth({
            kind: 'poison-row',
            count: 1,
            errorName: `conversation:${err.refusal}`,
          });
          console.error(
            `[HISTORY] ${id.slice(0, 8)}... the conversation row was refused for what it is (${err.refusal}) - the replayed read state and floor are shown and NOT stored; dropped so they stop refusing checkpoints:`,
            err
          );
        }
        conversationUnsaved = false;
      }

      // One post-save pass: what a replayed bundle may change, then reactions, deletions and edits,
      // folded onto each row AS IT STANDS AT THE WRITE (`mergeMessages`, a compare-and-set) - never
      // a read of the conversation, an await, and whole rows written back from that read, which put a
      // body back over a tombstone the live drain stored in between. Only a row whose values changed
      // since the pass last stored it is merged again.
      if (storage) {
        const valuesOf = (rowId: string): PostSaveValues => ({
          patch: rowPatches.get(rowId),
          reactions: reactionUpdates.get(rowId),
          deletion: deletedMessages.get(rowId),
          edit: editedMessages.get(rowId),
        });
        const changed = [
          ...new Set([
            ...rowPatches.keys(),
            ...reactionUpdates.keys(),
            ...deletedMessages.keys(),
            ...editedMessages.keys(),
          ]),
        ].filter((rowId) => {
          const last = postSaveStored.get(rowId);
          const now = valuesOf(rowId);
          return (
            !last ||
            last.patch !== now.patch ||
            last.reactions !== now.reactions ||
            last.deletion !== now.deletion ||
            last.edit !== now.edit
          );
        });
        if (changed.length > 0) {
          const taken = new Map(changed.map((rowId) => [rowId, valuesOf(rowId)]));
          // THROWN, NOT SWALLOWED: these mutations are the effect of frames whose advance the state
          // holds - a transient failure is kept for every checkpoint; a poison row is dropped.
          const { merged, dropped } = await mergeMessagesIsolated(
            storage,
            id,
            changed,
            (current) => {
              const values = taken.get(current.id);
              return values ? replayedMutationsOnto(current, values) : null;
            },
            deviceKey(),
            'the archive replay (mutations)'
          );
          // Done only for a row the merge read: merged, or dropped as poison. A target with no row
          // yet (a later page's) is merged again at the next write, once its row stands.
          for (const [rowId, values] of taken) {
            if (merged.has(rowId) || dropped.has(rowId)) postSaveStored.set(rowId, values);
          }
        }
      }

      // After the bodies and the post-save pass: each deferred mutation onto the row the store now
      // holds (one batched read), and only those whose target is still absent are parked.
      const walkedTo = walked.length;
      await settleWalkedMutations(pendingDeps, id, walked.slice(walkedSettledUpTo, walkedTo));
      walkedSettledUpTo = walkedTo;
    };
    // Serialised: the walk's end and a checkpoint's hold never write the same rows at once.
    let writing: Promise<void> = Promise.resolve();
    const unregisterEach = walkKeys.map((key) => registerConversationWriter(key, () => writing));
    unregisterWriter = () => {
      for (const unregister of unregisterEach) unregister();
    };
    writeWalkRows = () => {
      const next = writing.then(writeWalkRowsOnce);
      writing = next.catch(() => undefined);
      return next;
    };

    /**
     * Opens the walk's session and, when it decrypts IN PLACE, registers the walk's buffers with
     * every checkpoint (`IMlsService.addRowBuffer`): the live state holds the advance of every page
     * it decrypts, so no export may claim it before those pages' rows are stored. A walk that ended
     * with its rows unwritten leaves the buffer registered, and the first checkpoint that writes them
     * unregisters it.
     */
    const openSession = async (): Promise<MlsDecryptSession> => {
      const opened = await timedWalk('session', () => mlsService.createDecryptSession(id));
      if (opened.advancesLiveState) registerRowBuffer();
      return opened;
    };

    /**
     * OUR OWN WITHHELD WINDOWS, read ONCE per walk decrypting in place, BEFORE its first page's mark
     * (rows before ratchet, review of #4505): a replayed bundle is filtered on them under the mark,
     * which never spans a request. `undefined` until read; a walk whose session decrypts in a worker
     * (no mark) reads them where a bundle needs them, as the live handler does. `null` inside = they
     * could not be read, and a bundle keeps none of its messages (said by the read).
     */
    let ownWindows: { windows: readonly ExclusionWindow[] | null } | undefined;
    const readOwnWindows = async (): Promise<readonly ExclusionWindow[] | null> => {
      ownWindows ??= {
        windows: await readOwnWithheldWindows(
          id,
          userId,
          { mlsService, log },
          undefined,
          'a replayed history bundle of this walk, if one shows up, keeps none of its messages'
        ),
      };
      return ownWindows.windows;
    };

    /**
     * Applies one replayed system event to the walk's buffers (`applyReplaySystemEvent`). A bundle
     * may rewrite queued rows IN PLACE, a row a checkpoint already wrote included: the ones it
     * changed are written again ({@link rowsToRewrite}).
     */
    const replaySystemEvent = async (event: DeferredReplayEvent): Promise<void> => {
      const before =
        event.parsed.system?.event === 'history_bundle'
          ? pendingMessages.map((pm) => [pm, { ...pm }] as const)
          : [];
      try {
        await applySystemEvent(event);
      } finally {
        // In a `finally`: a rewrite made before a throw is still owed to the store.
        for (const [pm, was] of before) {
          const keys = new Set([...Object.keys(pm), ...Object.keys(was)]) as Set<
            keyof PendingHistoryMessage
          >;
          const changed = [...keys].some((key) => pm[key] !== was[key]);
          if (changed) rowsToRewrite.add(pm);
        }
      }
    };
    const applySystemEvent = (event: DeferredReplayEvent): Promise<void> =>
      applyReplaySystemEvent({
        parsed: event.parsed,
        msg: event.msg,
        contactName,
        userId,
        conversationId: id,
        ...(event.authorship ? { authorship: event.authorship } : {}),
        getConversation,
        setConversation,
        messageReactions,
        reactionUpdates,
        authorKeys: mlsService,
        nicknameRoster: mlsService,
        rowPatches,
        pendingById,
        deletedMessages,
        editedMessages,
        readWatermarkUpdates,
        serverReadWatermarkUpdates,
        historyFloorUpdate,
        pushPendingMessage,
        keepPending: (entry) =>
          walked.push({ entry, frameAt: parseServerTimestampMs(event.msg.timestamp) }),
        dropOwnExcluded: async (messages) => {
          if (messages.length === 0) return [];
          const windows = await readOwnWindows();
          return windows === null ? null : keepOutsideOwnWindows(id, messages, windows, log);
        },
      });

    // Batch login may have prefetched with a cursor we just invalidated (DB wipe).
    let pendingPrimedPage: HistoryPage | undefined =
      cursorBeforeDbCheck && !afterStreamId ? undefined : primedFirstPage;
    let prefetchedNextPage: Promise<HistoryPage> | null = null;

    /**
     * THE UPPER BOUND OF THIS WALK, PINNED AT ITS FIRST PAGE - so the archive and the delivery queue
     * can never hand MLS the same frame.
     *
     * The mailbox barrier below orders the two paths at the START: nothing this device's queue held
     * is still undelivered when the walk begins. It says nothing about what arrives DURING the walk,
     * and the archive holds every frame including the queued ones - so a walk whose upper bound is
     * "the tail whenever I reach it" necessarily covers rows written while it was running, which are
     * precisely the ones live delivery is about to hand over. On a large conversation that window is
     * the whole duration of the walk.
     *
     * Bounded here, the two sets are disjoint by construction: at or below the head is the replay's,
     * above it is the queue's. The rows are not fetched, so they cost no bytes, no decrypt and no
     * ledger entry - the shared-fingerprint ledger stops being the mechanism that makes ordinary
     * traffic work and goes back to being what it was written for, the irreducible seam.
     *
     * Stopping early is always safe for this cursor: it only ever advances over rows actually
     * walked, so the next replay resumes at the head and reads what was appended since.
     */
    let walkHead: string | undefined;

    /**
     * PIN THE HEAD, EMPTY THE MAILBOX, OPEN THE SESSION - in that order, and the first two with the
     * MLS MUTEX STILL FREE.
     *
     * Two facts have to hold for the archive walk and the delivery queue never to hand MLS the same
     * ciphertext, and each closes the window the other leaves:
     *
     *  - Nothing ABOVE the head is walked. A frame sent after the pin has its row out of range, so
     *    the queue owns it alone. That half is `walkHead`, passed to every fetch.
     *  - Nothing BELOW the head is still in the mailbox when a row is processed. A frame sent before
     *    the pin has a row in range AND a queued copy, so the mailbox is emptied after the pin: live
     *    delivery marks the frame, and the fingerprint check below skips the row.
     *
     * The barrier used to run before the first FETCH, which left exactly the frames sent between
     * "mailbox empty" and "head pinned" in both sets - one HTTP round trip wide, and the window every
     * `Duplicate delivery ... already read by the archive replay` line came through.
     *
     * BUT IT MAY NOT MOVE PAST `createDecryptSession`, AND THAT IS A DEADLOCK RATHER THAN A
     * PREFERENCE. Opening the session acquires the global MLS mutex, a catch-up holds it for its
     * whole life, and the drain needs that same non-reentrant mutex for every message - so a barrier
     * awaited from inside the session waits for a drain that cannot start. Measured 2026-08-15 on
     * W2: bulk ingest opened at 14:58:44.612, the frame arrived at 14:58:45.001, its drain nested to
     * depth 2, and neither ever finished. The client stayed wedged until it was reloaded, and the
     * server saw the same event from the other side - two frames unACKed, `PUSH_DEFERRED -> FCM
     * fallback`, on a browser that has no push token.
     *
     * Both facts are therefore established here, before the session exists: pinning the head is one
     * HTTP read that touches no MLS state at all, and emptying the mailbox is precisely letting the
     * drain have the mutex.
     *
     * AND `null` IS THEREFORE THE HONEST SECOND ARGUMENT, not `id`. That parameter answers "which
     * group's catch-up session am I INSIDE", and the whole point of the three paragraphs above is
     * that this line runs while there is none - the session is opened on the NEXT statement. Naming
     * `id` here claimed a nesting that cannot exist and refused the barrier whenever a SECOND replay
     * of the same group happened to be open, which is not a deadlock: that stack releases the mutex
     * on its own, so waiting is exactly what was asked for. And the skip costs precisely the
     * guarantee this call is here to buy - the mailbox is then NOT empty when the session opens, so
     * the archive walk and the delivery queue hand MLS the same ciphertext, which is the
     * `Duplicate delivery ... already read by the archive replay` line the paragraph above is about.
     */
    pendingPrimedPage ??= await timedWalk('fetch', () =>
      mlsService.fetchHistory(id, fetchCursor, undefined, undefined)
    );
    walkHead = pendingPrimedPage.head;
    /**
     * THE BARRIER IS OWED ONLY TO A WALK THAT HAS A ROW TO PROCESS (2026-12-17).
     *
     * It orders the archive against the delivery queue for the rows the walk reads. A first page that
     * is EMPTY has none, so the walk ends without touching MLS and nothing overlaps: waiting for the
     * WHOLE mailbox first made every one of 189 conversations pay it (and, at boot, the drain of every
     * other conversation's frames) to learn there was nothing new. Taken lazily, on the first page
     * that carries a row, still BEFORE the session opens and after the head is pinned.
     */
    let queueBarrierTaken = false;
    const takeQueueBarrier = async (): Promise<void> => {
      if (queueBarrierTaken) return;
      queueBarrierTaken = true;
      await timedWalk('queue', () =>
        mlsService
          .waitForMessageQueueIdle('archive replay', null)
          .catch(swallowed('HISTORY', 'waiting for the delivery queue before the archive replay'))
      );
    };

    while (true) {
      let page: HistoryPage;
      if (pendingPrimedPage !== undefined) {
        page = pendingPrimedPage;
        pendingPrimedPage = undefined;
      } else if (prefetchedNextPage) {
        const awaited = prefetchedNextPage;
        page = await timedWalk('fetch', () => awaited);
        prefetchedNextPage = null;
      } else {
        page = await timedWalk('fetch', () =>
          mlsService.fetchHistory(id, fetchCursor, undefined, walkHead)
        );
      }
      // First page only: every later fetch already carried it, and the server echoes it back.
      walkHead ??= page.head;
      const history = page.rows;
      if (history.length === 0) {
        break;
      }
      await takeQueueBarrier();
      fetchedAnyPage = true;
      noteServerTime(userId, newestServerRowTime(history));

      const pageLastId = history[history.length - 1]?.id;
      // Reaching the head IS the end of the walk - no request is spent discovering an empty page.
      const hasMore = Boolean(pageLastId && pageLastId !== fetchCursor && pageLastId !== walkHead);
      if (hasMore && pageLastId) {
        prefetchedNextPage = mlsService.fetchHistory(id, pageLastId, undefined, walkHead);
      }

      const pageDecryptWork: Array<{
        msg: (typeof history)[number];
        rowKey: string;
        bytes: Uint8Array;
      }> = [];

      for (const msg of history) {
        const rowKey = msg.id || `${msg.timestamp}:${msg.content.slice(0, 64)}`;
        if (alreadySeen(rowKey)) {
          advancePast(msg.id);
          continue;
        }
        /**
         * OUR OWN FRAME, RECOGNISED BEFORE IT IS OFFERED TO MLS.
         *
         * The shared archive must hold this device's frames - every other member reads that same
         * stream - so a replay walks them by construction, and MLS refuses every one
         * (`CannotDecryptOwnMessage`). That was the design ASKING to be told, once per frame for
         * ever, what the server already knew when it wrote the row. Measured before the fix: 5
         * certain-to-fail decrypts per MSG capture, in every capture, and thousands per full
         * replay of a 4 282-message DM.
         *
         * The USER is not the discriminator and never could be: this account's other device wrote
         * frames that are both decryptable and wanted. The device is, and the server now carries
         * it (`sender_device_id`). The user is checked too, but only so that a device id another
         * account happens to carry is never taken for ours (`isFrameFromThisDevice`).
         *
         * The row is marked seen so later replays answer from the cheap check above, and the
         * cursor moves past it - a frame we sent is a frame we have, by definition.
         */
        if (
          isFrameFromThisDevice(
            { userId: msg.sender_id, deviceId: msg.sender_device_id },
            { userId, deviceId: myDeviceId }
          )
        ) {
          ownFramesSkipped++;
          markSeen(rowKey);
          advancePast(msg.id);
          continue;
        }
        const bytes = fromBase64(msg.content);
        // Consumed already by live delivery or by the queue drain, which read this frame without
        // ever touching this cursor. Recognised by its bytes - `markHistoryFrameConsumed` says why
        // no identifier is shared between the two paths. Folded into the stream-id key on first
        // sight, so every later replay answers from the cheap check above and the position keeps
        // moving past it without decoding anything.
        if (alreadySeen(frameFingerprint(bytes))) {
          markSeen(rowKey);
          advancePast(msg.id);
          continue;
        }
        pageDecryptWork.push({ msg, rowKey, bytes });
      }

      /**
       * THE SESSION OPENS ON THE FIRST FRAME THAT NEEDS DECRYPTING, AND NOT ONE STATEMENT EARLIER.
       *
       * Opening one is not a cheap handle: `WebMlsService.createDecryptSession` takes
       * `save_state(undefined)` of the WHOLE client, ships that snapshot to a freshly spawned
       * worker, and the worker rebuilds the entire client from it before the first page is
       * offered. Measured on the web client 2026-09-15: 6 694 960 B per snapshot, and a reload
       * replays every conversation - 19 of them, so ~127 MB of serialise / transfer / rebuild.
       *
       * NONE OF IT DECRYPTED ANYTHING. A reload at the head walks exactly one page per
       * conversation, every row of which is already answered by the seen-ciphertext set, by the
       * own-device check or by the fingerprint check above - so `pageDecryptWork` is empty and
       * the session that was opened three statements ago is closed again untouched. The cost was
       * paid for the POSSIBILITY of work, on the overwhelmingly common path where there is none.
       *
       * Opened here it is paid for by a frame that exists. `session` is the same variable the
       * outer `finally` closes, so a walk that opens one still commits its ratchet exactly once;
       * a walk that never needs one never touches the MLS mutex at all, which also lets live
       * delivery keep draining while the archive is being paged.
       *
       * IT MAY NOT MOVE ANY EARLIER THAN THE MAILBOX BARRIER, and it has not: the barrier is
       * above, outside the loop, with the mutex still free - see the paragraph that pins the head.
       */
      let batchResults: MlsBatchProcessResult[] = [];
      /**
       * ROWS BEFORE RATCHET, THE WALK DECRYPTING IN PLACE (2026-12-06). A sequential session (Tauri,
       * the web fallback) advances the LIVE ratchet at `decryptPage`, so the page is a live decrypt:
       * marked owed immediately before it, with nothing awaited between the two, and settled once
       * every frame of it has left its local effect in the walk's buffers - which every checkpoint
       * stores before it exports (`openSession`). A mark never spans a request: the one request a
       * replayed event needs (a bundle's windows) is made before it, and every event the replay
       * handles is applied under it ({@link REPLAY_EVENTS_UNDER_THE_MARK}); one off that list is
       * applied AFTER the settle (`deferredEvents`).
       */
      const deferredEvents: DeferredReplayEvent[] = [];
      if (pageDecryptWork.length > 0) {
        session ??= await openSession();
        if (session.advancesLiveState) {
          // The one request a replayed event may need, made BEFORE the mark: a mark never spans one.
          await readOwnWindows();
          settlePage = await mlsService.oweRow();
        }
        batchResults = await session.decryptPage(pageDecryptWork.map((w) => w.bytes));
      }

      /**
       * EVERY GENERATION THIS PAGE SPENDS IS SPENT AS OF THE LINE ABOVE - so the whole page is
       * marked HERE, before a single frame is processed.
       *
       * `decryptPage` consumes the ratchet for the entire page in one call, while the loop below
       * hands each frame to the chat, decodes it, and awaits. Marking inside that loop left a window
       * between "the generation is gone" and "the ledger knows", and a frame arriving live inside it
       * looked itself up, found nothing, and was reported LOST - the residue of WP-FALSELOSS-2, and
       * measured on prod 2026-08-14 as an exactly reproducible pair: generation 520 refused and
       * called a loss, generation 521 of the SAME page recognised as a duplicate three seconds later,
       * once the loop had got that far. The mark now moves with the thing it records.
       *
       * Success only, which is the same safety argument as before: a frame that did not decrypt
       * consumed nothing, and claiming it would tell live delivery "already read" about a frame no
       * one has read - silencing the one signal that raises a repair.
       */
      for (let workIdx = 0; workIdx < pageDecryptWork.length; workIdx++) {
        if (!batchResults[workIdx]?.ok) continue;
        const fingerprint = frameFingerprint(pageDecryptWork[workIdx].bytes);
        markSeen(fingerprint);
        // THE IN-MEMORY RING ANSWERS THE LIVE COPY NOW: the durable mark waits for the rows, but a
        // live copy of this frame arriving meanwhile must still read as already read, not as lost.
        noteFrameProcessed(id, fingerprint);
      }

      for (let workIdx = 0; workIdx < pageDecryptWork.length; workIdx++) {
        const { msg, rowKey, bytes } = pageDecryptWork[workIdx];
        const batchResult = batchResults[workIdx];

        // False = epoch/ratchet gap - recoverable after resync, must not be permanently skipped.
        let skipSeenHash = false;
        try {
          if (!batchResult.ok) {
            throw new Error(batchResult.error);
          }
          // The bytes were marked as consumed the moment the page was decrypted, above. What the
          // `finally` below adds is the ROW: its stream id marked seen (a key no live frame can ever
          // look itself up by, since the two namespaces never intersect) and the cursor moved past
          // it - for every way out of this `try`, the `continue`s included.
          const decryptedBytes = batchResult.plaintext;
          if (!decryptedBytes) continue;
          // The archive row names its sender like the live envelope does, and is checked the same
          // way against the one MLS verified. A disagreement is REFUSED (channel-encryption 21.1):
          // the bytes are already marked consumed above, so skipping the row shows nothing of it and
          // leaves nothing to replay; `checkVerifiedSender` has said so at ERROR.
          if (
            checkVerifiedSender(
              id,
              {
                userId: msg.sender_id,
                deviceId: msg.sender_device_id || undefined,
                path: 'history',
              },
              batchResult.sender
            )
          ) {
            continue;
          }

          const parsed = decodeAppMessage(decryptedBytes);
          // Kept only on mls-core's `verified`, like a live frame (setupMessageHandler).
          const authorship = recordAuthorship(decryptedBytes, id, batchResult.author);

          const serverMs = parseServerTimestampMs(msg.timestamp);
          const envelope = parsed ? appMsgToEnvelope(parsed, serverMs) : null;
          if (envelope) {
            queuePending({
              senderId: msg.sender_id,
              content: envelope.content,
              ...envelope.options,
              ingestSequence: historyIngestSeq++,
              ...(authorship ? { authorship } : {}),
            });
            addedMsg++;
            mlsUpdated = true;
            continue;
          } else if (parsed?.reaction) {
            const messageId = parsed.reaction.messageId ?? '';
            const senderNorm = canonicalUserId(msg.sender_id);
            const reactions = messageReactions.get(id, messageId) || [];
            const emoji = parsed.reaction.emoji ?? '';
            const shown = getConversation(contactName)?.messages.some((m) => m.id === messageId);
            if (messageId && emoji && !shown) {
              // Not shown: stored, buffered in this page, or not here yet - settled after the walk
              // (`walked`), and a reaction on a message this replay never writes is not lost.
              walked.push({
                entry: {
                  conversationId: id,
                  messageId,
                  sender: senderNorm,
                  kind: 'reaction',
                  slot: emoji,
                  rank: Number(parsed.reaction.at ?? 0),
                  ...(parsed.reaction.removed === true ? { removed: true } : {}),
                  ...(authorship ? { proof: authorship } : {}),
                },
                frameAt: parseServerTimestampMs(msg.timestamp),
              });
              mlsUpdated = true;
              continue;
            }
            // Replay applies both legs: the frame carries `removed`, and the merge is ordered by
            // `at` rather than by the position the entry happens to hold in the stream.
            const updated = applyReaction(
              reactions,
              senderNorm,
              emoji,
              Number(parsed.reaction.at ?? 0),
              parsed.reaction.removed === true,
              authorship
            );
            if (!updated) continue; // already held something at least as recent - no-op
            messageReactions.set(id, messageId, updated);
            reactionUpdates.set(messageId, updated);
            mlsUpdated = true;
            continue;
          } else if (parsed?.system) {
            const event: DeferredReplayEvent = {
              parsed,
              msg,
              ...(authorship ? { authorship } : {}),
            };
            // Off the list, an event may await the network: applied once the page's mark settled.
            if (REPLAY_EVENTS_UNDER_THE_MARK.has(parsed.system.event ?? '')) {
              await replaySystemEvent(event);
            } else {
              deferredEvents.push(event);
            }
            mlsUpdated = true;
            continue;
          }
        } catch (err) {
          const kind = classifyIncomingDecryptError(err);
          if (kind === 'own-message') {
            // MLS gives no echo of our own message; there is nothing to read and nothing is lost.
            //
            // THIS IS NOW THE SHIM, NOT THE MECHANISM. Rows written from 2026-08-15 carry
            // `sender_device_id` and are skipped above without ever reaching MLS; only rows older
            // than that deploy still arrive here to be classified by their refusal. It is kept for
            // exactly as long as such rows can exist - one `RETENTION_WINDOW_MS` past the deploy,
            // after which the stream cannot hold one. See `docs/wiki/legacy-compatibility.md`.
            ownFramesSkipped++;
            markSeen(rowKey);
            continue;
          }
          if (kind === 'evicted') {
            // A frame for a group this device was REMOVED from. Unreadable for good, exactly like
            // the two below - but it is NOT a loss and must not be counted as one: we are not
            // entitled to the plaintext, so there is nothing for a reconciliation to recover and
            // asking a peer for it would be asking to be handed a group's traffic after being
            // removed from the group. Marked seen so the replay stops re-offering it, and silent
            // past one line: an evicted group's whole backlog reaches here, one frame at a time.
            evictedFramesSkipped++;
            markSeen(rowKey);
            continue;
          }
          if (
            kind === 'secret-reuse' ||
            kind === 'past-epoch-application' ||
            kind === 'same-epoch-refusal'
          ) {
            // Unreadable for good, at one end of the ratchet or the other: the generation is spent
            // (`secret-reuse`), the epoch's secrets are gone (`past-epoch-application`, what a
            // re-joined group holds for everything sent before the join), or the frame was refused
            // at exactly the epoch it names and no later arrival changes that state
            // (`same-epoch-refusal`). Either way the frame will never decrypt - mark the ROW seen
            // or the replay reprocesses it forever.
            //
            // The third one used to reach the `else` at the bottom, which prints one line and lets
            // the `finally` consume the row. The row stopped, but the LOSS was never counted: this
            // is a real message the replay saw and will never read, and only the reconciliation
            // below can obtain it from a member who still holds it.
            const frameKey = frameFingerprint(bytes);

            /**
             * ASK AGAIN NOW. The answer from before the batch is about a world that has moved.
             *
             * The page was assembled by checking `seenCipherHashes` per row, and only THEN handed to
             * `decryptPage`. Between those two moments live delivery can read this very frame and
             * record it - seconds, on a real page - and the reasoning that used to sit here ("a frame
             * already read is skipped before ever reaching the decrypt, so anything arriving HERE is
             * a frame this device has never read") quietly assumed the two moments were one.
             *
             * This is the SAME defect as the one directly above, in the other direction: that one
             * wrote the ledger where iterating was convenient instead of where the spending happened,
             * this one READ it where the work was queued instead of where the verdict is formed.
             * Measured on prod 2026-08-14 - three consecutive runs of `msg1 --cold` then `msg1b`, each
             * with one frame refused by both paths while `copiesOnReceiver` stayed 1 and the
             * reconciliation it triggered answered `same state - nothing to do`.
             *
             * Re-asking costs one hash of bytes already in hand, and only on a frame that has just
             * failed to decrypt - never on the hot path.
             */
            if (alreadySeen(frameKey)) {
              markSeen(rowKey);
              console.debug(
                `[History] frame already read - live while this page was decrypting, or earlier in this walk - not a loss (group ${id}, frame ${frameKey})`
              );
              continue;
            }

            // QUEUED INSIDE ONE OF THIS DEVICE'S OWN WITHHELD WINDOWS (before it arrived, or while it
            // was out): the ratchet working, not a loss. Decided on the server's own intervals, never
            // on one instant over the whole prefix: a frame from a span the device WAS entitled to
            // still falls through to the reconciliation below. The windows are read once per walk
            // ({@link readOwnWindows}); unreadable ones (said by the read) decide nothing here.
            if (kind === 'past-epoch-application') {
              const queuedAt = parseServerTimestampMs(msg.timestamp);
              const windows = queuedAt === undefined ? null : await readOwnWindows();
              if (
                queuedAt !== undefined &&
                windows !== null &&
                isInsideExclusion(queuedAt, windows)
              ) {
                markSeen(rowKey);
                preEntitlementFramesSkipped++;
                continue;
              }
            }

            // Nothing here has read these bytes, at either moment asked. That is real loss, and a
            // reconciliation is the only thing that can recover it. A false positive costs exactly
            // one comparison, which is what makes reconciling on suspicion safe.
            markSeen(rowKey);
            sawUnreadableFrame = true;
            // The FRAME key, not the row key: the live path's `LOST frame` line names the ciphertext,
            // and a line naming the Redis stream id instead cannot be compared with it. That is not a
            // hypothetical - it was the first thing the fingerprints revealed once both were printed.
            unreadableFrames += 1;
            if (unreadableSample.length < UNREADABLE_SAMPLE_MAX) unreadableSample.push(frameKey);
            /**
             * ONE OF THESE THREE KINDS IS ARITHMETIC AND TWO ARE LOSSES, AND THEY WERE PRINTED ALIKE.
             *
             * `past-epoch-application` is every frame sent before this device joined: a device that
             * joins at epoch N cannot read epoch N-1, that is the ratchet working, and a fresh device
             * meets it once per historical frame in every group at once. `secret-reuse` and
             * `same-epoch-refusal` are the opposite - a frame this device SHOULD have been able to
             * read and cannot - and they are rare: measured 0 of 8298 across HEAL-NEW-3 and -11 on
             * 2026-08-28, where the expected kind accounted for all 8298.
             *
             * So the expected kind is carried to the summary as a number and the two losses keep the
             * line that accuses. This is not a demotion of the loss: it is the loss no longer being
             * spelled identically to a device doing arithmetic, which is what made the harness's
             * severity rule fire on every fresh device and taught its reader to skip it.
             */
            if (kind !== 'past-epoch-application') {
              console.warn(
                `[History] frame never read here and unreadable for good (${kind}); will reconcile (group ${id}, frame ${frameKey}, row ${rowKey})`
              );
            }
            // A refusal at our own epoch is what a FORK looks like from here: mls-core judged the
            // frame's signed epoch fingerprint on that arm, and the verdict is taken now.
            if (kind === 'same-epoch-refusal') {
              await drainForkFindings(mlsService, (line) => console.error(line));
            }
            continue;
          }
          if (kind === 'epoch-gap' || kind === 'wrong-epoch') {
            // epoch-gap = we are BEHIND (missing a commit). Remember it so we can flag the group
            // for recovery at the end if no catch-up commit advances our epoch in this replay.
            if (kind === 'epoch-gap') sawEpochGap = true;
            const { attempts, retry } = nextHistoryRetryDecision(retryCounts.get(rowKey) ?? 0);
            if (retry) {
              // Recoverable: epoch/ratchet gap (epoch-gap), or a frame from an epoch this replay
              // has not reached yet (wrong-epoch - the commit may apply on a later load). Do NOT
              // mark it "seen" so the entry is retried at the next history load after epoch
              // resynchronization. Bounded so it cannot refetch-storm forever. [[M2]]
              skipSeenHash = true;
              retryCounts.set(rowKey, attempts);
              retryUpdated = true;
              console.warn(
                `[History] retryable ${attempts}/${MAX_HISTORY_DECRYPT_RETRIES} (${kind}): ${String(err).slice(0, 200)}`
              );
            } else {
              // Bounded retries exhausted: no epoch catch-up has resolved this frame across many
              // syncs, so it is permanently undecryptable for us (pre-join / forked epoch). Fall
              // through with skipSeenHash=false so the finally consumes it (marks seen + advances
              // the cursor), stopping the per-sync refetch storm. The `sawEpochGap` flag above
              // still lets shouldFlagStaleEpochGap escalate a genuinely stuck-behind group.
              retryCounts.delete(rowKey);
              retryUpdated = true;
              // This is the ONLY moment the app learns that history is genuinely missing rather
              // than merely late: a frame we saw, will never read, and can only obtain re-encrypted
              // from a member. The frame itself is about to be consumed and will never fail again
              // to remind us, so the replay carries the fact to its own end and reconciles there -
              // once for the whole page, whatever the number of dead frames in it.
              sawUnreadableFrame = true;
              // Counted into the same total, because the summary's claim - frames this device can
              // never read - is true of these too. It keeps its own line: it is rare, and `attempts`
              // is the part of it a reader acts on.
              unreadableFrames += 1;
              console.warn(
                `[History] permanently undecryptable after ${attempts} attempts (${kind}); marking seen and reconciling`
              );
            }
          } else {
            console.warn(`History msg error: ${err}`);
          }
        } finally {
          if (!skipSeenHash) {
            markSeen(rowKey);
            // IN THE `finally`, NOT AFTER IT (2026-12-05): every arm that consumes a row leaves the
            // `try` by `continue`, which skipped a statement placed after the block - so a decrypted
            // row moved the cursor only on the NEXT replay, through the already-seen check, and every
            // walk refetched its own previous page.
            advancePast(msg.id);
            // Frame resolved (decrypted) or given up on: drop any retry counter so it can never
            // linger and re-trigger a give-up on a later, unrelated cursor position.
            if (retryCounts.delete(rowKey)) retryUpdated = true;
          }
        }

        if (workIdx > 0 && workIdx % 8 === 0) {
          await yieldToMainThread();
        }
      }

      // Every frame of the page has left its local effect in the walk's buffers: the mark settles.
      settlePage();
      settlePage = () => {};
      for (const event of deferredEvents) {
        try {
          await replaySystemEvent(event);
        } catch (err) {
          console.warn(`History msg error: ${err}`);
        }
      }

      // Cursor + seen hashes are NOT persisted per page here: the cursor is deferred to the
      // returned commit thunk and the seen hashes to the checkpoint itself, so both become durable
      // only after the encrypted checkpoint holding their ratchet advance.
      if (!hasMore) break;
      fetchCursor = pageLastId!;
    }

    if (preEntitlementFramesSkipped > 0) {
      log(
        `[History] ${preEntitlementFramesSkipped} frame(s) of ${contactName} predate this device's entitlement - skipped, not a loss`
      );
    }

    // Everything the walk holds is written - the rows, then the mutations onto them.
    await writeWalkRowsSaid();
    releaseRowBuffer();

    if (mlsUpdated) {
      log(
        `[OK] ${addedMsg} message(s) caught up for ${contactName}.` +
          (ownFramesSkipped > 0 ? ` ${ownFramesSkipped} own frame(s) skipped.` : '') +
          (evictedFramesSkipped > 0
            ? ` ${evictedFramesSkipped} frame(s) skipped: removed from this group.`
            : '')
      );
    }
    // A replay that added NOTHING and skipped frames only because we are no longer a member has
    // still done something worth saying - it is the difference between an empty group and a group
    // that is no longer ours, and the branch above would report neither.
    else if (evictedFramesSkipped > 0) {
      log(
        `[OK] Nothing caught up for ${contactName}: removed from this group, ${evictedFramesSkipped} frame(s) skipped.`
      );
    }

    // Stale-behind: replay hit an epoch gap for a locally-held group and our epoch did NOT
    // advance (no catch-up commit applied). The local state is forked behind the server, but no
    // live frame will arrive to trigger the reactive escalation - register the gap so the sync
    // watchdog forces forget + re-Welcome. Without this a quiet stale group stays empty forever.
    if (shouldFlagStaleEpochGap(groupWasLocal, sawEpochGap, epochBefore, mlsService.getEpoch(id))) {
      markEpochGap(id);
      log(`[HISTORY] ${id.slice(0, 8)}… epoch gap during replay - flagged for recovery`);
    }

    // Every write above has returned: the marks may follow the rows (`publishWalkMarks`).
    walkRowsWritten = true;
    if (!fetchedAnyPage) return undefined;

    // Durable progress is committed by `withMlsBulkIngest` once a checkpoint covering this walk
    // LANDED, so the stream cursor never runs ahead of the persisted ratchet state.
    //
    // NOT THE SEEN SET (2026-10-21). That set is the LIVE one shared with live delivery, so writing
    // it here also wrote every mark live delivery added while the covering checkpoint was sealing -
    // a live commit's fingerprint durable before the checkpoint holding its epoch, and a cold replay
    // then SKIPS that commit. The walk's own marks need no write here: they join the shared set in
    // the `finally` below, registered pending, so the covering checkpoint's
    // `stagePendingHistoryMarks` stages every one of them into the state it exports.
    cursorCommit = () => {
      if (latestStreamId) saveLastStreamId(userId, id, latestStreamId);
      if (retryUpdated) saveRetryCipherCounts(userId, id, retryCounts);
    };
  } catch (err) {
    // Settled before anything else is awaited: a mark must never span a write a checkpoint waits on.
    settlePage();
    // Non-blocking: log the error and continue so other conversations still load
    log(`[WARN] History replay failed for ${contactName}: ${String(err)}`);
    if (session) {
      // ROWS BEFORE RATCHET: what the walk decrypted is (in place) or is about to be (a worker's
      // install at `finish`) in the live state, so what it left in the buffers is written now - the
      // marks may then follow, and the next replay skips those rows. A write that fails stays
      // registered with every checkpoint, which stores it first and is refused until it lands.
      try {
        await writeWalkRowsSaid();
        releaseRowBuffer();
        walkRowsWritten = true;
      } catch {
        // Said once for the episode by the writer; kept for every checkpoint.
        registerRowBuffer();
      }
    }
    return undefined;
  } finally {
    walkEnded = true;
    endWriterIfDone();
    settlePage();
    // Commit the accumulated ratchet to the live client and release the worker / mutex.
    walkInstalled = session ? await session.finish() : true;
    publishWalkMarks(userId, id, walkMarks, walkRowsWritten, walkInstalled);

    /**
     * AND ONLY THEN ASK A PEER - the SESSION has to be closed, not merely the page walked.
     *
     * Something in this replay is lost to this device for good, so a peer that still holds it is
     * asked, once. This used to sit above, next to the walk, under a comment claiming the store was
     * settled by then: it was not. `session.finish()` runs in this `finally`, so the catch-up was
     * still open and still holding the global MLS mutex - and `reconcileGroup`'s first act is to
     * await the mailbox barrier, which needs that same mutex for the drain. `void` does not save it:
     * the microtask runs immediately, roughly a full replay before `finish`.
     *
     * The barrier therefore refused it (`awaited from inside a catch-up session ... SKIPPED`) and the
     * ask went out against a mailbox that had never been emptied - the one ordering guarantee
     * `reconcileGroup` exists to carry, and the reason its barrier lives there rather than at the
     * connection edge. Measured on prod 2026-08-15: one such line on W1, on pass 1 of 5 of MSG, the
     * only pass that followed a boot.
     *
     * Raised from the `finally` rather than the try, so a replay that threw mid-walk still asks: it
     * saw the unreadable frame either way, and that is what the ask is about.
     */
    if (sawUnreadableFrame) {
      const sample = unreadableSample.length
        ? ` (e.g. ${unreadableSample.join(', ')}${unreadableFrames > unreadableSample.length ? ', …' : ''})`
        : '';
      log(
        `[HISTORY] ${id.slice(0, 8)}… holds ${unreadableFrames} frame(s) it can never read - reconciling${sample}`
      );
      // ESCALATES rather than asks, because this trigger carries its own evidence: a frame this
      // device holds and cannot read is proof the store is incomplete for this group, whatever any
      // peer says. So an ask already in flight is not something to defer to - if it reached a member
      // that is answering nothing, the walk moves to the next one. See `escalateReconciliation`.
      void escalateReconciliation(mlsService, id, log);
    }
  }
  // DECIDED AFTER `finish`: a walk whose advance was not installed commits no cursor, so the next
  // replay walks those frames again - which is what dropping its marks promised.
  // Reached only by a walk that built its commit: every other path returned inside the `try`. Said
  // once, with the dropped marks, by `publishWalkMarks`.
  if (!walkInstalled) return undefined;
  return cursorCommit;
}

const HEX_ID_RE = /\b[0-9a-f]{64}\b/g;

/**
 * A stored system row read ONCE: its parsed envelope (`raw`, `null` for a legacy plain sentence),
 * its SENTENCE, and how to put a rewritten sentence back.
 *
 * A row written as an envelope keeps its sentence in `text` and its structured fields beside it - a
 * notice's ids (`notice.actor`, `notice.targets`), a call record's `callEvent`, an invitation card.
 * Only `text` is prose, so only `text` is handed out, and the rest of the object is put back
 * untouched. A legacy row is a plain sentence and the whole content is its text.
 */
interface SystemRow {
  content: string;
  raw: Record<string, unknown> | null;
  text: string;
  withText: (text: string) => string;
}

function systemRowOf(raw: Record<string, unknown> & { text: string }, content: string): SystemRow {
  return { content, raw, text: raw.text, withText: (text) => JSON.stringify({ ...raw, text }) };
}

function readSystemRow(content: string): SystemRow {
  if (content.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      // CLASSIFICATION, NOT A LOSS: a sentence that merely opens with a brace is not an envelope,
      // and `parseEnvelope` reads it as the plain sentence it is - so it is handled as one below.
      parsed = undefined;
    }
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as { text?: unknown }).text === 'string'
    ) {
      return systemRowOf(parsed as Record<string, unknown> & { text: string }, content);
    }
  }
  return { content, raw: null, text: content, withText: (text) => text };
}

/**
 * A NOTICE WHOSE IDS THIS PASS REPLACED WITH NAMES, as the row with that notice dropped - or `null`
 * when the row is not one.
 *
 * Until 2026-11-16 the pass below replaced every 64-hex id ANYWHERE in a system row's JSON, so the
 * `notice` of a membership row (#3232) lost its `actor` and `targets` to display names on the first
 * load from the store. The renderer then asked the server for an account called "canari test
 * delta", was told it is not an account id ("Utilisateur inconnu", or "Compte supprime" before the
 * server named malformed ids), and drew that label over a stored sentence that was right - for
 * good, since the row had been rewritten. The ids are gone; the sentence beside them was resolved
 * by the same pass with the same names, so the notice is dropped and the sentence stands.
 *
 * ONLY WHAT NO ID CAN BE IS TAKEN AS DAMAGE: a person value outside the client's id grammar
 * ({@link ADDRESSABLE_HALF} - a space, a non-ASCII letter), which a full name almost always is. The
 * server still holds legacy ids that are not hex, so "not 64 hex" proves nothing, and a valid id
 * dropped here would be lost for good. A name that is one ASCII token ("Alice") passes the grammar
 * and stays unrepaired: it cannot be told from an id by its shape.
 */
function withoutRenamedNotice(row: SystemRow): SystemRow | null {
  const notice = row.raw?.notice;
  if (!row.raw || !notice || typeof notice !== 'object') return null;
  const spec = notice as { actor?: unknown; targets?: unknown };
  const people = [spec.actor, ...(Array.isArray(spec.targets) ? spec.targets : [])];
  if (!people.some((p) => typeof p === 'string' && !ADDRESSABLE_HALF.test(p))) return null;
  const rest: Record<string, unknown> = { ...row.raw };
  delete rest.notice;
  return systemRowOf(rest as Record<string, unknown> & { text: string }, JSON.stringify(rest));
}

/**
 * Retroactively resolves 64-char hex user IDs baked into the SENTENCE of stored system rows (e.g.
 * "abc…def added xyz…uvw to the group", written when a name lookup failed: `resolveDisplayNames`
 * keeps the id then, so a later reader can still name it). Updates the local DB so future loads are
 * already clean.
 *
 * ONLY THE SENTENCE IS REWRITTEN, never the ids a row carries beside it: a notice's are what the
 * renderer draws the names from (`noticeDisplayText`). A notice an earlier version of this pass
 * emptied of its ids is repaired here too ({@link withoutRenamedNotice}).
 */
export async function retroactivelyResolveHexIds(
  messages: ChatMessage[],
  storage: IStorage | null,
  conversationId: string,
  deviceKeyB64: string
): Promise<ChatMessage[]> {
  const rows = messages.map((m) => {
    if (!m.isSystem) return null;
    const read = readSystemRow(m.content);
    const healed = withoutRenamedNotice(read);
    return { row: healed ?? read, healed: healed !== null };
  });
  const hexIds = new Set<string>();
  for (const entry of rows) {
    for (const id of entry?.row.text.match(HEX_ID_RE) ?? []) hexIds.add(id);
  }
  const healedCount = rows.filter((entry) => entry?.healed).length;
  if (hexIds.size === 0 && healedCount === 0) return messages;
  if (healedCount > 0) {
    console.warn(
      `[History] ${healedCount} notice row(s) in group ${conversationId.slice(0, 8)}… named their people by name where ids belong - ` +
        `rewritten by the hex-id pass before 2026-11-16; their stored sentence stands and the notice is dropped`
    );
  }

  const getName = hexIds.size > 0 ? await resolveDisplayNames([...hexIds]) : null;

  const updated = messages.map((m, i) => {
    const entry = rows[i];
    if (!entry) return m;
    const { row } = entry;
    const text = getName ? row.text.replace(HEX_ID_RE, (id) => getName(id)) : row.text;
    const newContent = text === row.text ? row.content : row.withText(text);
    return newContent === m.content ? m : { ...m, content: newContent };
  });

  if (storage) {
    // Each resolved line, keyed by the text it was resolved FROM: the write is a compare-and-set
    // that rewrites a row only while it still holds that text, so a deletion, an edit or a reaction
    // stored since the read is never written over by the whole row this read built.
    const resolved = new Map<string, { from: string; to: string }>();
    updated.forEach((m, i) => {
      if (m !== messages[i]) resolved.set(m.id, { from: messages[i].content, to: m.content });
    });
    if (resolved.size > 0) {
      // A best-effort write, and a log is all a loss leaves here: failing means these names are
      // re-resolved on every later load of this conversation, which is a cost nobody can see and
      // nobody can attribute while the branch is silent.
      storage
        .mergeMessages(
          conversationId,
          [...resolved.keys()],
          (current) => {
            const line = resolved.get(current.id);
            return line && current.content === line.from
              ? mergeStoredMessage(current, { content: line.to })
              : null;
          },
          deviceKeyB64
        )
        .catch((e: unknown) => {
          console.warn(
            `[History] could not persist ${resolved.size} message(s) whose hex ids were resolved ` +
              `(group ${conversationId.slice(0, 8)}…): ${String(e)} - ` +
              `they will be resolved again on the next load`
          );
        });
    }
  }

  return updated;
}
