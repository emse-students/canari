import { guardedStorage } from '$lib/utils/browserStorage';
import { swallowed } from '$lib/utils/swallowed';
import { MlsResetUnsettledError, mlsStateLoadErrorOf } from '$lib/mls-client/mlsStateLoadError';
import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import { endNativeMlsSession } from '$lib/utils/nativeMlsSession';
import { withDeviceKeyHeld } from '$lib/db/deviceKeyGate';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { IdbConnection } from '$lib/db/idbConnection';
import { invokeNative } from '$lib/utils/tauriInvoke';

/** Converts a Uint8Array to a lowercase hex string (e.g. `Uint8Array([0xde,0xad])` → `"dead"`). */
export function toHex(buffer: Uint8Array): string {
  return Array.from(buffer)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** Null-safe hex conversion - returns '' for null/undefined/empty buffers. */
export function bytesToHex(bytes?: Uint8Array | null): string {
  return bytes && bytes.length > 0 ? toHex(bytes) : '';
}
/** Parses a lowercase or uppercase hex string into a Uint8Array. */
export function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/**
 * Decodes a standard base64 string back to a Uint8Array.
 *
 * A plain `charCodeAt` loop, NOT `Uint8Array.from(atob(s), cb)`: that form walks the string as an
 * iterable and materialises it first, measured on 18 MB of base64 (Chrome, 2026-10-11) at 1114 ms
 * and +266 MB of heap against 58 ms and +17 MB for this loop. It is what a queued 13 MB attachment
 * paid twice on every read of its outbox row.
 */
export function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Bytes turned into one string per `fromCharCode` call: under the argument-count limit of `apply`. */
const BASE64_CHUNK_BYTES = 0x8000;

/**
 * Encodes a Uint8Array as a standard base64 string.
 *
 * The binary string is built in {@link BASE64_CHUNK_BYTES} slices and joined once, NOT by `+=` one
 * character at a time: that makes one cons-string node per BYTE (13 MB of file = ~260 MB of heap
 * before `btoa` flattens it, 411 ms; the chunked form is 82 ms and flat - Chrome, 2026-10-11).
 */
export function toBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK_BYTES) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + BASE64_CHUNK_BYTES) as never));
  }
  return btoa(parts.join(''));
}

/** Whether `a` and `b` hold the same bytes - a value comparison, never the arrays' identity. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const B64_PREFIX = 'b64:';

// ── IndexedDB storage for MLS state ──────────────────────────────────────────
// IndexedDB has no meaningful size limit (typically GBs), unlike localStorage
// which is capped at ~5 MB. The MLS state blob grows with group count and
// prekey pool size, so we store it as raw binary here.

// Separate DB from the message/conversation DB to avoid version conflicts
const IDB_NAME = `CanariDBMls_`;
const IDB_STORE = 'state';

/** IndexedDB key for PIN-encrypted MLS state (loaded at login). */
export const MLS_STATE_ENCRYPTED_KEY = 'mls_autosave';
/** IndexedDB key for the monotonic write version guarding against stale overwrites. */
export const MLS_STATE_VERSION_KEY = 'mls_autosave_ver';
/** @deprecated Legacy plain autosave key - purged on load; never written anymore. */
const MLS_STATE_PLAIN_KEY_LEGACY = 'mls_autosave_plain';

// Monotonic snapshot versioning (write-if-newer). The live MLS client is epoch-monotonic, so a
// snapshot taken later never reflects a staler state than an earlier one. Tagging each snapshot
// with an increasing version at the synchronous capture moment, and refusing any IDB write whose
// version is not strictly newer than THIS DOCUMENT's own stored one, prevents a slow off-thread
// encryption from overwriting a fresher concurrent write (which would silently regress the
// persisted epoch). The counter is per document, so across documents the guard is a
// compare-and-swap on the writer record instead (`MLS_STATE_WRITER_KEY`). The version travels with
// the bytes via a WeakMap, so the async Argon2 step cannot reorder it. Only a plain integer and a
// random per-document writer id are persisted at rest - no groupId/epoch - so privacy is unchanged.
let _snapshotSeq = 0;
const _snapshotVersions = new WeakMap<Uint8Array, { seq: number; writer: string }>();

/**
 * WHO WROTE THE STORED STATE - the record that makes a snapshot version comparable (2026-12-05).
 *
 * `_snapshotSeq` is ONE COUNTER PER DOCUMENT. Two documents seeded from the same stored version both
 * produce the next number, so comparing a version across documents orders nothing: it used to drop a
 * second tab's write as a "collision" (TAB-4, `v3294 <= stored v3294`), and to let that tab's NEXT
 * write land over the other's merely because its number was higher - last write wins by counter.
 *
 * So a version is compared only with a version of the SAME document, and across documents the
 * question is a compare-and-swap: is the stored record the one this document's state descends from?
 * Every tagged write stores `{ writer, version }` under {@link MLS_STATE_WRITER_KEY} beside the
 * plain version (which an older build still reads and writes). The record counts only while its
 * `version` equals the plain one - a write by a build that does not know the record leaves it
 * behind, and then the stored state is nobody's this document can vouch for.
 */
export const MLS_STATE_WRITER_KEY = 'mls_autosave_writer';

/** What {@link MLS_STATE_WRITER_KEY} holds: which document wrote the stored state, at which version. */
interface StoredMlsWriter {
  writer: string;
  version: number | undefined;
}

/** The stored state's identity as a write sees it: `writer` undefined when no current record names it. */
interface StoredMlsRecord {
  writer: string | undefined;
  version: number | undefined;
}

/**
 * This document's name in {@link MLS_STATE_WRITER_KEY}: 128 random bits, so no two documents share
 * one. `getRandomValues` rather than `randomUUID`, which a non-secure context does not expose - and
 * this runs when the module loads.
 */
