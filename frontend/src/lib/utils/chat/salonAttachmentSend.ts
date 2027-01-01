/**
 * A COMMUNITY-SALON ATTACHMENT IS DRAWN AT THE TAP, AND ITS ROW CARRIES ITS UPLOAD (2026-11-02).
 *
 * The defect (owner, 2026-11-02): a file sent in a conversation - a heavy one above all - vanished
 * from the composer at the tap and appeared in the thread only much later, with nothing in between.
 * In a salon that was the design: the send uploaded the whole file INLINE and drew no row at all,
 * so the message existed on screen only once the server's `channel.message.created` frame came back.
 * The only sign of life was a spinner on the composer's attach button, which a phone-width web
 * viewport does not even show. A DM or group file never had that gap: its row is drawn at the tap
 * and the outbox writes its upload view (`uploadProgress.svelte.ts`).
 *
 * Now a salon attachment takes the same shape. The caller draws its ECHO at the tap (the salon
 * text's `awaitingServerId` row, `salonEcho.ts`) with the placeholder envelope, and this module:
 *
 *  1. waits for the salon's send gate (`salonSendGate.ts`) BEFORE uploading, as before - a salon that
 *     never loads leaves no orphan blob - the row saying `queued` meanwhile;
 *  2. uploads the file with the real transfer's progress events written into the SAME upload view
 *     the outbox writes, so the bubble draws the same ring and caption (`UploadAction`);
 *  3. swaps the real envelope into the echo BEFORE the POST, so whichever answer settles the echo
 *     first - the POST's reply or the broadcast frame - leaves a row that names its blob;
 *  4. hands the sealed message to the salon send machinery (`deliverSalonAttachment`), which owns
 *     the rest exactly as for a text: the hold, the reconnect, `unconfirmed`, Retry and Discard.
 *
 * Until step 3 this module owns the row's retry and cancel ({@link setUploadOwner}): a failure
 * leaves the row in place with its Retry, a cancel aborts the transfer and withdraws the row. A
 * transport failure while the device is offline is owed to the reconnect (`salonOwed.ts`), the event
 * that changes the answer - never a timer.
 *
 * DURABLE SINCE 2026-11-30 (owner: everything doable offline must survive): at the tap the FILE is
 * kept in the outbox blob store and an entry naming it is written to the salon unsent ledger
 * (`salonAttachmentBlob.ts`, `salonUnsent.ts`) BEFORE the first upload. A kill or a reload leaves both
 * on the device, and the next session draws the row again and uploads the kept file under the same
 * message id (`resumeUnsentSalonSends`); the server answers a repeat of that client id with the row it
 * holds, so a message that did land is not posted twice. The entry goes when the server has the
 * message or the member cancels or discards it. A device that cannot keep the file says so
 * ({@link SalonAttachmentDeps.notKept}) and the attachment then lives in memory only, as before.
 */
import type { OutboxEntry } from '$lib/db';
import type { OutboxResumableUpload } from '$lib/db/types';
import type { MediaRef } from '$lib/media';
import type { XhrUploadOptions } from '$lib/utils/uploadXhr';
import {
  UploadAbortedError,
  UploadAnswerTimeoutError,
  UploadNetworkError,
  UploadStalledError,
} from '$lib/utils/uploadXhr';
import { SessionExpiredError, signOutGeneration } from '$lib/stores/auth';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { isAppInView, onAppViewChange } from '$lib/utils/appForeground';
import { refusalStatus } from '$lib/utils/apiRefusal';
import type { SalonGateOutcome } from '$lib/utils/graine/salonSendGate';
import { forgetOwedSalonWrite, oweSalonWrite } from './salonOwed';
import {
  clearUnsentSalonText,
  recordSalonAttachmentUpload,
  recordUnsentSalonText,
  unsentSalonMessageIds,
  type UnsentSalonText,
} from './salonUnsent';
import { OutboxBlobWriteError } from '$lib/db/outboxBlob';
import {
  dropSalonAttachment,
  endSalonAttachmentWrite,
  keepSalonAttachment,
  readSalonTakeEntries,
} from './salonAttachmentBlob';
import {
  buildMediaMessage,
  OutboxPrepareInterruptedError,
  OutboxPrepareRefusedError,
} from './outbox';
import {
  clearUpload,
  patchUpload,
  setUploadOwner,
  type UploadPhase,
} from './uploadProgress.svelte';

