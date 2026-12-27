/**
 * THE DEVICE COPY OF THE NEW-POST COMPOSER'S MEDIA (offline entry, 1.12.6): the photos, videos and
 * documents a member picked before pressing "Publier" live HERE as well as in memory
 * (`holdPostComposerMedia`), so a killed app or a reload brings them back with the text draft -
 * `docs/wiki/offline.md`.
 *
 * ONE DATABASE PER ACCOUNT, `CanariDBComposerMedia_<userId>` (the `CanariDB` prefix is what the
 * device wipe enumerates), holding ONE record: the whole list as last picked, replaced in one
 * transaction, so a reader never sees half of a list. It is deleted with the account
 * (`accountIndexedDbNames`) and at sign-out ({@link eraseComposerMedia}), and every operation is
 * refused once its account is no longer the one signed in, so a write in flight at sign-out cannot
 * recreate what the erase removed.
 *
 * NOT SEALED BY THE DEVICE KEY, for the reason the publish queue's media are not: the composer draft
 * is in the clear in `localStorage` already, and these are files the member chose to publish.
 *
 * BOUNDED BY A SIZE, NOT BY A CLOCK. A list above {@link COMPOSER_MEDIA_MAX_BYTES} is not copied (a
 * 90 s video would be read whole into memory and doubled on the disk of a phone); it stays held in
 * memory as before and the refusal is logged. Never rejects: every failure is logged and the memory
 * copy still serves.
 */
import { IdbConnection } from '$lib/db/idbConnection';
import { idbCommitted, idbRequest } from '$lib/db/outboxBlob';
import { getSavedUserId } from '$lib/stores/user';
import { deleteIndexedDbByName } from '$lib/utils/indexedDbDelete';
import { appendLog } from '$lib/utils/sessionLog';

const DB_PREFIX = 'CanariDBComposerMedia_';
const DB_VERSION = 1;
const MEDIA = 'media';
const CURRENT = 'current';

/** The largest list (sum of the file sizes) copied to the device; above it only memory holds it. */
export const COMPOSER_MEDIA_MAX_BYTES = 100 * 1024 * 1024;

/** The composer media database of `userId` - also what the account wipe deletes. */
export function composerMediaDbName(userId: string): string {
  return DB_PREFIX + userId;
}

/** One stored file: its bytes and what makes it the same `File` again. */
interface StoredFile {
  bytes: ArrayBuffer;
  name: string;
  type: string;
  lastModified: number;
}

const connections = new Map<string, IdbConnection>();

function connectionOf(userId: string): IdbConnection {
  let connection = connections.get(userId);
  if (connection) return connection;
  connection = new IdbConnection({
    name: composerMediaDbName(userId),
    version: DB_VERSION,
    upgrade: (db) => {
      if (!db.objectStoreNames.contains(MEDIA)) db.createObjectStore(MEDIA);
    },
    // A `deleteDatabase` (sign-out, the wipe) asks every connection to go: this one does and ENDS,
    // so no later call re-creates the erased database.
    onVersionChange: (event) => {
      if (event.newVersion !== null) return 'close';
      appendLog('[COMPOSER-MEDIA] store closed: the database is being deleted');
      connections.delete(userId);
      return 'end';
    },
  });
  connections.set(userId, connection);
  return connection;
}

/** Whether `userId` is the account signed in now: nothing is read or written for another. */
function signedIn(userId: string): boolean {
  return getSavedUserId() === userId;
}

/**
 * Replaces the device copy with `files` (an empty list deletes it). Never rejects.
 *
 * @returns what happened, for the caller's log and the tests: `saved`, `cleared`, `too-large`,
 *   `account-gone` (not the signed-in account) or `failed` (logged).
 */
export async function saveComposerMedia(
  userId: string,
  files: readonly File[]
): Promise<'saved' | 'cleared' | 'too-large' | 'account-gone' | 'failed'> {
  const tag = userId.slice(0, 8);
  if (typeof indexedDB === 'undefined') return 'failed';
  if (!signedIn(userId)) {
    console.log(
      `[COMPOSER-MEDIA] save for ${tag}: that account is not signed in - nothing written`
    );
    return 'account-gone';
  }
  try {
    const size = files.reduce((sum, f) => sum + f.size, 0);
    if (size > COMPOSER_MEDIA_MAX_BYTES) {
      // A stale smaller copy would restore a list the member no longer has: the copy goes too.
      console.warn(
        `[COMPOSER-MEDIA] ${files.length} media (${size} bytes) exceed the device copy's bound - held in memory only`
      );
      await writeRecord(userId, []);
      return 'too-large';
    }
    await writeRecord(userId, files);
    return files.length === 0 ? 'cleared' : 'saved';
  } catch (e) {
    console.warn(`[COMPOSER-MEDIA] save for ${tag} failed - the memory copy still serves`, e);
    return 'failed';
  }
}

async function writeRecord(userId: string, files: readonly File[]): Promise<void> {
  // The bytes are read BEFORE the transaction opens: it commits on its own at the first other wait.
  const stored: StoredFile[] = await Promise.all(
    files.map(async (f) => ({
      bytes: await f.arrayBuffer(),
      name: f.name,
      type: f.type,
      lastModified: f.lastModified,
    }))
  );
  const tx = await connectionOf(userId).transaction(MEDIA, 'readwrite');
  const done = idbCommitted(tx);
  if (stored.length === 0) tx.objectStore(MEDIA).delete(CURRENT);
  else tx.objectStore(MEDIA).put(stored, CURRENT);
  await done;
}

/** The files the device copy holds for `userId`, or an empty list (nothing stored, or a failure, logged). */
export async function loadComposerMedia(userId: string): Promise<File[]> {
  const tag = userId.slice(0, 8);
  if (typeof indexedDB === 'undefined' || !signedIn(userId)) return [];
  try {
    const tx = await connectionOf(userId).transaction(MEDIA, 'readonly');
    const row = (await idbRequest(tx.objectStore(MEDIA).get(CURRENT))) as StoredFile[] | undefined;
    if (!Array.isArray(row)) return [];
    return row.map(
      (s) => new File([s.bytes], s.name, { type: s.type, lastModified: s.lastModified })
    );
  } catch (e) {
    console.warn(`[COMPOSER-MEDIA] load for ${tag} failed - the composer opens without them`, e);
    return [];
  }
}

/** Deletes the whole database of `userId` (sign-out). Never rejects. */
export async function eraseComposerMedia(userId: string | null, why: string): Promise<void> {
  if (!userId) return;
  connections.delete(userId);
  if (typeof indexedDB === 'undefined') return;
  const deleted = await deleteIndexedDbByName(composerMediaDbName(userId), 'COMPOSER-MEDIA');
  console.log(`[COMPOSER-MEDIA] copy of ${userId.slice(0, 8)} erased (${why}): ${deleted}`);
}
