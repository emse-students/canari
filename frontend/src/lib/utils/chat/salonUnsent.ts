/**
 * THE TEXT OF A SALON MESSAGE THE SERVER HAS NOT YET ANSWERED, kept across a kill or a reload (WP-OFF-2).
 *
 * The composer is cleared the moment a salon message is shown as an echo, and the echo is memory only
 * (a salon is never persisted locally - the server's history is its only store). Between the click and
 * the server's answer the text therefore lived in ONE place, a row that a reload destroys; WP-OFF-1
 * had given the text back on a refusal, and this must not be a regression from it. So the text is also
 * written here, and removed the moment the server answers (settled) or the member discards the row.
 *
 * IT IS THE DURABLE HALF OF THE SALON QUEUE (WP-OFF-3). What is still here at the next start is a
 * message whose fate nobody observed, and it is SENT AGAIN under the same client id: the server
 * answers a repeat with the row it already holds (migration 090), so a message that did arrive is not
 * posted twice. An entry carries what rebuilding the identical payload needs (`sentAt`, `replyTo`);
 * one written before those existed cannot be rebuilt as it was composed (its quote would be lost), so
 * it still goes back to the composer instead (`messaging.ts`, `resumeUnsentSalonSends`).
 *
 * localStorage, one key per user: small, synchronous (it must be written BEFORE the POST leaves), and
 * wrapped so that an unavailable store costs the safety net and nothing else - and says so.
 *
 * THE LEDGER IS SHARED BY EVERY TAB OF THE ORIGIN, so "orphaned" cannot mean "not live in THIS tab":
 * a sibling tab opening the same salon would take, and hand back, a text this tab is still sending.
 * Each entry therefore names the PAGE LIFE that wrote it, and that page life holds a Web Lock named
 * after it for as long as it exists. The browser releases a lock when its document goes away - a
 * kill, a reload, a closed tab - so "the owner's lock is no longer held" IS the proof the owner is
 * dead: no heartbeat, no clock. Without Web Locks a foreign entry is never taken (nothing proves its
 * owner dead) and that is logged; an entry of this page life is taken when no live send owns it.
 */

import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import type { OutboxMediaPayload } from '$lib/db/types';
import type { LinkPreviewRef } from '$lib/linkPreview/linkPreviewRef';
import { cancelKeptSalonFile, dropSalonAttachment } from './salonAttachmentBlob';

const OWNER_LOCK_PREFIX = 'canari.salon-unsent.owner.';

/** This page life's identity, written into every entry it records. */
export const SALON_UNSENT_PAGE_LIFE = crypto.randomUUID();

let ownerLockClaimed = false;

/** The browser's lock manager, or null where the engine has none. */
function lockManager(): LockManager | null {
  return typeof navigator !== 'undefined' && navigator.locks ? navigator.locks : null;
}

/**
 * Takes this page life's owner lock, once, and holds it until the document goes away. Claimed on
 * the first record, which happens before any entry naming this life can be read by another tab.
 */
function claimOwnerLock(): void {
  if (ownerLockClaimed) return;
  const locks = lockManager();
  if (!locks) {
    console.warn(
      '[SALON-UNSENT] no Web Locks: a sibling tab can never prove this page life dead, so its texts come back only here'
    );
    ownerLockClaimed = true;
    return;
  }
  ownerLockClaimed = true;
  void locks
    .request(`${OWNER_LOCK_PREFIX}${SALON_UNSENT_PAGE_LIFE}`, () => new Promise<never>(() => {}))
    .catch((e: unknown) =>
      console.warn(
        `[SALON-UNSENT] owner lock not taken - siblings will see this life as dead: ${String(e)}`
      )
    );
}