/** What one salon attachment needs from its surroundings - injected, so the rule is testable. */
export interface SalonAttachmentDeps {
  /** The salon's send gate: `ready`, or the reason it never will be. */
  gate: () => Promise<SalonGateOutcome>;
  /**
   * Uploads the file (encrypted on this device) under a live token; rejects typed. `resume` is the
   * session a previous attempt opened (`state`) and where to record the one this attempt opens
   * (`persist`): a file over one request body goes through a resumable session, so a cut or a kill
   * sends only the parts the server does not hold.
   */
  upload: (
    file: File,
    transport: XhrUploadOptions,
    resume: {
      state?: OutboxResumableUpload;
      persist: (state: OutboxResumableUpload) => Promise<void>;
    }
  ) => Promise<MediaRef>;
  /** Releases a resumable session nobody will finish (the member cancelled): durable, never throws. */
  release: (uploadId: string, why: string) => Promise<void>;
  /** Puts the real envelope into the echo (`applySalonEchoChange`, `content`). */
  showContent: (content: string) => void;
  /**
   * Seals and posts the message, its echo then owned by the salon send machinery. `reelMediaId` is the
   * CanaReel the message carries (reels-in-chat 15.4), declared in clear beside the ciphertext.
   */
  deliver: (payload: Uint8Array, reelMediaId?: string) => Promise<string | null>;
  /**
   * Prepares a RAW chat-reel take (the chat profile under the server's chat cap) - the same encode
   * the DM outbox runs (`prepareQueuedChatReel`). Asked ONLY of an attachment whose `media.prepare`
   * is `'chat-reel'`; one with no preparer is parked with an error, never uploaded raw.
   */
  prepareReel?: (file: File, opts: PrepareReelOptions) => Promise<PreparedSalonReel>;
  /** Removes the echo: the member cancelled, or the session that drew it ended. */
  withdraw: () => void;
  /** Says a refusal on the banner of the conversation still on screen (the caller checks that). */
  refused: (sentence: string) => void;
  /** Says the file could NOT be kept for a restart (`quota`: the device is out of space). */
  notKept: (quota: boolean) => void;
  /** Whether the device is known to be offline right now (`connectivity.isOffline`). */
  isOffline: () => boolean;
  /** The member-facing sentence for a refusal, or for a gate that will never open. */
  describe: (failure: SalonAttachmentFailure) => string;
  log: (msg: string) => void;
}

/** What the preparation of a take is given: the attempt's abort and where it reports its progress. */
export interface PrepareReelOptions {
  signal: AbortSignal;
  onProgress: (fraction: number) => void;
}

/** A prepared take: the file to upload and what the message must say about it. */
export interface PreparedSalonReel {
  file: File;
  width?: number;
  height?: number;
  durationMs: number;
  loudness?: NonNullable<OutboxEntry['media']>['loudness'];
}

/** Why an attachment did not leave, as the sentence-maker needs it. */
export type SalonAttachmentFailure =
  | { kind: 'gate'; reason: Exclude<SalonGateOutcome, { kind: 'ready' }>['reason'] }
  | { kind: 'upload'; status: number | null; error: unknown };

/**
 * The echo of a salon attachment could not be drawn (its salon left the conversation map since the
 * tap): no row, so no upload - the caller gives the file back to the staging.
 */
export class SalonEchoNotDrawnError extends Error {
  constructor(readonly messageId: string) {
    super(`the echo of salon attachment ${messageId.slice(0, 8)}… could not be drawn`);
    this.name = 'SalonEchoNotDrawnError';
  }
}

interface Attachment {
  /**
   * The account generation that tapped (`signOutGeneration`): an attempt of a generation that has
   * since signed out sends nothing and withdraws its row, as the MLS branch drops its write.
   */
  generation: number;
  messageId: string;
  conversationKey: string;
  sentAt: number;
  file: File;
  media: NonNullable<OutboxEntry['media']>;
  /** The message this attachment answers, carried into its proto and its envelope. */
  replyTo?: OutboxEntry['replyTo'];
  deps: SalonAttachmentDeps;
  /** The account whose ledger and blob store keep the file. */
  userId: string;
  /** The file's write to the device (ends before the first upload); null when already kept. */
  kept: Promise<void> | null;
  /**
   * Whether the device keeps this attachment for a restart (its file and ledger entry are written):
   * true once {@link keepForRestart} recorded it, or from the start for one a past page life left.
   */
  persisted: boolean;
  /**
   * True once a prepared file replaced the raw one in memory but the ledger still names the RAW take
   * (the replacement could not be recorded): an upload session of the prepared bytes must not be
   * recorded against that entry, or a resume would offer it to different bytes.
   */
  ledgerStale: boolean;
  /** The id the kept file has in the blob store: the message id, or a fresh one for a prepared reel. */
  blobId: string;
  attempts: number;
  /**
   * The resumable session this attachment's upload opened, in memory and, once recorded, in the
   * ledger entry: the next attempt (a Retry, a reconnect, the next page life) asks the server which
   * parts it holds instead of sending the file again.
   */
  upload?: OutboxResumableUpload;
  /** The furthest byte count any attempt of this page life reported: the bar never goes back. */
  furthest: number;
  /** The running attempt's abort; null while none runs. */
  control: AbortController | null;
}

const attachments = new Map<string, Attachment>();
/** One upload at a time per salon, in tap order: the server dates a row by its arrival. */
const tails = new Map<string, Promise<void>>();
/**
 * Reel takes whose preparation the APP LEAVING THE VIEW stopped (the encoder's `interrupted` fault):
 * kept untouched and prepared again, ONCE, on the edge that brings the app back in view - the DM
 * outbox's rule (`holdForView`), so no member finds a Retry for a stop that was never a failure.
 * In memory: a restart resumes every kept take through the ledger anyway.
 */
const viewHeld = new Set<string>();
/** The one subscription to the view edge, taken while `viewHeld` is not empty. */
let offViewEdge: (() => void) | null = null;

