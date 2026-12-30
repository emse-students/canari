/**
 * The seen-ciphertext ledger: which frames' ratchet generations this device has consumed, kept in
 * memory per (user, group) and staged into the MLS state at every checkpoint. Split from
 * `history.ts` so the MLS service (which also runs in the browser-wide worker, where the replay's
 * page stores cannot be evaluated) reaches the ledger without reaching the replay. `history.ts`
 * imports the internals back and re-exports the public gestures, so no caller changes.
 */
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import {
  frameFingerprint,
  noteFrameDispatchFailed,
  noteFrameProcessed,
} from '$lib/mls-client/inboundFrameLedger';
import { readStateLedger, stageStateLedger, STATE_LEDGER } from '$lib/mls-client/stateLedgers';
import { boundSeenEntries, enforceSeenLedgerBudget, noteLedgerWritten } from './seenLedgerBounds';

/**
 * The in-memory key of a group's seen-ciphertext set. It was also its `localStorage` key until
 * 2026-10-26; the set itself now lives in the MLS state ({@link STATE_LEDGER.seen}).
 */
function seenHistoryKey(userId: string, groupId: string): string {
  return ACCOUNT_KEY.seenCipher(userId, groupId);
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
 * WHO WROTE A MARK, for this document only. The durable set is a bare set of fingerprints, so after
 * a reload it cannot say which path consumed a frame; within a session this map can, and the
 * "already read" line prints it instead of guessing (live delivery writes the set too, so naming
 * "the archive replay" for every hit sent the next reader to the wrong path). Bounded like the set
 * it annotates, oldest first; never persisted.
 */
const markWriters = new Map<string, Map<string, string>>();
const MARK_WRITERS_PER_GROUP = 5_000;

/** What a hit is called when no writer was recorded in this session: replay or an earlier session. */
export const UNRECORDED_MARK_WRITER = 'the archive replay or an earlier session';

function noteMarkWriter(key: string, fingerprint: string, writer: string): void {
  let writers = markWriters.get(key);
  if (!writers) {
    writers = new Map();
    markWriters.set(key, writers);
  }
  writers.set(fingerprint, writer);
  if (writers.size > MARK_WRITERS_PER_GROUP) {
    const oldest = writers.keys().next().value;
    if (oldest !== undefined) writers.delete(oldest);
  }
}

/**
 * Which path consumed `fingerprint` in this session ({@link UNRECORDED_MARK_WRITER} when none did):
 * what an "already read" line names.
 */
export function whoMarkedFrame(userId: string, groupId: string, fingerprint: string): string {
  return (
    markWriters.get(seenHistoryKey(userId, groupId))?.get(fingerprint) ?? UNRECORDED_MARK_WRITER
  );
}

/**
 * Load the set of already-seen ciphertext fingerprints for a group, hydrating the shared cache once
 * from the ledger the MLS state carries (`stateLedgers.ts`).
 *
 * @internal Shared with `history.ts` (the replay's marks join the same set); not a public gesture.
 */
export function loadSeenCipherHashes(userId: string, groupId: string): Set<string> {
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
  markWriters.delete(evictedKey);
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
  for (const key of markWriters.keys()) if (key.startsWith(prefix)) markWriters.delete(key);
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
  fingerprint: string,
  writer = 'a path that did not name itself'
): void {
  if (!userId || !groupId) return;
  const seen = loadSeenCipherHashes(userId, groupId);
  if (seen.has(fingerprint)) return;
  seen.add(fingerprint);
  noteMarkWriter(seenHistoryKey(userId, groupId), fingerprint, writer);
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
 * @param writer the path that consumed it, printed by the "already read" line ({@link whoMarkedFrame})
 */
export function noteFrameConsumed(
  userId: string,
  groupId: string,
  frame: Uint8Array,
  writer?: string
): void {
  const fingerprint = frameFingerprint(frame);
  noteFrameProcessed(groupId, fingerprint);
  markHistoryFrameConsumed(userId, groupId, fingerprint, writer);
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
  markWriters.get(seenHistoryKey(userId, groupId))?.delete(fingerprint);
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
 *
 * @internal Shared with `history.ts` (the replay's marks join the same set); not a public gesture.
 */
export function noteMarksPending(userId: string, groupId: string): void {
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

/** @internal Drops the shared sets between Vitest cases, so one case cannot answer another's question. */
export function resetSeenCipherCacheForTests(): void {
  seenCache.clear();
  markWriters.clear();
  pendingCheckpointMarks.clear();
}