const THIS_DOCUMENT_WRITER = Array.from(
  globalThis.crypto.getRandomValues(new Uint8Array(16)),
  (b) => b.toString(16).padStart(2, '0')
).join('');

/** What names an untagged write's writer (a backup restore): no document's own id contains it. */
const UNTAGGED_WRITER_MARK = '#untagged-';

/** Counts this document's untagged writes, so each one stores a writer no capture can claim. */
let _untaggedWrites = 0;

/**
 * The stored record each account's live state DESCENDS FROM, per account, and the counter value at
 * the moment it was adopted (`floor`): a capture tagged at or below it predates the adoption.
 *
 * Adopted ONLY when a client is installed ({@link adoptLoadedMlsState}): over the bytes read with
 * that record, or deliberately in their place (a rotation replacing a state that did not open).
 * Never by a read alone - a read whose bytes no client loads (an export, an absence check) says
 * nothing about what this document holds - and never by an untagged write (a backup restore): what
 * it stored is adopted by the client that later loads it, with the floor of THAT install.
 */
const _adoptedBases = new Map<string, { record: StoredMlsRecord; floor: number }>();

/** The record each state returned by {@link loadMlsState} was read with, until a client adopts it. */
const _loadedRecords = new WeakMap<Uint8Array, StoredMlsRecord>();

/**
 * The foreign record each account's last `stale` refusal was said against: the refusal holds for as
 * long as that record is stored, so it is said once, and every later write refused by the same
 * record is refused typed and silently.
 */
const _staleSaidAgainst = new Map<string, string>();

/** The record's identity, as one comparable string. */
function recordKey(record: StoredMlsRecord): string {
  return `${record.writer ?? '(no writer record)'}@v${record.version ?? '-'}`;
}

/** The stored identity from the two raw values: the writer record counts only if it names this version. */
function storedRecordOf(version: unknown, writerRecord: unknown): StoredMlsRecord {
  const v = typeof version === 'number' ? version : undefined;
  const w = writerRecord as StoredMlsWriter | undefined;
  return { writer: w && w.version === v ? w.writer : undefined, version: v };
}

/**
 * `to` is `from` transformed (re-sealed by the pre-v0.11.0 migration): it carries the record `from` was read with,
 * so the client loading `to` adopts the same stored state.
 */
export function carryLoadedMlsRecord(from: Uint8Array, to: Uint8Array): void {
  const record = _loadedRecords.get(from);
  if (record) _loadedRecords.set(to, record);
}

/**
 * A CLIENT WAS INSTALLED over the state `bytes` read by {@link loadMlsState} - holding it, or
 * deliberately replacing it (a rotation away from a state that did not open): its writes may replace
 * the record those bytes were read with, and only that one. A later write by another document still
 * refuses it. Called by the web service once the client is installed - not at the read, because a
 * read alone loads nothing. The floor is the counter now: a capture tagged before is not this
 * client's.
 */
export function adoptLoadedMlsState(userId: string, bytes: Uint8Array): void {
  const record = _loadedRecords.get(bytes);
  if (!record) {
    // Every web load reads through `loadMlsState`; bytes it did not return come from somewhere this
    // guard cannot date, so nothing is adopted and a foreign stored state refuses this document.
    console.warn(
      '[MLS] the loaded MLS state carries no stored record - nothing adopted, so a state another document stored will refuse this one'
    );
    _adoptedBases.delete(userId);
    return;
  }
  _adoptedBases.set(userId, { record, floor: _snapshotSeq });
  console.debug(`[MLS] MLS state adopted: this client descends from ${recordKey(record)}`);
}

/**
 * Tags `bytes` with the next monotonic snapshot version and returns the same reference.
 *
 * MUST BE CALLED IN THE SAME SYNCHRONOUS TURN AS THE CAPTURE THAT PRODUCED `bytes`. The number
 * orders CAPTURES, so tagging after an await gives a stale snapshot a fresh number and inverts the
 * ordering it exists to establish - see `propagateMlsSnapshotVersion` for the one legitimate way to
 * carry a version across an async transformation.
 *
 * @param writer which code path captured this - it is what a refusal will name.
 */
export function tagMlsSnapshot(bytes: Uint8Array, writer = 'unnamed'): Uint8Array {
  _snapshotVersions.set(bytes, { seq: ++_snapshotSeq, writer });
  return bytes;
}

/**
 * Copies the snapshot version from `from` to `to`, for bytes DERIVED from an already-tagged capture.
 *
 * THIS IS HOW A VERSION CROSSES AN AWAIT HONESTLY. `to` is a transformation of `from` - re-encrypted,
 * or returned by a worker that was handed `from` - so it describes the state as of `from`'s capture
 * and must carry `from`'s number. Tagging `to` afresh instead dates a stale snapshot to now, which
 * is the inversion the ordering exists to prevent.
 */
export function propagateMlsSnapshotVersion(from: Uint8Array, to: Uint8Array): Uint8Array {
  const v = _snapshotVersions.get(from);
  if (v !== undefined) _snapshotVersions.set(to, v);
  return to;
}

/** Which code path captured `bytes`, or undefined if they were never tagged. */
export function mlsSnapshotWriter(bytes: Uint8Array): string | undefined {
  return _snapshotVersions.get(bytes)?.writer;
}

/** Returns the snapshot version tagged onto `bytes`, or undefined if the bytes were never tagged. */
export function mlsSnapshotVersion(bytes: Uint8Array): number | undefined {
  return _snapshotVersions.get(bytes)?.seq;
}