/**
 * Ids of takes {@link keepSalonTakeAtTap} made durable whose attachment is not yet registered: LIVE for
 * the orphan sweep (`livingSalonAttachmentIds`), or a salon opening in that window would take the
 * entry as an orphan of a past life and upload it while the original send uploads it too.
 */
const keptAtTap = new Set<string>();

const owedKey = (messageId: string) => `attachment:${messageId}`;

/**
 * Starts the upload of an attachment whose echo the caller has ALREADY drawn under `messageId`.
 * Returns at once: the row carries every later state.
 */
export function startSalonAttachment(input: {
  /** `signOutGeneration()` read AT THE TAP, before any await. */
  generation: number;
  messageId: string;
  conversationKey: string;
  sentAt: number;
  file: File;
  media: NonNullable<OutboxEntry['media']>;
  /** The reply armed when the file was sent: the attachment goes out as that reply. */
  replyTo?: OutboxEntry['replyTo'];
  deps: SalonAttachmentDeps;
  userId: string;
  /** True for one a past page life left in the ledger: its file and entry are already kept. */
  alreadyKept?: boolean;
  /** The id its kept file has in the blob store, when not the message id (a prepared reel). */
  blobId?: string;
}): void {
  const { alreadyKept, blobId, ...rest } = input;
  const item: Attachment = {
    ...rest,
    kept: null,
    persisted: alreadyKept === true,
    ledgerStale: false,
    blobId: blobId ?? rest.messageId,
    attempts: 0,
    furthest: 0,
    control: null,
    upload: rest.media.upload,
  };
  if (signOutGeneration() !== item.generation) {
    // Signed out between the tap and here (the echo write is an await): nothing of the leaving
    // account may start, and its row goes.
    keptAtTap.delete(item.messageId);
    input.deps.log(
      `[MEDIA] salon attachment ${item.messageId.slice(0, 8)}… not started: signed out since the tap`
    );
    input.deps.withdraw();
    return;
  }
  attachments.set(item.messageId, item);
  keptAtTap.delete(item.messageId);
  setUploadOwner(item.messageId, {
    retry: () => retrySalonAttachment(item.messageId),
    cancel: () => cancelSalonAttachment(item.messageId),
  });
  patchUpload(item.messageId, { phase: 'queued', loaded: 0, total: 0, attempt: 0 });
  item.deps.log(
    `[MEDIA] salon attachment ${item.messageId.slice(0, 8)}… drawn at the tap (${item.file.size} bytes), queued behind its salon's uploads`
  );
  if (!alreadyKept) item.kept = keepForRestart(item);
  enqueue(item);
}

/**
 * Writes the file, then its ledger entry, so a kill from here on leaves both. Never throws: a device
 * that cannot keep it says so and the attachment goes on in memory only - logged at warn, because a
 * fallback is a signal.
 */
async function keepForRestart(item: Attachment): Promise<void> {
  const { deps, messageId, userId } = item;
  let wroteBlob = false;
  try {
    const blobKeyB64 = await keepSalonAttachment(userId, messageId, item.file, entryJson(item));
    wroteBlob = true;
    // The member may have cancelled while the file was written: nothing is left to keep.
    if (attachments.get(messageId) !== item) {
      deps.log(
        `[MEDIA] ${messageId.slice(0, 8)}… cancelled while its file was kept - entry not written`
      );
      return;
    }
    if (!recordLedgerEntry(item, blobKeyB64)) {
      // The device refused the entry: a kill would lose the attachment, so it is NOT kept - the blob
      // is dropped (nothing names it) and the member is told, as for a file that could not be written.
      console.warn(
        `[MEDIA] ${messageId.slice(0, 8)}… NOT kept for a restart: the ledger refused the entry - memory only`
      );
      await dropSalonAttachment(userId, item.blobId);
      deps.notKept(true);
      return;
    }
    item.persisted = true;
    deps.log(`[MEDIA] ${messageId.slice(0, 8)}… file and ledger entry kept: a restart resumes it`);
  } catch (error) {
    const quota = error instanceof OutboxBlobWriteError && error.quota;
    console.warn(
      `[MEDIA] ${messageId.slice(0, 8)}… NOT kept for a restart (quota=${quota}) - memory only: ${String(error)}`
    );
    deps.notKept(quota);
  } finally {
    if (wroteBlob) endSalonAttachmentWrite(userId, messageId);
  }
}

/** What names a kept salon file in the ledger: the fields {@link recordSalonTakeEntry} writes. */
export interface SalonTakeEntryInput {
  userId: string;
  messageId: string;
  conversationKey: string;
  sentAt: number;
  replyTo?: OutboxEntry['replyTo'];
  media: NonNullable<OutboxEntry['media']>;
  /** The blob id when not the message id (a prepared reel). */
  blobId?: string;
}

/** Writes (or rewrites) the ledger entry that names a kept file. False when the device refused it. */
export function recordSalonTakeEntry(input: SalonTakeEntryInput, blobKeyB64: string): boolean {
  return recordUnsentSalonText(input.userId, salonTakeEntryOf(input, blobKeyB64));
}