/** One unanswered salon message. */
export interface UnsentSalonText {
  messageId: string;
  conversationKey: string;
  text: string;
  /**
   * The author's clock sealed in the payload. Its presence marks an entry this build can SEND again;
   * absent on one written before WP-OFF-3, which goes back to the composer instead.
   */
  sentAt?: number;
  /** The quoted message, as the payload carried it - the preview is the cut the composer made. */
  replyTo?: { id: string; senderId: string; preview: string };
  /** True for a text the author forwarded from another conversation (`TextMsg.forwarded`). */
  forwarded?: true;
  /** The preview the sender's device made of the text's first link (`TextMsg.link_preview`). */
  linkPreview?: LinkPreviewRef;
  /** The page life that wrote it; absent on an entry written before owners existed. */
  owner?: string;
  /**
   * "NOT NOW" answers (502, 503, 504) in a row since it was recorded or last retried by hand: the
   * durable count `messaging.ts` bounds at `MAX_UNAVAILABLE_ANSWERS` (R05, review of #3189). Only
   * the server's row - which removes the entry - or the member's Retry ends the run.
   */
  unavailableAnswers?: number;
  /**
   * Present on an entry that is a FILE, not a text (`text` is then empty): what rebuilds its echo and
   * its upload after a kill - the descriptor and the key that opens the file kept in the outbox blob
   * store under this entry's message id (`salonAttachmentBlob.ts`). `replyTo` is the quote it answers.
   */
  attachment?: {
    media: Omit<OutboxMediaPayload, 'fileBytes' | 'blob'>;
    blobKeyB64: string;
    /**
     * The id the file is kept under in the blob store; absent means the message id (every entry
     * written before a reel's prepared file replaced its raw take under a fresh id).
     */
    blobId?: string;
  };
}

/**
 * TWO KEYS, ONE LEDGER. Texts stay under the key every build reads; the FILE entries (`attachment`)
 * live under their OWN key, which a build older than this one never reads: read from the text key, a
 * file's entry (empty `text`) would be taken by an older build - a rollback, a stale web tab - and
 * posted as an EMPTY message. The functions below see the two as one list ({@link readAll}) and
 * split it back on write ({@link writeAll}).
 */
function readKey(key: string): UnsentSalonText[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as UnsentSalonText[]) : [];
  } catch (e) {
    console.warn(`[SALON-UNSENT] ledger ${key} unreadable: ${String(e)}`);
    return [];
  }
}

function readAll(userId: string): UnsentSalonText[] {
  return [
    ...readKey(ACCOUNT_KEY.salonUnsent(userId)),
    ...readKey(ACCOUNT_KEY.salonUnsentFiles(userId)),
  ];
}

/** Writes one ledger key; false when the device refused (logged), so a caller may not trust it. */
function writeKey(key: string, entries: UnsentSalonText[]): boolean {
  try {
    if (entries.length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(entries));
    return true;
  } catch (e) {
    console.warn(`[SALON-UNSENT] ledger ${key} not written - a kill now loses it - ${String(e)}`);
    return false;
  }
}

function writeAll(userId: string, entries: UnsentSalonText[]): boolean {
  const texts = writeKey(
    ACCOUNT_KEY.salonUnsent(userId),
    entries.filter((e) => !e.attachment)
  );
  const files = writeKey(
    ACCOUNT_KEY.salonUnsentFiles(userId),
    entries.filter((e) => e.attachment)
  );
  return texts && files;
}

/**
 * Records the text of a salon message about to be sent. A message already recorded keeps ITS PLACE:
 * the ledger's order is the order the texts were written in, which the next page life sends them in
 * (`salonSendLane.ts`), so re-recording a resumed entry must not move it behind a later one.
 */
export function recordUnsentSalonText(userId: string, entry: UnsentSalonText): boolean {
  claimOwnerLock();
  const owned = { ...entry, owner: SALON_UNSENT_PAGE_LIFE };
  const all = readAll(userId);
  const at = all.findIndex((e) => e.messageId === entry.messageId);
  if (at >= 0) all[at] = owned;
  else all.push(owned);
  return writeAll(userId, all);
}

/**
 * Counts one more "not now" answer on `messageId`'s entry and returns the run, or `null` when the
 * ledger holds no entry for it (its write failed, and said so then).
 */
export function countUnavailableAnswer(userId: string, messageId: string): number | null {
  const all = readAll(userId);
  const entry = all.find((e) => e.messageId === messageId);
  if (!entry) return null;
  entry.unavailableAnswers = (entry.unavailableAnswers ?? 0) + 1;
  writeAll(userId, all);
  return entry.unavailableAnswers;
}