/**
 * Raises the snapshot counter to at least `version`.
 * The counter resets on page reload while the stored version does not, so a fresh session must
 * seed from the persisted version or its first writes would look stale and be skipped.
 */
export function seedMlsSnapshotSeq(version: number | undefined): void {
  if (version !== undefined && version > _snapshotSeq) _snapshotSeq = version;
}

/**
 * The connections to `CanariDBMls_<userId>`, one per account this document touched. Owned by
 * {@link IdbConnection}, which drops a connection the system closed (a WebView suspended for hours)
 * and reopens it, so a send after a long background is not refused by a dead handle.
 */
const _mlsDbs = new Map<string, IdbConnection>();

/**
 * Closes this module's cached handles on `CanariDBMls_<userId>`, so a later delete can complete.
 *
 * IT IS THE ONE CONNECTION NO CALLER CAN REACH, AND THAT IS WHY IT SURVIVED EVERY WIPE. The handle
 * is a module singleton opened on first use and never released; `removeMlsState` REOPENS it, and it
 * is the last thing a revoked device does before `wipeDeviceToFactory` tries to drop the database.
 * `indexedDB.deleteDatabase` does not fail on an open connection, it BLOCKS - so the wipe logged
 * `CanariDBMls_... is still open elsewhere - delete deferred`, reported two stores SURVIVED, and a
 * device its owner had declared lost kept its MLS store. Measured on prod by HEAL-REVOKE-5,
 * 2026-08-29; every other surface said the wipe had worked.
 *
 * `close()` returns immediately and the connection ends once its open transactions finish: what the
 * caller needs is that no NEW transaction can be started, which dropping the cache guarantees.
 */
export async function closeMlsDb(): Promise<void> {
  const held = [..._mlsDbs.values()];
  _mlsDbs.clear();
  await Promise.all(held.map((c) => c.close()));
}

/**
 * The connection to `userId`'s MLS database (exported for the closed-connection tests).
 *
 * A DELETE by another document (the revoked device's wipe in another tab) ENDS it - the default of
 * {@link IdbConnection}: a ledger write or a checkpoint after it would re-create
 * `CanariDBMls_<userId>` with the wiped device's state. Only {@link closeMlsDb} forgets it - run by
 * THIS document's own wipes (`accountLocalWipe.ts`, `deviceReset.ts`) - or a reload; until then the
 * document refuses the account's MLS writes, typed.
 */
export function mlsDbConnection(userId: string): IdbConnection {
  let connection = _mlsDbs.get(userId);
  if (!connection) {
    connection = new IdbConnection({
      name: IDB_NAME + userId,
      version: 1,
      upgrade: (db) => {
        db.createObjectStore(IDB_STORE);
      },
    });
    _mlsDbs.set(userId, connection);
  }
  return connection;
}

/** A transaction on `userId`'s MLS database - reopened once if the system closed it. */
function mlsDbTransaction(userId: string, mode: IDBTransactionMode): Promise<IDBTransaction> {
  return mlsDbConnection(userId).transaction(IDB_STORE, mode);
}

/**
 * Persist the MLS state blob for `userId` in IndexedDB.
 * Stores raw bytes - no base64 overhead.
 */
/**
 * What became of one MLS state write: `written`; `superseded` (not written, because THIS document's
 * own later capture is already stored, which holds everything this one did); or refused by the
 * version guard as `stale` (the stored state is not one this document's state descends from: another
 * document wrote after this one loaded, or the capture predates the lineage it adopted). A checkpoint is durable on `written` or `superseded`; a write
 * that must land ITSELF - a device key change's re-seal - only on `written`. `ended` is the writing
 * document's own refusal, not the guard's: its {@link MlsStateWriteLatch} is set.
 */
export type MlsStateWriteOutcome = 'written' | 'superseded' | 'stale' | 'ended' | 'follower-tab';

/**
 * WHO STORED THE STATE a write was refused `stale` against, decided in the refusing transaction from
 * the writer record: `restore` - an untagged write (a backup restore), a new lineage every live
 * client is MEANT to be refused by and reload onto; `another-writer` - another document's capture, or
 * a build that keeps no record, which the single writer should have made impossible.
 */
export type MlsStaleRefusalCause = 'restore' | 'another-writer';

/** The cause of each account's last `stale` refusal in this document (see {@link mlsStaleRefusalCause}). */
const _staleCauses = new Map<string, MlsStaleRefusalCause>();

/**
 * The cause of `userId`'s last `stale` refusal in this document, read by the writer that turns the
 * outcome into a typed {@link MlsStateWriteRefusedError}, so its catcher classifies by a field.
 */
export function mlsStaleRefusalCause(userId: string): MlsStaleRefusalCause | undefined {
  return _staleCauses.get(userId);
}

/** The accounts whose legacy `localStorage` copy this document already retired. */
const _legacyCopyRetired = new Set<string>();

/**
 * A write was refused by the version guard, so the state it carried is NOT on disk. The device key
 * change throws it (a dropped re-seal leaves the stored state under the OLD key), and so does a web
 * checkpoint, whose waiters would otherwise declare that state durable. The guard has already said
 * it in one line; a catcher that only re-reports it adds noise.
 *
 * `ended` is not the guard's: the document itself refused the write, because a rotation it ran was
 * refused and what it holds in memory is on no disk ({@link MlsStateWriteLatch}). That refusal is
 * said once, by the document, the first time it refuses.
 *
 * `follower-tab` is not the guard's either: the document does not own the account's MLS state - a
 * follower tab, whose copy was loaded once and is never written back (`stateAuthority.ts`). Refused
 * BEFORE anything is captured, and said once per document by `BaseMlsService.persistCheckpoint` -
 * and again AT THE PUT ({@link MlsStateWriteLatch.holdsNoLead}), for a write whose lead left the
 * document while it was sealing.
 */