/** The ledger entry of a kept salon file: ONE shape for the ledger and for the copy kept in the blob store. */
export function salonTakeEntryOf(input: SalonTakeEntryInput, blobKeyB64: string): UnsentSalonText {
  return {
    messageId: input.messageId,
    conversationKey: input.conversationKey,
    text: '',
    sentAt: input.sentAt,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    attachment: {
      media: input.media,
      blobKeyB64,
      ...(input.blobId && input.blobId !== input.messageId ? { blobId: input.blobId } : {}),
    },
  };
}

/** The same entry as JSON, the copy committed with the blob. */
const entryJson = (input: SalonTakeEntryInput) => (blobKeyB64: string) =>
  JSON.stringify(salonTakeEntryOf(input, blobKeyB64));

/**
 * Puts back into the `localStorage` ledger every kept take the blob store still names and the ledger
 * does not: a force-stop inside `localStorage`'s asynchronous commit delay (seconds) loses the ledger
 * write but not the strict IndexedDB transaction that carried the entry with the file (RC-8 step 4,
 * 2027-01-01, Mi 9T: kills at 0.3 s, 0.9 s and 3 s lost the take, 12 s kept it). Run BEFORE the resume
 * takes the orphans. A prepared file (`:p`) wins over the raw take of the same message; a take this page
 * life already owns is left alone. A copy of a take cancelled in the last instants may come back: the
 * server answers a repeat of a client id with the row it holds, so it is never posted twice. Never
 * throws; returns how many entries were restored.
 */
export async function restoreSalonTakesFromBlobStore(
  userId: string,
  log: (line: string) => void
): Promise<number> {
  log('[SALON-UNSENT] restoring kept takes from the blob store');
  let metas: Array<{ id: string; meta: string }>;
  try {
    metas = await readSalonTakeEntries(userId);
  } catch (error) {
    console.warn(`[SALON-UNSENT] kept takes not read from the blob store: ${String(error)}`);
    return 0;
  }
  const owned = new Set(unsentSalonMessageIds(userId));
  const live = new Set(livingSalonAttachmentIds());
  const best = new Map<string, UnsentSalonText>();
  for (const { id, meta } of metas) {
    try {
      const entry = JSON.parse(meta) as UnsentSalonText;
      // The record must describe the blob it sits beside, or it is not ours to restore.
      if (!entry?.messageId || !entry.attachment) continue;
      if ((entry.attachment.blobId ?? entry.messageId) !== id) continue;
      if (owned.has(entry.messageId) || live.has(entry.messageId)) continue;
      const seen = best.get(entry.messageId);
      if (!seen || entry.attachment.blobId) best.set(entry.messageId, entry);
    } catch (error) {
      console.warn(
        `[SALON-UNSENT] a kept take record of ${id.slice(0, 8)}... is unreadable: ${String(error)}`
      );
    }
  }
  let restored = 0;
  for (const entry of best.values()) {
    if (recordUnsentSalonText(userId, entry)) {
      restored += 1;
      console.warn(
        `[SALON-UNSENT] take ${entry.messageId.slice(0, 8)}... was missing from the ledger (lost to a kill) - restored from the blob store`
      );
    }
  }
  log(`[SALON-UNSENT] ${restored} kept take(s) restored from the blob store`);
  return restored;
}

/** Writes (or rewrites) the ledger entry that names the kept file, for the item as it stands now. */
function recordLedgerEntry(item: Attachment, blobKeyB64: string): boolean {
  return recordSalonTakeEntry(item, blobKeyB64);
}

/**
 * THE DURABLE POINT OF A TAKE SENT TO A SALON (RC-8 step 4, 2027-01-01): the file is written to the
 * blob store, then its ledger entry, and ONLY THEN does the caller read a poster, draw a bubble or
 * play the send tone. Before this the keep was a fire-and-forget promise started AFTER the echo and
 * the ThumbHash, so a kill a few hundred milliseconds after the tap lost the take. Resolves with the
 * blob key when the take is durable (hand the attachment to {@link startSalonAttachment} with
 * `alreadyKept`), or `null` when the device refused it (logged at warn: `startSalonAttachment`
 * without `alreadyKept` then tries once more and tells the member). Never throws.
 */
export async function keepSalonTakeAtTap(
  input: SalonTakeEntryInput & { file: File; log: (line: string) => void }
): Promise<string | null> {
  const { userId, messageId, log } = input;
  log(`[MEDIA] salon take ${messageId.slice(0, 8)}... keeping its file before anything else`);
  let wroteBlob = false;
  try {
    const blobKeyB64 = await keepSalonAttachment(userId, messageId, input.file, entryJson(input));
    wroteBlob = true;
    if (!recordSalonTakeEntry(input, blobKeyB64)) {
      console.warn(
        `[MEDIA] ${messageId.slice(0, 8)}... take NOT kept: the ledger refused the entry`
      );
      await dropSalonAttachment(userId, messageId);
      return null;
    }
    keptAtTap.add(messageId);
    log(`[MEDIA] ${messageId.slice(0, 8)}... salon take file and ledger entry kept at the tap`);
    return blobKeyB64;
  } catch (error) {
    console.warn(
      `[MEDIA] ${messageId.slice(0, 8)}... salon take NOT kept at the tap: ${String(error)}`
    );
    return null;
  } finally {
    if (wroteBlob) endSalonAttachmentWrite(userId, messageId);
  }
}