/** The member retried `messageId` by hand: its run of "not now" answers starts again. */
export function resetUnavailableAnswers(userId: string, messageId: string): void {
  const all = readAll(userId);
  const entry = all.find((e) => e.messageId === messageId);
  if (!entry?.unavailableAnswers) return;
  entry.unavailableAnswers = 0;
  writeAll(userId, all);
}

/**
 * Records, on a FILE entry, the resumable upload session its upload opened (the id and the CEK), so
 * a kill resumes from the parts the server holds instead of sending the file from byte 0. The state
 * rides in `attachment.media.upload`, the field the DM outbox row uses for the same thing.
 *
 * PRIVACY: this ledger is plaintext localStorage and the state holds the CEK (`keyHex`), next to
 * `blobKeyB64`, which already opens the local copy of the file: the same device-local trust, and
 * nothing the server sees. A sign-out leaves the entry (and its session) for the account's next
 * session, as it does the file.
 *
 * @returns false when the ledger holds no file entry for `messageId` (it was never written, or it
 *   was cleared meanwhile): the caller then keeps the state in memory only, which still serves a
 *   Retry in this page life.
 */
export function recordSalonAttachmentUpload(
  userId: string,
  messageId: string,
  upload: NonNullable<OutboxMediaPayload['upload']>
): boolean {
  const all = readAll(userId);
  const entry = all.find((e) => e.messageId === messageId && e.attachment);
  if (!entry?.attachment) {
    console.warn(
      `[SALON-UNSENT] upload session of ${messageId.slice(0, 8)}... not recorded: no file entry (memory only)`
    );
    return false;
  }
  entry.attachment = { ...entry.attachment, media: { ...entry.attachment.media, upload } };
  writeAll(userId, all);
  console.debug(
    `[SALON-UNSENT] upload session ${upload.uploadId?.slice(0, 8) ?? 'pending'}... recorded on ${messageId.slice(0, 8)}...`
  );
  return true;
}

/** The blob id of a reel's PREPARED file, kept beside its raw take (which is under the message id). */
export function preparedSalonBlobId(messageId: string): string {
  return `${messageId}:p`;
}

/**
 * Ids this page life was told to forget. A file's delete is asynchronous, so a restore running beside
 * it would still read the record of a take that was just sent or cancelled.
 */
const clearedThisPageLife = new Set<string>();

/** Whether this page life already forgot `messageId` (sent, cancelled, abandoned). */
export function wasSalonEntryCleared(messageId: string): boolean {
  return clearedThisPageLife.has(messageId);
}

/** Forgets one entry: the server answered, or the member gave the message up. */
export function clearUnsentSalonText(userId: string, messageId: string): void {
  clearUnsentSalonTexts(userId, [messageId]);
}

/**
 * Forgets a message the member GAVE UP, as opposed to one the server holds: its kept files (if it is a
 * take) are marked cancelled before they go, with or without a ledger entry - a take cancelled while
 * its file is being written has none yet.
 */
export function giveUpUnsentSalonMessage(userId: string, messageId: string): void {
  const held = readAll(userId).find((e) => e.messageId === messageId);
  const files = new Set([
    held?.attachment?.blobId ?? messageId,
    messageId,
    preparedSalonBlobId(messageId),
  ]);
  for (const file of files) {
    void cancelKeptSalonFile(userId, file).catch((e: unknown) =>
      console.warn(`[SALON-UNSENT] file of ${messageId.slice(0, 8)}... not dropped: ${String(e)}`)
    );
  }
  clearUnsentSalonText(userId, messageId);
}

/**
 * Forgets every entry the server is PROVEN to hold: its broadcast frame or a history page carried
 * the client id sealed inside the row. Without this, a send whose POST reply was lost and that the
 * frame settled kept its text here for ever, and the next page life (or a sibling tab) handed the
 * text of a DELIVERED message back to the composer - one click from posting it twice.
 */