export class MlsStateWriteRefusedError extends Error {
  constructor(
    readonly outcome: Exclude<MlsStateWriteOutcome, 'written'>,
    /** For `stale`: who stored the state that refused it ({@link MlsStaleRefusalCause}). */
    readonly staleCause?: MlsStaleRefusalCause
  ) {
    super(
      outcome === 'ended'
        ? 'the MLS state write was refused: this document ended after a refused rotation'
        : outcome === 'follower-tab'
          ? 'the MLS state write was refused: this tab does not own the MLS state (a follower tab, or one promoted from a follower whose reload is owed)'
          : `the MLS state write was refused by the version guard (${outcome})`
    );
    this.name = 'MlsStateWriteRefusedError';
  }
}

/**
 * A checkpoint that failed where NOTHING can have been stored: the snapshot did not export or seal,
 * or the IndexedDB transaction that carried it failed (a transaction is atomic - one that does not
 * complete stored nothing). Thrown by the web checkpoint, whose store has no other path; a native
 * checkpoint is one call that exports, seals and writes a file, so its failure proves nothing about
 * the file and stays untyped.
 */
export class MlsCheckpointNotWrittenError extends Error {
  constructor(
    readonly step: 'rows' | 'export' | 'store' | 'handed-off',
    readonly cause: unknown
  ) {
    super(`the MLS checkpoint failed at its ${step} - nothing was stored: ${String(cause)}`);
    this.name = 'MlsCheckpointNotWrittenError';
  }
}

/**
 * A native checkpoint REFUSED by the write's compare-and-swap (`MLS_STATE_STALE` of `state.rs`,
 * `write_foreground_checkpoint_held`): another writer of `mls.bin` (a background engine) replaced the
 * file since this process's live manager last read or wrote it, so NOTHING was written and what the
 * checkpoint carried (a mint's bundles) was taken back natively.
 *
 * A TYPE OF ITS OWN, CLASSIFIED AT THE THROW, because its answer differs from every other failed
 * write: sending the same checkpoint again is refused again, and the way out is to RE-READ the file
 * (`TauriMlsService.rereadAfterStaleRefusal`, the resume reload, which grades it against the live
 * manager and adopts its generation). The persister keeps the state dirty and stays quiet: the
 * native side said it at ERROR where it was decided, and the re-read says what it found.
 */
export class MlsStateStaleError extends Error {
  constructor(readonly cause: unknown) {
    super(
      `the MLS checkpoint was refused: mls.bin was replaced by another writer since this state read it - nothing was written: ${String(cause).slice(0, 200)}`
    );
    this.name = 'MlsStateStaleError';
  }
}

/** A checkpoint refused because the MLS state is handed off: owed after the return, never a failure to report. */
export function isCheckpointDeferredByHandOff(e: unknown): boolean {
  return e instanceof MlsCheckpointNotWrittenError && e.step === 'handed-off';
}

/**
 * Whether a failed checkpoint PROVES the state it carried is not on disk from this write: the guard
 * or the document refused it ({@link MlsStateWriteRefusedError}), or it failed before anything could
 * be stored ({@link MlsCheckpointNotWrittenError}). Anything else is ambiguous.
 */
export function checkpointWroteNothing(e: unknown): boolean {
  return (
    e instanceof MlsStateWriteRefusedError ||
    e instanceof MlsCheckpointNotWrittenError ||
    e instanceof MlsStateStaleError
  );
}

/**
 * Persists the PIN-encrypted MLS checkpoint. Used at login and on critical flush.
 *
 * THROUGH THE DEVICE-KEY GATE (`db/deviceKeyGate.ts`): a write waits while another tab changes the
 * device key and is refused once this tab's key is retired, so an old leader's checkpoint can never
 * land under the old key after the change re-sealed the state.
 */
export async function saveMlsStateEncrypted(
  userId: string,
  bytes: Uint8Array,
  latch?: MlsStateWriteLatch
): Promise<MlsStateWriteOutcome> {
  return withDeviceKeyHeld(userId, () => writeMlsState(userId, bytes, latch));
}

/**
 * A document's write latch, read and set INSIDE the write's own transaction.
 *
 * A check made before the write starts is not enough: a checkpoint captures, then encrypts off the
 * main thread, then waits for the gate and the database, and the latch can be set by another write
 * of the same document during any of those awaits. IndexedDB serialises read-write transactions on
 * one store, so the verdict below and the put are one synchronous step, and a latch set by an earlier
 * transaction's verdict is seen by every later one.
 */
export interface MlsStateWriteLatch {
  /** True once this document may write no MLS state: the write resolves `ended`, nothing stored. */
  isEnded(): boolean;
  /**
   * Called synchronously in the transaction that refuses the write as `stale`, so no later
   * transaction of this document can land: the refusal is permanent (the stored state is not one
   * this client descends from), so every checkpoint and re-seal of a live client passes it.
   */
  endOnRefusal?(): void;
  /**
   * True once this document no longer owns the account's MLS state (`refusesCommitsHere`): read AT
   * THE PUT, because the lead can leave while a checkpoint seals - a hidden leader hands it to a
   * visible tab, Chromium freezes it, the page unloads (`tabLeader.ts`) - and the tab that takes it
   * loads the state on disk. A put landing after that load is the fork the single writer prevents,
   * so the write resolves `follower-tab` and stores nothing.
   */
  holdsNoLead?(): boolean;
}