/** Chains one attempt behind the salon's previous upload. */
function enqueue(item: Attachment): void {
  const previous = tails.get(item.conversationKey) ?? Promise.resolve();
  const next = previous.then(() => runAttempt(item.messageId));
  tails.set(item.conversationKey, next);
  void next.finally(() => {
    if (tails.get(item.conversationKey) === next) tails.delete(item.conversationKey);
  });
}

/** The ids of the attachments this page life still owns (before their POST): not orphans of a past one. */
export function livingSalonAttachmentIds(): string[] {
  return [...attachments.keys(), ...keptAtTap];
}

/** Whether a take kept at the tap is still owned by its tapping send (not yet registered or abandoned). */
export function isSalonTakeKeptAtTap(messageId: string): boolean {
  return keptAtTap.has(messageId);
}

/**
 * Gives up a take kept at the tap that never reached {@link startSalonAttachment} (its echo failed, or
 * the account signed out): its entry and file go, so the next salon opening never sends what the
 * member never saw. Never throws.
 */
export async function abandonSalonTake(
  userId: string,
  messageId: string,
  why: string,
  log: (line: string) => void
): Promise<void> {
  log(`[MEDIA] salon take ${messageId.slice(0, 8)}... abandoned before it started: ${why}`);
  keptAtTap.delete(messageId);
  clearUnsentSalonText(userId, messageId);
  try {
    await dropSalonAttachment(userId, messageId);
  } catch (error) {
    console.warn(
      `[MEDIA] ${messageId.slice(0, 8)}... abandoned take's file not dropped (the boot sweep will): ${String(error)}`
    );
  }
}

/** Whether `messageId` is an attachment this module still owns (before its POST). */
export function isSalonAttachmentPending(messageId: string): boolean {
  return attachments.has(messageId);
}

/** The row's Retry: a new attempt now, unless one is running. */
export function retrySalonAttachment(messageId: string): void {
  const item = attachments.get(messageId);
  if (!item) {
    console.debug(`[MEDIA] retry of salon attachment ${messageId.slice(0, 8)}…: none registered`);
    return;
  }
  if (item.control) {
    item.deps.log(`[MEDIA] retry of ${messageId.slice(0, 8)}… ignored: an attempt is running`);
    return;
  }
  // A Retry during the hold prepares now: the next in-view edge must not prepare it a second time.
  releaseHeld(messageId);
  forgetOwedSalonWrite(owedKey(messageId));
  item.deps.log(`[MEDIA] salon attachment ${messageId.slice(0, 8)}… retried by its author`);
  patchUpload(messageId, { phase: 'queued', loaded: item.furthest, total: 0 });
  enqueue(item);
}

/** The row's cancel: the transfer is aborted, nothing is sent, the row goes. */
export function cancelSalonAttachment(messageId: string): void {
  const item = attachments.get(messageId);
  if (!item) return;
  item.deps.log(`[MEDIA] salon attachment ${messageId.slice(0, 8)}… cancelled by its author`);
  forget(item);
  // Nothing of it is owed any more: its entry and its kept file go.
  clearUnsentSalonText(item.userId, messageId);
  releaseSession(item, item.upload, 'the member cancelled the attachment');
  item.control?.abort('cancel');
  item.deps.withdraw();
}

/** Forgets every attachment of the session that ended: aborted, rows withdrawn, nothing sent. */
export function forgetSalonAttachments(): void {
  if (attachments.size > 0) {
    console.log(`[MEDIA] signed out: ${attachments.size} salon attachment(s) abandoned unsent`);
  }
  // A Map visits each entry once even as `forget` deletes it.
  for (const item of attachments.values()) {
    forget(item);
    item.control?.abort('cancel');
    item.deps.withdraw();
  }
  tails.clear();
  keptAtTap.clear();
  viewHeld.clear();
  offViewEdge?.();
  offViewEdge = null;
}

/**
 * Gives a session nobody will finish back to the server (its staged parts and its slot among the
 * owner's open ones), durably. A no-op for a one-request upload, which opened none.
 */
function releaseSession(
  item: Attachment,
  state: OutboxResumableUpload | undefined,
  why: string
): void {
  if (!state?.uploadId) return;
  item.deps.log(`[MEDIA] ${item.messageId.slice(0, 8)}... releasing upload session: ${why}`);
  void item.deps.release(state.uploadId, why);
}

function forget(item: Attachment): void {
  releaseHeld(item.messageId);
  attachments.delete(item.messageId);
  setUploadOwner(item.messageId, null);
  clearUpload(item.messageId);
  forgetOwedSalonWrite(owedKey(item.messageId));
}

/**
 * True (and the row withdrawn, nothing sent) when the account that tapped has signed out since.
 */
function endedSession(item: Attachment, when: string): boolean {
  if (signOutGeneration() === item.generation) return false;
  if (attachments.get(item.messageId) !== item) return true;
  item.deps.log(`[MEDIA] ${item.messageId.slice(0, 8)}… dropped: signed out ${when}`);
  forget(item);
  item.deps.withdraw();
  return true;
}

