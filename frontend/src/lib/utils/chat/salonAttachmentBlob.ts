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
  file: File,
  /** Builds the ledger entry JSON from the key: committed WITH the blob, durably (see `OutboxBlobStore.put`). */
  entryFor?: (blobKeyB64: string) => string
): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length === 0) throw new Error(`salon attachment ${messageId} read empty`);
  const store = new OutboxBlobStore(userId);
  // THE WRITE WINDOW STAYS OPEN until the caller has recorded the ledger entry
  // ({@link endSalonAttachmentWrite}): the sweep reads it by state (the store's shared set), and the
  // grace is only its second line. A failed write closes it here.
  store.beginWrite(messageId);
  try {
    return await store.put(messageId, bytes, entryFor ? { metaFor: entryFor } : {});
  } catch (e) {
    store.endWrite(messageId);
    throw e;
  } finally {
    await store.close();
  }
}

/** Closes the write window {@link keepSalonAttachment} opened: its ledger entry is written (or gave up). */
export function endSalonAttachmentWrite(userId: string, messageId: string): void {
  new OutboxBlobStore(userId).endWrite(messageId);
}

/** Whether the bytes of `blobId` are written but their ledger entry is not yet (this document). */
export function isSalonAttachmentWriting(userId: string, blobId: string): boolean {
  return new OutboxBlobStore(userId).isWriting(blobId);
}

/**
 * The ledger entries written WITH their blobs (strict durability), as JSON, by blob id. What the
 * `localStorage` ledger lost to a kill inside its commit delay is read back from here.
 */
export async function readSalonTakeEntries(
  userId: string
): Promise<Array<{ id: string; meta: string }>> {
  const store = new OutboxBlobStore(userId);
  try {
    return await store.listMeta();
  } finally {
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

/**
 * Deletes a file the member GAVE UP (cancel, discard, sign-out during its write). Its record is first
 * marked `cancelled`, durably: if the delete then fails, or a kill lands before it, a restore deletes
 * the record and never sends it. The server holds no row for such a take, so nothing else would.
 */
export async function cancelKeptSalonFile(userId: string, blobId: string): Promise<void> {
  const store = new OutboxBlobStore(userId);
  try {
    await store.updateMeta(blobId, (meta) =>
      JSON.stringify({ ...(JSON.parse(meta) as object), cancelled: true })
    );
  } catch (error) {
    console.error(
      `[SALON-UNSENT] ${blobId.slice(0, 8)}... NOT marked cancelled - a failed delete would let it be sent: ${String(error)}`
    );
  } finally {
    await store.close();
  }
  await dropSalonAttachment(userId, blobId);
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