async function writeMlsState(
  userId: string,
  bytes: Uint8Array,
  latch?: MlsStateWriteLatch
): Promise<MlsStateWriteOutcome> {
  if (latch?.isEnded()) return 'ended';
  if (isTauriRuntime()) {
    try {
      await invokeNative('save_mls_state', { userId, data: Array.from(bytes) });
      return 'written';
    } catch (e) {
      console.warn('[MLS] save_mls_state failed:', e);
      throw e;
    }
  }

  const version = mlsSnapshotVersion(bytes);
  const mine = mlsSnapshotWriter(bytes) ?? 'unnamed';
  const tx = await mlsDbTransaction(userId, 'readwrite');
  return new Promise<MlsStateWriteOutcome>((resolve, reject) => {
    let outcome: MlsStateWriteOutcome = 'written';
    const store = tx.objectStore(IDB_STORE);
    const verReq = store.get(MLS_STATE_VERSION_KEY);
    const writerReq = store.get(MLS_STATE_WRITER_KEY);
    verReq.onerror = () => reject(verReq.error);
    writerReq.onerror = () => reject(writerReq.error);
    // Requests of one transaction answer in order, so the writer record answers last.
    writerReq.onsuccess = () => {
      // THE LATCH, AT THE PUT: see `MlsStateWriteLatch` for why the check at the start is not one.
      if (latch?.isEnded()) {
        outcome = 'ended';
        return;
      }
      if (latch?.holdsNoLead?.()) {
        console.info(
          '[MLS] MLS state write not stored: the lead left this tab while the checkpoint was sealing - the tab that leads now writes the state'
        );
        outcome = 'follower-tab';
        return;
      }
      const stored = storedRecordOf(verReq.result, writerReq.result);
      const verdict = version === undefined ? 'write' : writeVerdict(userId, stored, version);
      if (verdict === 'superseded') {
        outcome = 'superseded';
        return;
      }
      if (verdict === 'write') {
        put(stored);
        return;
      }
      // A REFUSAL ONLY IF SOMETHING WOULD BE LOST: an absent state - no blob, or one of zero bytes,
      // the one rule `stateOrAbsent` states for every read - is replaced whoever named it. The blob
      // is megabytes, so it is read here only, on the rare refusal, inside the same transaction.
      const blobReq = store.get(MLS_STATE_ENCRYPTED_KEY);
      blobReq.onerror = () => reject(blobReq.error);
      blobReq.onsuccess = () => {
        if (stateOrAbsent(blobReq.result as Uint8Array | undefined) === null) {
          put(stored);
          return;
        }
        // SAID ONCE PER FOREIGN RECORD: the refusal is permanent while that record is stored, and
        // it ENDS the writing document (`endOnRefusal`), whose caller reloads it from the state that
        // won. At WARN when a backup restore stored it - the refusal it is meant to cause - and at
        // ERROR otherwise: another writer's capture is what the single writer exists to prevent.
        const cause: MlsStaleRefusalCause = stored.writer?.includes(UNTAGGED_WRITER_MARK)
          ? 'restore'
          : 'another-writer';
        _staleCauses.set(userId, cause);
        const against = recordKey(stored);
        if (_staleSaidAgainst.get(userId) !== against) {
          _staleSaidAgainst.set(userId, against);
          const base = _adoptedBases.get(userId);
          const line =
            `[MLS] MLS state write REFUSED as stale (v${version}) - the stored state ` +
            `(${against}) ${cause === 'restore' ? 'was restored from a backup, and it ' : ''}is ` +
            `not one this client descends from (it adopted ` +
            `${base ? `${recordKey(base.record)} at v${base.floor}` : 'nothing'}), so this ` +
            `state from ${mine} is not on disk and this document ends`;
          if (cause === 'restore') console.warn(line);
          else console.error(line);
        }
        outcome = 'stale';
        latch?.endOnRefusal?.();
      };
    };
    /** The put, in the transaction that decided it. */
    const put = (stored: StoredMlsRecord): void => {
      store.put(bytes, MLS_STATE_ENCRYPTED_KEY);
      if (version !== undefined) {
        store.put(version, MLS_STATE_VERSION_KEY);
        store.put(
          { writer: THIS_DOCUMENT_WRITER, version } satisfies StoredMlsWriter,
          MLS_STATE_WRITER_KEY
        );
        return;
      }
      // AN UNTAGGED WRITE (a backup restore) is a NEW LINEAGE: it names a writer no capture of any
      // document can claim, so every live client - this document's included - is refused at its
      // next write and reloads onto it. Nothing is adopted here: the client that loads it adopts
      // it, with the floor of that install.
      store.put(
        {
          writer: `${THIS_DOCUMENT_WRITER}${UNTAGGED_WRITER_MARK}${++_untaggedWrites}`,
          version: stored.version,
        } satisfies StoredMlsWriter,
        MLS_STATE_WRITER_KEY
      );
    };
    tx.oncomplete = () => {
      // THE LEGACY `localStorage` COPY retires once a state of this account is on disk: the read
      // prefers IndexedDB from then on, and no read ever writes it there (`readMlsState`). Once per
      // account and document, not at every checkpoint.
      if (outcome === 'written' && version !== undefined && !_legacyCopyRetired.has(userId)) {
        _legacyCopyRetired.add(userId);
        try {
          localStorage.removeItem(ACCOUNT_KEY.legacyMlsAutosave(userId));
        } catch (e) {
          console.warn('[MLS] the legacy localStorage MLS copy could not be removed:', e);
        }
      }
      resolve(outcome);
    };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('the MLS state transaction aborted'));
  });
}

