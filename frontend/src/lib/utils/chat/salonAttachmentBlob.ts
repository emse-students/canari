/**
 * THE FILE OF A SALON ATTACHMENT, KEPT ON THE DEVICE UNTIL THE SERVER HAS THE MESSAGE (2026-11-30).
 *
 * A salon attachment used to live in the page's `File` alone, so a kill or a reload lost the row and
 * the file together. It now reuses what the DM outbox already built - the encrypted blob store
 * (`CanariDBOutbox_<userId>`, `db/outboxBlob.ts`) - and the salon unsent ledger (`salonUnsent.ts`)
 * that names the entry: no second outbox. The bytes go in under the MESSAGE ID, AES-256-GCM under a
 * random key; the key sits in the ledger entry, which is also where the account's unsent salon
 * TEXT already sits in the clear, so the ledger is the one thing guarding both and the account
 * deletion sweeps both.
 *
 * ORDER (the blob store's own rule): blob FIRST, entry SECOND. A blob with no entry is garbage the
 * boot sweep removes; an entry whose blob is gone is a typed failure ({@link OutboxBlobMissingError})
 * the resume reports and drops. The sweep treats every id the ledger names as owned
 * (`heldSalonAttachmentIds`).
 *
 * One store connection per call, closed after: a long-lived handle would outlive an account deletion
 * that deletes the database underneath it.
 */
import { OutboxBlobStore, deleteOutboxBlobQuietly } from '$lib/db/outboxBlob';

/**
 * Encrypts and commits the bytes of `file` under `messageId`; resolves with the key the ledger entry
 * must keep. Rejects with `OutboxBlobWriteError` (`quota` set when the device is out of space).
 */
export async function keepSalonAttachment(
  userId: string,
  messageId: string,
  file: File
): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length === 0) throw new Error(`salon attachment ${messageId} read empty`);
  const store = new OutboxBlobStore(userId);
  try {
    store.beginWrite(messageId);
    return await store.put(messageId, bytes);
  } finally {
    store.endWrite(messageId);
    await store.close();
  }
}

/** The kept file of `messageId`, rebuilt as the `File` the upload takes. */
export async function readSalonAttachment(
  userId: string,
  messageId: string,
  keyB64: string,
  meta: { fileName?: string; mimeType: string }
): Promise<File> {
  const store = new OutboxBlobStore(userId);
  try {
    const bytes = await store.get(messageId, keyB64);
    return new File([bytes as BlobPart], meta.fileName || 'attachment', { type: meta.mimeType });
  } finally {
    await store.close();
  }
}

/** Deletes the kept file of `messageId`; a failure is logged and left to the boot sweep. */
export async function dropSalonAttachment(userId: string, messageId: string): Promise<void> {
  const store = new OutboxBlobStore(userId);
  try {
    await deleteOutboxBlobQuietly(store, messageId);
  } finally {
    await store.close();
  }
}
