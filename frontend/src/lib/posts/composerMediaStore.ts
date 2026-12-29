/**
 * THE DEVICE COPY OF THE NEW-POST COMPOSER'S MEDIA (offline entry, 1.12.6): the photos, videos and
 * documents a member picked before pressing "Publier" live HERE as well as in memory
 * (`holdPostComposerMedia`), so a killed app or a reload brings them back with the text draft -
 * `docs/wiki/offline.md`.
 *
 * ONE DATABASE PER ACCOUNT, `CanariDBComposerMedia_<userId>` (the `CanariDB` prefix is what the
 * device wipe enumerates), holding ONE record: the whole list as last picked, replaced in one
 * transaction, so a reader never sees half of a list. It is deleted with the account
 * (`accountIndexedDbNames`) and at sign-out ({@link eraseComposerMedia}).
 *
 * A SAVE IN FLIGHT AT SIGN-OUT CANNOT BRING THE DATABASE BACK. Every erase bumps a per-account
 * ERASE GENERATION; an operation captures it at its start and re-checks it, with the signed-in
 * account, after the slow part (reading the bytes) and again once its transaction is open. A
 * generation that moved aborts the transaction, closes the connection and deletes the empty
 * database that the open itself created, so no record and no database outlive the erase.
 *
 * TWO TABS: the last writer wins (one record, replaced whole). Accepted: it is a best-effort copy
 * of a draft, and the memory list of each tab is still the member's own.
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

/** The record of ONE post's comment picture (`saveCommentPicture`), beside the composer's. */
const commentSlot = (postId: string): string => `comment:${postId}`;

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
  /** A comment picture's prepared size, when it could be read (a GIF's is). */
  dims?: { width: number; height: number };
}

const connections = new Map<string, IdbConnection>();

/** Bumped by every erase of an account: an operation begun under an older value must not write. */
const eraseGeneration = new Map<string, number>();
const generationOf = (userId: string): number => eraseGeneration.get(userId) ?? 0;

/** Logged once per session per reason: a media list changes often, and a line per change is noise. */
const loggedOnce = new Set<string>();
function logOnce(reason: string, line: string, error?: unknown): void {
  if (loggedOnce.has(reason)) return;
  loggedOnce.add(reason);
  console.warn(line, ...(error === undefined ? [] : [error]));
}

/** Thrown inside an operation when its account was erased or signed out under it. */
class ComposerMediaAccountGone extends Error {}

/** Whether this realm has IndexedDB; says so once when it has not (nothing can be copied here). */
function hasIndexedDb(): boolean {
  if (typeof indexedDB !== 'undefined') return true;
  logOnce(
    'no-indexeddb',
    '[COMPOSER-MEDIA] no IndexedDB in this realm - media are held in memory only'
  );
  return false;
}

/**
 * A transaction for an operation begun under `generation`, refused when the account was erased or
 * signed out before it, or while the database opened (the open creates what it does not find: that
 * empty database is deleted again here, so the erase stays true).
 */
async function guardedTransaction(
  userId: string,
  generation: number,
  mode: IDBTransactionMode
): Promise<IDBTransaction> {
  const gone = () => !signedIn(userId) || generationOf(userId) !== generation;
  if (gone()) throw new ComposerMediaAccountGone();
  const connection = connectionOf(userId);
  const tx = await connection.transaction(MEDIA, mode);
  if (!gone()) return tx;
  console.warn(
    `[COMPOSER-MEDIA] ${userId.slice(0, 8)} was erased during an operation - nothing written`
  );
  try {
    tx.abort();
  } catch (e) {
    // Already finished: nothing was written by this operation, which only reads or puts after this.
    console.debug(
      `[COMPOSER-MEDIA] ${userId.slice(0, 8)} abort found the transaction already finished: ${String(e)}`
    );
  }
  if (connections.get(userId) === connection) connections.delete(userId);
  await connection.close();
  await deleteIndexedDbByName(composerMediaDbName(userId), 'COMPOSER-MEDIA');
  throw new ComposerMediaAccountGone();
}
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
 *   `account-gone` (not the signed-in account, or erased meanwhile) or `failed` (logged).
 */
export function saveComposerMedia(
  userId: string,
  files: readonly File[],
  slot: string = CURRENT,
  dims?: { width: number; height: number }
): Promise<'saved' | 'cleared' | 'too-large' | 'account-gone' | 'failed'> {
  // ONE CHAIN PER RECORD: a save reads its bytes before its transaction, so a quick "forget" could
  // otherwise commit before an earlier "put" and be overtaken by it.
  const chainKey = `${userId}|${slot}`;
  // The erase generation is read NOW: a save queued behind another must still refuse after an erase.
  const generation = generationOf(userId);
  const run = (saveChains.get(chainKey) ?? Promise.resolve()).then(() =>
    saveNow(userId, files, slot, generation, dims)
  );
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  saveChains.set(chainKey, tail);
  void tail.then(() => {
    if (saveChains.get(chainKey) === tail) saveChains.delete(chainKey);
  });
  return run;
}

/** The tail of each record's save chain (see {@link saveComposerMedia}). */
const saveChains = new Map<string, Promise<void>>();