/** Takes `messageId` out of the hold; the view subscription ends with the last held take. */
function releaseHeld(messageId: string): void {
  if (!viewHeld.delete(messageId)) return;
  if (viewHeld.size === 0) {
    offViewEdge?.();
    offViewEdge = null;
  }
}

/**
 * A preparation the app leaving the view stopped is not a failure: the row waits ("queued", no Retry
 * to find) and is prepared again when the app is back in view. Already back in view when the stop
 * lands (read late): prepared again at once, behind the attempt that is ending. This is the SAME
 * "hold until `onAppViewChange(true)`, once" as the DM outbox's `holdForView` / `resumeViewHeld`
 * (outbox.ts): a later extraction would share one `createViewHold(onResume)` owning the held set,
 * the single subscription and the once-per-edge release. TERMINATION: the new
 * preparation runs in view, where only another leave of the view can interrupt it again.
 */
function holdForView(item: Attachment): void {
  const id = item.messageId.slice(0, 8);
  patchUpload(item.messageId, { phase: 'queued' });
  if (isAppInView()) {
    item.deps.log(
      `[MEDIA] ${id}… reel preparation was stopped and the app is back in view: preparing it again`
    );
    enqueue(item);
    return;
  }
  item.deps.log(
    `[MEDIA] ${id}… reel preparation stopped as the app left the view: kept, prepared again when it is back`
  );
  viewHeld.add(item.messageId);
  offViewEdge ??= onAppViewChange((inView) => {
    if (inView) resumeViewHeld();
  });
}

/** The app is back in view: every take {@link holdForView} kept is prepared again, once. */
function resumeViewHeld(): void {
  const ids = [...viewHeld];
  viewHeld.clear();
  offViewEdge?.();
  offViewEdge = null;
  if (ids.length === 0) return;
  console.info(`[MEDIA] back in view: preparing ${ids.length} interrupted reel take(s) again`);
  for (const messageId of ids) {
    const item = attachments.get(messageId);
    if (!item) continue;
    enqueue(item);
  }
}

/** Parks the row in `phase`, with its Retry (the bubble's ring offers it). */
function park(item: Attachment, phase: UploadPhase): void {
  patchUpload(item.messageId, { phase });
}

async function runAttempt(messageId: string): Promise<void> {
  const item = attachments.get(messageId);
  // Cancelled (or already sent) while it waited its turn.
  if (!item || item.control) return;
  const { deps } = item;
  const id = messageId.slice(0, 8);
  const control = new AbortController();
  item.control = control;
  try {
    // THE FILE IS ON THE DEVICE BEFORE THE FIRST BYTE LEAVES: a kill during the upload resumes it.
    if (item.kept) await item.kept;
    const gate = await deps.gate();
    if (control.signal.aborted || attachments.get(messageId) !== item) return;
    if (endedSession(item, 'while its salon was loading')) return;
    if (gate.kind === 'refused') {
      if (gate.reason === 'session-ended') {
        // The account that drew this row has left: nothing of it may go out under the next.
        deps.log(`[MEDIA] ${id}… dropped: the session ended while its salon was loading`);
        forget(item);
        deps.withdraw();
        return;
      }
      deps.log(`[MEDIA] ${id}… NOT uploaded: its salon cannot be loaded (reason=${gate.reason})`);
      park(item, 'error');
      deps.refused(deps.describe({ kind: 'gate', reason: gate.reason }));
      return;
    }
    item.attempts += 1;
    patchUpload(messageId, {
      phase: 'preparing',
      loaded: item.furthest,
      total: 0,
      attempt: item.attempts,
    });
    // A RAW CHAT-REEL TAKE IS ENCODED BEFORE ITS FIRST BYTE LEAVES (the DM outbox's own step).
    if (item.media.prepare === 'chat-reel' && !(await prepareReelStep(item, control))) return;
    let ref: MediaRef;
    try {
      ref = await deps.upload(
        item.file,
        {
          signal: control.signal,
          onProgress: ({ loaded, total }) => {
            // A late event of an abandoned transfer must not redraw a view `forget` removed.
            if (control.signal.aborted) return;
            // A resumed attempt starts from what the server holds: a restart is a pause of the
            // bar, never a step back. A one-shot upload keeps nothing, so its figure is the attempt's.
            if (item.upload?.uploadId) item.furthest = Math.max(item.furthest, loaded);
            patchUpload(messageId, {
              phase: 'uploading',
              loaded: item.upload?.uploadId ? item.furthest : loaded,
              total,
            });
          },
        },
        {
          state: item.upload,
          persist: (state) => persistSession(item, state),
        }
      );
    } catch (error) {
      if (error instanceof UploadAbortedError || control.signal.aborted) {
        deps.log(`[MEDIA] ${id}… upload aborted (${String(control.signal.reason ?? 'cancel')})`);
        return;
      }
      settleUploadFailure(item, error);
      return;
    }
    if (endedSession(item, 'during its upload')) return;
    if (attachments.get(messageId) !== item) {
      // Cancelled as the last byte landed: the blob is the server's to expire, nothing is sent.
      deps.log(`[MEDIA] ${id}… uploaded after its cancel - not sent`);
      return;
    }
    const prepared = buildMediaMessage(
      { id: messageId, sentAt: item.sentAt },
      item.media,
      {
        mediaId: ref.mediaId,
        key: ref.key,
        iv: ref.iv,
        ...(ref.encoding ? { encoding: ref.encoding } : {}),
      },
      item.replyTo
    );
    // From here the salon send machinery owns the row (its Retry and Discard): this module lets go
    // BEFORE the swap, so the bubble never offers two retries for one message.
    forget(item);
    deps.showContent(prepared.content);
    deps.log(`[MEDIA] ${id}… uploaded as ${ref.mediaId.slice(0, 8)}…, handed to the salon send`);
    // A REEL DECLARES ITS FILE beside the ciphertext, so a salon moderator's delete can purge it.
    const refusal = await deps.deliver(
      prepared.proto,
      item.media.intent === 'reel-message' ? ref.mediaId : undefined
    );
    if (refusal) deps.refused(refusal);
  } catch (error) {
    // Nothing above is expected to throw past its own catch: a throw here is a defect, said loudly,
    // and the row keeps its Retry rather than spinning for ever.
    console.error(`[MEDIA] ${id}… salon attachment attempt threw unexpectedly:`, error);
    if (attachments.get(messageId) === item) park(item, 'error');
  } finally {
    item.control = null;
  }
}