/**
 * Whether a tagged write of `version` replaces the `stored` state (`write`), is covered by a later
 * capture of THIS document already stored (`superseded`), or is refused (`stale` - the caller still
 * lets it replace an ABSENT state, where nothing can be lost).
 *
 * - A capture tagged at or below the floor of this client's install predates the client: `stale`,
 *   whoever stored the state.
 * - The stored state is THIS document's: versions of one counter are comparable, so a later capture
 *   replaces it and an earlier one is superseded by it.
 * - The stored state is another writer's: this is a COMPARE-AND-SWAP, never a comparison of numbers.
 *   The write lands only if the stored record is the one this client descends from
 *   ({@link _adoptedBases}). Anything else - another document wrote after this one loaded, an
 *   untagged restore, a build that keeps no record - is `stale`.
 */
function writeVerdict(
  userId: string,
  stored: StoredMlsRecord,
  version: number
): 'write' | 'superseded' | 'stale' {
  const base = _adoptedBases.get(userId);
  if (base && version <= base.floor) return 'stale';
  if (stored.writer === THIS_DOCUMENT_WRITER) {
    return stored.version === undefined || version > stored.version ? 'write' : 'superseded';
  }
  return base && recordKey(base.record) === recordKey(stored) ? 'write' : 'stale';
}

/**
 * Reads one small record of `CanariDBMls_<userId>` that is NOT the state - on BOTH runtimes (the
 * native app's WebView has the same IndexedDB). Today that is the send ledger's `emitted` counts
 * (`sendRatchetLedger.ts`), which must be durable before a frame leaves, earlier than any checkpoint.
 */
