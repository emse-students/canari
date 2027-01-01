/**
 * Puts back into the `localStorage` salon ledger every kept take the blob store still names and the
 * ledger does not: a force-stop inside `localStorage`'s asynchronous commit delay (seconds) loses the
 * ledger write but not the strict IndexedDB transaction that carried the entry with the file (RC-8
 * step 4, 2027-01-01, Mi 9T: kills at 0.3 s, 0.9 s and 3 s lost the take, 12 s kept it).
 *
 * IT MUST RUN BEFORE TWO READERS: the resume that takes the orphans, and the orphan blob sweep
 * (`registerOutbox`, on any route), which would delete a take the ledger does not name.
 */
import { isSalonAttachmentWriting, readSalonTakeEntries } from './salonAttachmentBlob';
import {
  giveUpUnsentSalonMessage,
  recordUnsentSalonText,
  unsentSalonEntries,
  wasSalonEntryCleared,
  type UnsentSalonText,
} from './salonUnsent';

/** One run per account and page life: only a PAST life can have lost a ledger write. */
const runs = new Map<string, Promise<number | null>>();

/** A sign-out: the next session of this page looks again. */
export function forgetSalonTakeRestore(): void {
  runs.clear();
}

/**
 * Resolves with the number of entries restored, or `null` when it could not be established (store
 * unreadable, ledger refusing a write): the caller must then delete no blob, and a later call tries
 * again. Never rejects.
 */
export function restoreSalonTakesFromBlobStore(
  userId: string,
  log: (line: string) => void
): Promise<number | null> {
  let run = runs.get(userId);
  if (!run) {
    run = restore(userId, log).then((restored) => {
      if (restored === null) runs.delete(userId);
      return restored;
    });
    runs.set(userId, run);
  }
  return run;
}

async function restore(userId: string, log: (line: string) => void): Promise<number | null> {
  let records: Array<{ id: string; meta: string }>;
  try {
    records = await readSalonTakeEntries(userId);
  } catch (error) {
    console.warn(`[SALON-UNSENT] kept takes not read from the blob store: ${String(error)}`);
    return null;
  }
  const stored = new Set(records.map((r) => r.id));
  // One entry per message; the PREPARED file (it names a `blobId`) wins over its raw take.
  const best = new Map<string, UnsentSalonText>();
  // A message GIVEN UP is never resumed: its records go, and its ledger entry with them (the kill may
  // have lost that removal too).
  const cancelled = new Set<string>();
  for (const { meta } of records) {
    try {
      const entry = JSON.parse(meta) as UnsentSalonText & { cancelled?: boolean };
      if (entry?.cancelled && entry.messageId) cancelled.add(entry.messageId);
    } catch {
      // Reported by the loop below, which reads the same record.
      console.debug('[SALON-UNSENT] unreadable record while looking for cancelled takes');
    }
  }
  // Giving it up also makes the loop below skip it (`wasSalonEntryCleared`).
  for (const messageId of cancelled) {
    log(`[SALON-UNSENT] take ${messageId.slice(0, 8)}... was cancelled: dropped, not resumed`);
    giveUpUnsentSalonMessage(userId, messageId);
  }
  for (const { id, meta } of records) {
    try {
      const entry = JSON.parse(meta) as UnsentSalonText;
      // The record must describe the blob it sits beside, or it is not ours to restore.
      if (!entry?.messageId || !entry.attachment) continue;
      if ((entry.attachment.blobId ?? entry.messageId) !== id) continue;
      // Still being kept, or forgotten while its file's delete is in flight: not lost.
      if (isSalonAttachmentWriting(userId, id) || wasSalonEntryCleared(entry.messageId)) continue;
      if (!best.has(entry.messageId) || entry.attachment.blobId) best.set(entry.messageId, entry);
    } catch (error) {
      console.warn(
        `[SALON-UNSENT] a kept take record of ${id.slice(0, 8)}... is unreadable: ${String(error)}`
      );
    }
  }
  const ledger = new Map(unsentSalonEntries(userId).map((e) => [e.messageId, e]));
  let restored = 0;
  let refused = false;
  for (const entry of best.values()) {
    const held = ledger.get(entry.messageId);
    // An entry still naming a raw take whose file is gone lost its rewrite to the prepared one.
    const lostRewrite =
      !!held?.attachment &&
      !held.attachment.blobId &&
      !!entry.attachment?.blobId &&
      !stored.has(held.messageId);
    if (held && !lostRewrite) continue;
    if (recordUnsentSalonText(userId, entry)) {
      restored += 1;
      console.warn(
        `[SALON-UNSENT] take ${entry.messageId.slice(0, 8)}... was missing from the ledger (lost to a kill) - restored from the blob store`
      );
    } else {
      refused = true;
    }
  }
  if (restored > 0) log(`[SALON-UNSENT] ${restored} kept take(s) restored from the blob store`);
  return refused ? null : restored;
}