/**
 * Encodes the raw take of a reel attachment (`media.prepare === 'chat-reel'`) at the chat profile,
 * then keeps the PREPARED file in place of the raw one, so a kill after this point resumes from the
 * file that will be uploaded (an upload session opened for it names its bytes, which a second encode
 * would not reproduce). A kill DURING the encode resumes from the raw take and encodes it again.
 * Resolves true when the attachment may upload; false when it parked, was cancelled or ended.
 */
async function prepareReelStep(item: Attachment, control: AbortController): Promise<boolean> {
  const { deps, messageId } = item;
  const id = messageId.slice(0, 8);
  if (!deps.prepareReel) {
    // A fallback is a signal, never a path: a raw take is never uploaded as if it were prepared.
    console.error(
      `[MEDIA] ${id}… a raw reel take has no preparer here - parked, never uploaded raw`
    );
    park(item, 'error');
    deps.refused(
      deps.describe({ kind: 'upload', status: null, error: new Error('no reel preparer') })
    );
    return false;
  }
  deps.log(`[MEDIA] ${id}… its raw reel take (${item.file.size} bytes) is prepared first`);
  patchUpload(messageId, { phase: 'preparing', prepared: 0 });
  let prepared: PreparedSalonReel;
  try {
    prepared = await deps.prepareReel(item.file, {
      signal: control.signal,
      onProgress: (fraction) => {
        if (control.signal.aborted) return;
        patchUpload(messageId, { phase: 'preparing', prepared: fraction });
      },
    });
  } catch (error) {
    if (control.signal.aborted) {
      deps.log(
        `[MEDIA] ${id}… reel preparation aborted (${String(control.signal.reason ?? 'cancel')})`
      );
      return false;
    }
    if (error instanceof UploadAbortedError) {
      // Not this attempt's own cancel (a shared encode stopped under it): the row must not stay
      // 'preparing' for ever, so it parks and its Retry prepares again.
      console.warn(`[MEDIA] ${id}… the shared reel encode was stopped under this attempt - parked`);
      deps.log(
        `[MEDIA] ${id}… reel preparation stopped by another attempt - a Retry prepares it again`
      );
      park(item, 'stalled');
      return false;
    }
    if (error instanceof OutboxPrepareRefusedError) {
      deps.log(`[MEDIA] ${id}… reel take refused for good by its preparer: ${error.notice}`);
      park(item, 'error');
      deps.refused(error.notice);
      return false;
    }
    if (error instanceof OutboxPrepareInterruptedError) {
      holdForView(item);
      return false;
    }
    console.error(`[MEDIA] ${id}… reel preparation failed:`, error);
    deps.log(`[MEDIA] ${id}… reel preparation failed: ${String(error)}`);
    park(item, 'error');
    deps.refused(deps.describe({ kind: 'upload', status: null, error }));
    return false;
  }
  if (endedSession(item, 'during its reel preparation')) return false;
  if (attachments.get(messageId) !== item) {
    deps.log(`[MEDIA] ${id}… cancelled as its reel preparation ended - nothing is kept or sent`);
    return false;
  }
  const rest = { ...item.media };
  delete rest.prepare;
  item.file = prepared.file;
  item.media = {
    ...rest,
    mimeType: prepared.file.type,
    size: prepared.file.size,
    fileName: prepared.file.name,
    ...(prepared.width ? { width: prepared.width } : {}),
    ...(prepared.height ? { height: prepared.height } : {}),
    durationMs: prepared.durationMs,
    ...(prepared.loudness ? { loudness: prepared.loudness } : {}),
  };
  deps.log(`[MEDIA] ${id}… reel prepared: ${prepared.file.size} bytes, ${prepared.durationMs} ms`);
  if (item.persisted) await replaceKeptFile(item);
  return attachments.get(messageId) === item;
}