export async function readMlsDbRecord<T>(userId: string, key: string): Promise<T | undefined> {
  const tx = await mlsDbTransaction(userId, 'readonly');
  return new Promise<T | undefined>((resolve, reject) => {
    const req = tx.objectStore(IDB_STORE).get(key);
    tx.oncomplete = () => resolve(req.result as T | undefined);
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Read-modify-writes one record of `CanariDBMls_<userId>` in ONE transaction, and resolves only once
 * that transaction has COMMITTED - the moment IndexedDB has handed the write to the disk, which a
 * process killed right after keeps (unlike `localStorage`, committed seconds later). `update`
 * returning undefined deletes the record. One transaction is also what makes two documents of one
 * profile increment the same record without losing either increment.
 */
export async function updateMlsDbRecord<T>(
  userId: string,
  key: string,
  update: (previous: T | undefined) => T | undefined
): Promise<void> {
  const tx = await mlsDbTransaction(userId, 'readwrite');
  return new Promise<void>((resolve, reject) => {
    const store = tx.objectStore(IDB_STORE);
    const req = store.get(key);
    req.onsuccess = () => {
      const next = update(req.result as T | undefined);
      if (next === undefined) store.delete(key);
      else store.put(next, key);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error(`the ${key} transaction aborted`));
  });
}

/** Removes a legacy plain MLS snapshot if present (pre-option-2 installs). */
export async function purgeLegacyPlainMlsState(userId: string): Promise<void> {
  if (isTauriRuntime()) return;

  const tx = await mlsDbTransaction(userId, 'readwrite');
  await new Promise<void>((resolve, reject) => {
    tx.objectStore(IDB_STORE).delete(MLS_STATE_PLAIN_KEY_LEGACY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** @deprecated Alias for {@link saveMlsStateEncrypted}. */
export async function saveMlsState(
  userId: string,
  bytes: Uint8Array,
  latch?: MlsStateWriteLatch
): Promise<MlsStateWriteOutcome> {
  return saveMlsStateEncrypted(userId, bytes, latch);
}

/**
 * Load the MLS state blob for `userId` from IndexedDB.
 *
 * Falls back to the legacy localStorage copy (old format) when IndexedDB holds none - RETURNED,
 * never written here: the first checkpoint of the client that loads it stores it and retires the
 * copy.
 */
/**
 * A state of ZERO bytes is an ABSENT state, and this is the only place that decides it.
 *
 * It used to be decided twice. The native branch guarded `res.length > 0`; the IndexedDB branch
 * resolved `req.result ?? null` and then tested the result for truthiness - and an empty
 * `Uint8Array` is truthy. So the same damage answered "nothing stored" on the phone and "a state
 * that exists and is empty" on the web.
 *
 * The asymmetry is not cosmetic, because of what the caller does with the answer: `sessionAuth`
 * passes `noFreshStart: !!bytes`, whose entire purpose is to stop a device that HAS history from
 * silently starting over. An empty state armed that guard against itself - init is handed zero bytes
 * and forbidden to start fresh - so a web device whose state had been written short by an
 * interrupted flush or a full disk could not log in at all, while the phone re-enrolled cleanly.
 *
 * One predicate, at both returns, so the next backend inherits the rule instead of restating it.
 */
const stateOrAbsent = (bytes: Uint8Array | null | undefined): Uint8Array | null =>
  bytes && bytes.length > 0 ? bytes : null;

/**
 * The size of the natively stored MLS state, 0 when there is none - **Tauri only**.
 *
 * WHY A SIZE AND NOT THE BYTES. `mls.bin` is megabytes (7,8 MB measured on a real account) and it
 * crosses the Tauri bridge as a JSON array of per-byte numbers. Asking "is there a state" by
 * loading it cost 908 ms of main thread warm and blocked a cold launch for 2 731 ms, which the
 * fingerprint prompt waited out. One `metadata()` syscall answers the same question.
 *
 * ZERO IS ABSENT, the same rule {@link stateOrAbsent} applies to the bytes and for the same reason:
 * a state written short by an interrupted flush is damage, not history, and must not arm
 * `noFreshStart` against the device it belongs to.
 *
 * **AN ANSWER NOBODY HAS REJECTS, NEVER A 0** (round 4 of the review of #2919): a state that could
 * not be located or examined is the command's ERROR, and it propagates. A 0 is "no state", and a
 * login that believed it would start fresh over a state it could not see.
 *
 * THE ACCOUNT IS AN ARGUMENT (owner, 2026-11-02): an install keeps one state per account, and a
 * size with no subject answered for whichever account used the install last
 * (`mls_account_state.rs`).
 *
 * WHETHER A STATE OF UNPROVEN OWNER COUNTS IS DECIDED NATIVELY (round 8 of the review of #2919): only
 * for an account a state has OPENED for on this install (`mls_opened/<hash>`, written by
 * `initialiser_mls` once it installed one). Nothing the WebView holds can answer it - the device id
 * is written by `resolveDeviceId` at the PIN check, BEFORE any state opens.
 */
export async function mlsStateSize(userId: string): Promise<number> {
  if (!isTauriRuntime()) return 0;
  try {
    return await invokeNative<number>('mls_state_size', { userId });
  } catch (e) {
    // TYPED at the boundary, like `initialiser_mls`'s refusals (`{ code, message }`): an unfinished
    // move of this account's own state is `MlsSlotMoveUnfinishedError`, which the gate answers. An
    // unsettled PIN reset is EXPECTED - it waits for the server, and the gate says so - so the typing
    // says it at WARN with its reason (round 11), and only an untyped failure is accused here.
    const typed = mlsStateLoadErrorOf(e);
    if (!(typed instanceof MlsResetUnsettledError)) {
      console.error('[MLS] mls_state_size failed - the saved state is not known, not absent:', e);
    }
    throw typed;
  }
}

/**
 * A step of the "forgot PIN" reset the native side REFUSED, with its code (round 9 of the review of
 * #2919): `RESET_NOT_STAGED_BY_THIS_PAGE` (the page asking did not stage the reset, or is gone),
 * `RESET_NOTHING_SET_APART`, or `RESET_FAILED`. Typed at the boundary, so no caller reads a sentence.
 */
export class MlsResetRefusedError extends Error {
  constructor(
    readonly code: string,
    detail: string
  ) {
    super(`${code}: ${detail}`);
    this.name = 'MlsResetRefusedError';
  }
}

/** The native refusal `{ code, message }` of a reset command as a typed error; anything else as is. */
function resetRefusalOf(e: unknown): unknown {
  if (e !== null && typeof e === 'object' && 'code' in e && 'message' in e) {
    const { code, message } = e as { code: unknown; message: unknown };
    if (typeof code === 'string') return new MlsResetRefusedError(code, String(message));
  }
  return e;
}

/**
 * Invokes a reset command naming THIS document (`thisDocumentGeneration`): the native side refuses a
 * step of a page that is gone, so a late commit of a reloaded page acts on nothing.
 */
async function invokeResetStep<T>(command: string, args: Record<string, unknown>): Promise<T> {
  const { thisDocumentGeneration } = await import('$lib/services/pageGatewaySocket');
  const document = await thisDocumentGeneration();
  try {
    return await invokeNative<T>(command, { ...args, document });
  } catch (e) {
    throw resetRefusalOf(e);
  }
}

/**
 * STEP ONE OF THE "FORGOT PIN" RESET of `userId`, run BEFORE the server resets the PIN (round 6 of
 * the review of #2919): on a phone, the native session ends WITHOUT a sweep and the account's state is
 * SET APART, never removed (`stage_user_mls_reset`) - so a server reset that fails is rolled back
 * ({@link rollbackMlsStateReset}) and one that lands is committed ({@link removeMlsState}). A slot
 * holding a state no owner record names is set aside for its owner in the same hold, never removed.
 * A rejection means nothing was moved: the server must not be asked. The web keeps one store per
 * account and stages nothing - its removal is the commit.
 *
 * `serverBasis` is the reset's ATTEMPT, minted from the account's PIN salt NOW before the server is
 * asked (round 9; `newPinResetAttempt`, 2026-12-02): journalled with the stage, it is what a later
 * page fences on the server and compares the server's salt with when this page is gone before it
 * settled the reset ({@link adoptUnsettledMlsReset}).
 */
export async function stageMlsStateReset(userId: string, serverBasis: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await endNativeMlsSession('state reset', { sweepState: false });
  await invokeResetStep('stage_user_mls_reset', { userId, serverBasis });
  console.log("[MLS] the account's local MLS state is set apart for the PIN reset");
}

/**
 * Undoes {@link stageMlsStateReset} when the server did NOT reset the PIN: the account's state goes
 * back where it was, so the old PIN still opens it (`rollback_user_mls_reset`). A no-op on the web.
 */
export async function rollbackMlsStateReset(userId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeResetStep('rollback_user_mls_reset', { userId });
  console.warn("[MLS] the PIN reset is rolled back - the account's local MLS state is back");
}

/**
 * A "forgot PIN" reset a page that is gone staged and never settled, adopted by THIS page to settle it
 * from the server's answer (`adopt_unsettled_user_mls_reset`, round 9 of the review of #2919): the
 * server basis it was staged under, or `null` when there is none. The caller then commits
 * ({@link removeMlsState}) or rolls back ({@link rollbackMlsStateReset}). `null` on the web, which
 * stages nothing. `handOver`: THIS page's own steps lost the server's answer and hand their staged
 * reset over to the settle of the next sign-in attempt (round 10).
 */
export async function adoptUnsettledMlsReset(
  userId: string,
  { handOver = false }: { handOver?: boolean } = {}
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return (
    (await invokeResetStep<string | null>('adopt_unsettled_user_mls_reset', {
      userId,
      handOver,
    })) ?? null
  );
}

/**
 * Whether this device holds a saved MLS state - the BOOLEAN question, on both runtimes.
 *
 * Two call sites only ever tested the result of {@link loadMlsState} for truthiness, and on Tauri
 * that answer cost the whole blob across the bridge ({@link mlsStateSize}). Neither is on the
 * launch path, which is why they are not the reason that command exists - but a megabyte-scale
 * read to decide whether to show a link is the same defect, found twice.
 *
 * On the web the bytes ARE the cheap answer: IndexedDB hands them over in-process, and there is no
 * size-only query for a record. So the split is not a fallback, it is the same question asked the
 * way each store can answer it.
 */
export async function hasMlsState(userId: string): Promise<boolean> {
  if (isTauriRuntime()) return (await mlsStateSize(userId)) > 0;
  return !!(await loadMlsState(userId));
}

export async function loadMlsState(userId: string): Promise<Uint8Array | null> {
  // THROUGH THE GATE: a tab that reloads while another changes the device key reads the state only
  // once it has moved, never the old-key state with the vault's new key.
  return withDeviceKeyHeld(userId, () => readMlsState(userId));
}

async function readMlsState(userId: string): Promise<Uint8Array | null> {
  if (isTauriRuntime()) {
    try {
      const res = await invokeNative<number[] | null>('load_mls_state', { userId });
      return res && Array.isArray(res) ? stateOrAbsent(Uint8Array.from(res)) : null;
    } catch (e) {
      // NOT "no state" (round 11 of the review of #2919): a refusal the native side TYPED - an
      // unsettled PIN reset, an unfinished move - reaches its caller as that type.
      console.warn('[MLS] load_mls_state refused - the saved state is not known, not absent:', e);
      throw mlsStateLoadErrorOf(e);
    }
  }

  const tx = await mlsDbTransaction(userId, 'readonly');
  const read = await new Promise<{ bytes: Uint8Array | null; record: StoredMlsRecord }>(
    (resolve, reject) => {
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(MLS_STATE_ENCRYPTED_KEY);
      const verReq = store.get(MLS_STATE_VERSION_KEY);
      const writerReq = store.get(MLS_STATE_WRITER_KEY);
      tx.oncomplete = () => {
        // Seed this session's counter above the persisted version. The guard no longer compares
        // versions across documents, but a build that predates the writer record still does, and
        // it reads this number.
        seedMlsSnapshotSeq(verReq.result as number | undefined);
        resolve({
          bytes: (req.result as Uint8Array | undefined) ?? null,
          record: storedRecordOf(verReq.result, writerReq.result),
        });
      };
      tx.onerror = () => reject(tx.error);
    }
  );
  const stored = stateOrAbsent(read.bytes);
  if (stored) {
    // The record travels with the bytes: a client that loads them adopts it
    // (`adoptLoadedMlsState`), and a read nobody loads adopts nothing.
    _loadedRecords.set(stored, read.record);
    void purgeLegacyPlainMlsState(userId).catch(
      swallowed('MLS', 'purging the legacy plain MLS state')
    );
    return stored;
  }

  // THE LEGACY `localStorage` COPY (pre-IndexedDB installs) IS RETURNED, NEVER WRITTEN HERE. A read
  // is made by every tab, followers included, and by reads no client loads (an export, an absence
  // check), so a write here was a foreign untagged write under a leader's feet. The bytes carry the
  // record the store holds now, and the client that loads them writes them at its first checkpoint
  // (nothing is stored, so nothing can be refused); that write retires the legacy copy.
  const saved = localStorage.getItem(ACCOUNT_KEY.legacyMlsAutosave(userId));
  if (!saved) return null;
  const legacy = stateOrAbsent(
    saved.startsWith(B64_PREFIX) ? fromBase64(saved.slice(B64_PREFIX.length)) : fromHex(saved)
  );
  if (legacy) _loadedRecords.set(legacy, read.record);
  return legacy;
}

/**
 * Removes `userId`'s MLS state: from IndexedDB (and legacy localStorage) on the web; on a phone, the
 * commit of the PIN reset {@link stageMlsStateReset} staged. Its ONE caller is that reset - the
 * revoked device's wipe and the deleted account's wipe remove the native state themselves
 * (`delete_user_mls_state`, `clear_app_data`), never through a step that can refuse.
 */
export async function removeMlsState(userId: string): Promise<void> {
  // Remove legacy localStorage entry always
  guardedStorage(
    'hex',
    'removing the legacy MLS autosave',
    'a stale copy stays on this device',
    () => localStorage.removeItem(ACCOUNT_KEY.legacyMlsAutosave(userId))
  );

  if (isTauriRuntime()) {
    // THE COMMIT OF A STAGED PIN RESET, AND ONLY OF THIS ACCOUNT'S STATE (rounds 5 and 6 of the review
    // of #2919): {@link stageMlsStateReset} set it apart once the native session had ended without a
    // sweep - a sweep removes the slot whoever it belongs to, and B's reset with A in the slot deleted
    // A's state. This removes what was set apart and the account's residue
    // (`commit_user_mls_reset`). A failure propagates: a reset that removed nothing must not be
    // reported as done.
    const removed = await invokeResetStep<number>('commit_user_mls_reset', { userId });
    console.log(`[MLS] the account's local MLS state reset: ${removed} director(y/ies) removed`);
    return;
  }

  const tx = await mlsDbTransaction(userId, 'readwrite');
  return new Promise<void>((resolve, reject) => {
    tx.objectStore(IDB_STORE).delete(MLS_STATE_ENCRYPTED_KEY);
    tx.objectStore(IDB_STORE).delete(MLS_STATE_PLAIN_KEY_LEGACY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** Loads the MLS state and returns it as a hex string for use in backup/export files. Returns `undefined` if no state is stored. */
export async function exportMlsStateAsHex(userId: string): Promise<string | undefined> {
  const bytes = await loadMlsState(userId);
  return bytes ? toHex(bytes) : undefined;
}