async function saveNow(
  userId: string,
  files: readonly File[],
  slot: string,
  generation: number,
  dims?: { width: number; height: number }
): Promise<'saved' | 'cleared' | 'too-large' | 'account-gone' | 'failed'> {
  const tag = userId.slice(0, 8);
  if (!hasIndexedDb()) return 'failed';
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
      await writeRecord(userId, generation, [], slot);
      return 'too-large';
    }
    await writeRecord(userId, generation, files, slot, dims);
    return files.length === 0 ? 'cleared' : 'saved';
  } catch (e) {
    if (e instanceof ComposerMediaAccountGone) return 'account-gone';
    logOnce(
      `save-failed`,
      `[COMPOSER-MEDIA] save for ${tag} failed - the memory copy still serves`,
      e
    );
    return 'failed';
  }
}

async function writeRecord(
  userId: string,
  generation: number,
  files: readonly File[],
  slot: string,
  dims?: { width: number; height: number }
): Promise<void> {
  // The bytes are read BEFORE the transaction opens: it commits on its own at the first other wait.
  const stored: StoredFile[] = await Promise.all(
    files.map(async (f) => ({
      bytes: await f.arrayBuffer(),
      name: f.name,
      type: f.type,
      lastModified: f.lastModified,
      // A plain copy: a Svelte $state proxy cannot be structured-cloned into IndexedDB.
      ...(dims ? { dims: { width: dims.width, height: dims.height } } : {}),
    }))
  );
  // The slow part is over: the account may have left meanwhile (guardedTransaction re-checks).
  const tx = await guardedTransaction(userId, generation, 'readwrite');
  const done = idbCommitted(tx);
  if (stored.length === 0) tx.objectStore(MEDIA).delete(slot);
  else tx.objectStore(MEDIA).put(stored, slot);
  await done;
}

/**
 * The files the device copy holds for `userId`: an empty list when nothing is stored, and `null`
 * when the READ FAILED (logged once) - the two are different facts, and only the first may let an
 * empty list later delete the copy.
 */
export async function loadComposerMedia(
  userId: string,
  slot: string = CURRENT
): Promise<File[] | null> {
  const copy = await loadSlot(userId, slot);
  return copy === null ? null : copy.files;
}

/** The files of one record and the size the first of them carried, or `null` when the read failed. */
async function loadSlot(
  userId: string,
  slot: string
): Promise<{ files: File[]; dims?: { width: number; height: number } } | null> {
  const tag = userId.slice(0, 8);
  if (!hasIndexedDb()) return null;
  if (!signedIn(userId)) {
    console.log(`[COMPOSER-MEDIA] load for ${tag}: that account is not signed in - nothing read`);
    return null;
  }
  try {
    const tx = await guardedTransaction(userId, generationOf(userId), 'readonly');
    const row = (await idbRequest(tx.objectStore(MEDIA).get(slot))) as StoredFile[] | undefined;
    if (!Array.isArray(row)) return { files: [] };
    return {
      files: row.map(
        (s) => new File([s.bytes], s.name, { type: s.type, lastModified: s.lastModified })
      ),
      dims: row[0]?.dims,
    };
  } catch (e) {
    if (e instanceof ComposerMediaAccountGone) return null;
    logOnce(
      'load-failed',
      `[COMPOSER-MEDIA] load for ${tag} failed - the composer opens without them`,
      e
    );
    return null;
  }
}

/**
 * Keeps the picture of the comment being written on `postId` (null forgets it): the draft's text is
 * in `localStorage` and the picture is a file, so it rides this database, one record per post
 * (`docs/wiki/offline.md`). Never rejects; same bound, same erase rules as the composer's media.
 */
export function saveCommentPicture(
  userId: string,
  postId: string,
  picture: { file: File; dims?: { width: number; height: number } } | null
): Promise<'saved' | 'cleared' | 'too-large' | 'account-gone' | 'failed'> {
  console.log(
    `[COMPOSER-MEDIA] comment picture of ${postId.slice(0, 8)}: ${picture ? 'save' : 'forget'}`
  );
  return saveComposerMedia(
    userId,
    picture ? [picture.file] : [],
    commentSlot(postId),
    picture?.dims
  );
}

/**
 * The picture kept for a comment on `postId`: `undefined` when none, and `null` when the READ
 * FAILED (logged by the store) - only the first lets a later empty state delete the copy.
 */
export async function loadCommentPicture(
  userId: string,
  postId: string
): Promise<{ file: File; dims?: { width: number; height: number } } | null | undefined> {
  const copy = await loadSlot(userId, commentSlot(postId));
  if (copy === null) return null;
  const file = copy.files[0];
  if (!file) return undefined;
  return { file, ...(copy.dims ? { dims: copy.dims } : {}) };
}

/** Deletes the whole database of `userId` (sign-out). Never rejects. */
export async function eraseComposerMedia(userId: string | null, why: string): Promise<void> {
  if (!userId) return;
  // First: every operation begun before this line refuses to write (guardedTransaction).
  eraseGeneration.set(userId, generationOf(userId) + 1);
  connections.delete(userId);
  if (!hasIndexedDb()) return;
  const deleted = await deleteIndexedDbByName(composerMediaDbName(userId), 'COMPOSER-MEDIA');
  console.log(`[COMPOSER-MEDIA] copy of ${userId.slice(0, 8)} erased (${why}): ${deleted}`);
}