/**
 * Replaces the kept RAW file and its ledger entry by the prepared ones. The prepared bytes go under
 * a FRESH blob id, the ledger entry is rewritten to point at it, and only then is the raw blob
 * dropped: at every instant the entry on disk names a blob that exists and holds the key it was
 * written with (a kill or a failed write between the steps leaves the raw take and its old entry
 * intact, prepared again after a restart). Never throws; a failure is logged at warn because it is a
 * fallback and a signal.
 */
async function replaceKeptFile(item: Attachment): Promise<void> {
  const { deps, messageId, userId } = item;
  const rawId = item.blobId;
  const preparedId = `${messageId}:p`;
  let wroteBlob = false;
  try {
    const blobKeyB64 = await keepSalonAttachment(
      userId,
      preparedId,
      item.file,
      entryJson({ ...item, blobId: preparedId })
    );
    wroteBlob = true;
    if (attachments.get(messageId) !== item) {
      deps.log(
        `[MEDIA] ${messageId.slice(0, 8)}… cancelled while its prepared file was kept - dropping that blob`
      );
      await dropSalonAttachment(userId, preparedId);
      return;
    }
    item.blobId = preparedId;
    // The ledger reports a refused write (it never throws): only a written entry may release the
    // raw blob, else the old entry would be left naming a blob we deleted.
    if (!recordLedgerEntry(item, blobKeyB64)) {
      item.blobId = rawId;
      await dropSalonAttachment(userId, preparedId);
      throw new Error('the ledger refused the entry');
    }
    deps.log(
      `[MEDIA] ${messageId.slice(0, 8)}… prepared file and ledger entry kept in place of the raw take`
    );
    if (rawId !== preparedId) await dropSalonAttachment(userId, rawId);
  } catch (error) {
    item.ledgerStale = true;
    console.warn(
      `[MEDIA] ${messageId.slice(0, 8)}… the prepared file was NOT recorded - the raw take and its entry are untouched and it is prepared again after a restart: ${String(error)}`
    );
  } finally {
    if (wroteBlob) endSalonAttachmentWrite(userId, preparedId);
  }
}

/**
 * Records the session an upload opened, BEFORE its first part leaves (the upload awaits this): in
 * memory for a Retry, and in the ledger entry for a kill. A session opened for an attachment the
 * member cancelled meanwhile is released at once: nobody will finish it.
 */
async function persistSession(item: Attachment, state: OutboxResumableUpload): Promise<void> {
  if (attachments.get(item.messageId) !== item) {
    releaseSession(item, state, 'the attachment was cancelled while its session opened');
    return;
  }
  item.upload = state;
  if (item.kept) await item.kept;
  if (item.ledgerStale) {
    console.warn(
      `[MEDIA] ${item.messageId.slice(0, 8)}… upload session kept in memory only: the ledger still names the raw take`
    );
    return;
  }
  recordSalonAttachmentUpload(item.userId, item.messageId, state);
}

/**
 * An upload that did not complete, classified at its throw:
 * - the session ended (`SessionExpiredError`): the row goes, nothing is sent - the sign-out follows;
 * - the body was DELIVERED and the server did not answer in time (`UploadAnswerTimeoutError`): it may
 *   have stored the file, so this is not a stall - `unanswered`, and a Retry uploads it again;
 * - no answer at all while offline: `waiting`, owed to the reconnect; while online: `stalled`;
 * - an ANSWER - a status - is `refused`, the server's reason on the banner;
 * - anything else is a local `error`.
 */
function settleUploadFailure(item: Attachment, error: unknown): void {
  const { deps, messageId } = item;
  const id = messageId.slice(0, 8);
  if (error instanceof SessionExpiredError) {
    deps.log(`[MEDIA] ${id}… dropped: the session expired during its upload`);
    forget(item);
    deps.withdraw();
    return;
  }
  if (error instanceof UploadAnswerTimeoutError) {
    deps.log(
      `[MEDIA] ${id}… the body was delivered but the server did not answer in time - a Retry uploads it again: ${String(error)}`
    );
    park(item, 'unanswered');
    return;
  }
  const status = refusalStatus(error);
  const noAnswer =
    status === null &&
    (error instanceof UploadNetworkError ||
      error instanceof UploadStalledError ||
      isTransportFailure(error));
  if (noAnswer && deps.isOffline()) {
    deps.log(
      `[MEDIA] ${id}… no answer and the device is offline - uploaded again on the reconnect`
    );
    park(item, 'waiting');
    oweSalonWrite(owedKey(messageId), async () => {
      if (!attachments.has(messageId)) return;
      patchUpload(messageId, { phase: 'queued', loaded: item.furthest, total: 0 });
      enqueue(item);
    });
    return;
  }
  if (noAnswer) {
    deps.log(`[MEDIA] ${id}… the upload got no answer with the link up: ${String(error)}`);
    park(item, 'stalled');
    return;
  }
  if (status !== null) {
    deps.log(`[MEDIA] ${id}… upload refused (status=${status}): ${String(error)}`);
    park(item, 'refused');
    deps.refused(deps.describe({ kind: 'upload', status, error }));
    return;
  }
  console.error(`[MEDIA] ${id}… upload failed on this device:`, error);
  deps.log(`[MEDIA] ${id}… upload failed on this device: ${String(error)}`);
  park(item, 'error');
  deps.refused(deps.describe({ kind: 'upload', status: null, error }));
}