export function clearUnsentSalonTexts(userId: string, messageIds: Iterable<string>): void {
  const ids = new Set(messageIds);
  if (ids.size === 0) return;
  for (const id of ids) clearedThisPageLife.add(id);
  const all = readAll(userId);
  const kept = all.filter((e) => !ids.has(e.messageId));
  // A FILE's bytes go with its entry: nothing of the message is owed any more.
  for (const gone of all.filter((e) => ids.has(e.messageId) && e.attachment)) {
    // BOTH files of a reel take (raw and prepared): a record left behind would be restored.
    const files = new Set([
      gone.attachment?.blobId ?? gone.messageId,
      gone.messageId,
      preparedSalonBlobId(gone.messageId),
    ]);
    for (const file of files) {
      void dropSalonAttachment(userId, file).catch((e: unknown) =>
        console.warn(
          `[SALON-UNSENT] file of ${gone.messageId.slice(0, 8)}... not deleted: ${String(e)}`
        )
      );
    }
  }
  if (kept.length !== all.length) {
    console.debug(
      `[SALON-UNSENT] ${all.length - kept.length} entr(y/ies) forgotten: the server holds them`
    );
    writeAll(userId, kept);
  }
}

/** Every entry the ledger holds (texts and files): what a restore compares the blob store with. */
export function unsentSalonEntries(userId: string): UnsentSalonText[] {
  return readAll(userId);
}

/** The message ids whose FILE the ledger keeps in the blob store - what the blob sweep must not delete. */
export function heldSalonAttachmentIds(userId: string): string[] {
  return readAll(userId)
    .filter((e) => e.attachment)
    .map((e) => e.attachment?.blobId ?? e.messageId);
}

/** The page lives whose owner lock is held or queued right now, or null without Web Locks. */
async function livePageLives(): Promise<Set<string> | null> {
  const locks = lockManager();
  if (!locks) return null;
  const snapshot = await locks.query();
  const names = [...(snapshot.held ?? []), ...(snapshot.pending ?? [])]
    .map((l) => l.name ?? '')
    .filter((n) => n.startsWith(OWNER_LOCK_PREFIX))
    .map((n) => n.slice(OWNER_LOCK_PREFIX.length));
  return new Set(names);
}

/**
 * Removes and returns the entries of `conversationKey` (of every salon when it is null) whose writer
 * is PROVEN gone: the leftovers of a dead page life, to send again or hand back to the composer. An
 * entry of THIS page life is taken only when no live send owns it; an entry of another page life only
 * when its owner lock is no longer held. Two tabs taking the same entry at once (localStorage has no
 * transaction) both send it under the same client id, and the server answers both with one row.
 *
 * THE LEDGER IS READ BEFORE THE LOCKS ARE QUERIED, and only what that read held can be taken. An
 * entry is written after its owner's lock is requested, so every entry of the first read has its
 * owner in the snapshot that follows if that owner lives. Read after the query, an entry a page life
 * wrote meanwhile - a sibling tab opened during the query, or this life's own send leaving while it
 * ran, absent from `live` - would be taken from a writer that is very much alive.
 *
 * @param live Message ids this page life is still sending or can retry.
 */
export async function takeOrphanedSalonTexts(
  userId: string,
  conversationKey: string | null,
  live: ReadonlySet<string>
): Promise<UnsentSalonText[]> {
  const candidates = readAll(userId);
  const alive = await livePageLives();
  let foreignKept = 0;
  const decided = candidates.filter((e) => {
    if (conversationKey !== null && e.conversationKey !== conversationKey) return false;
    if (e.owner === SALON_UNSENT_PAGE_LIFE) return !live.has(e.messageId);
    if (e.owner === undefined) return true;
    if (alive !== null && !alive.has(e.owner)) return true;
    foreignKept++;
    return false;
  });
  if (foreignKept > 0) {
    if (alive === null) {
      console.warn(
        `[SALON-UNSENT] ${foreignKept} entr(y/ies) of another page life kept: no Web Locks to prove it dead`
      );
    } else {
      console.debug(`[SALON-UNSENT] ${foreignKept} entr(y/ies) kept: a live sibling tab owns them`);
    }
  }
  if (decided.length === 0) return [];
  // Re-read: during the query an owner may have cleared an entry (its send was answered), and a
  // text it no longer holds must not come back.
  const decidedIds = new Set(decided.map((e) => e.messageId));
  const all = readAll(userId);
  const taken = all.filter((e) => decidedIds.has(e.messageId));
  if (taken.length === 0) return [];
  const takenIds = new Set(taken.map((e) => e.messageId));
  writeAll(
    userId,
    all.filter((e) => !takenIds.has(e.messageId))
  );
  return taken;
}
