/**
 * A referent's PC space: the wrapped device secret kept in IndexedDB, opened with ONE passkey
 * assertion at every entry, and closed on ONE deterministic event, never a timer
 * (docs/wiki/protocols/vss-referent-pc.md, "The device key on a PC").
 *
 * - **At rest** the browser holds only the blob the core wrapped under the passkey's PRF output: noise
 *   without that authenticator. The record also keeps the passkey's id (the AEAD binds it, so a blob
 *   moved under another record does not open) and the backup flags read at creation.
 * - **Open** is one assertion; the PRF output is copied into the core once and the JS buffer is
 *   zero-filled at once. The secret then lives in the core's memory only.
 * - **Closed** when the route is left ({@link PcSpace.close} from the component's teardown), when the
 *   page fires `pagehide`, or when the tab turns hidden: the core zeroes the secret and every later
 *   call is refused as `locked`. The cost is the passkey prompt again after a tab switch, said in
 *   the design.
 */
import { IdbConnection } from '$lib/db/idbConnection';
import { idbCommitted, idbRequest } from '$lib/db/outboxBlob';
import { currentUserId } from '$lib/stores/userState.svelte';
import { Log } from '$lib/utils/Log';
import { judged, vssEngine, VssError } from '../engine';
import { vssPcDbName } from './pcDbName';
import { assertPrf, makePasskey, webAuthnPresent } from './pcPasskey';

const DB_VERSION = 1;
const KEYS = 'keys';
const DEVICE = 'device';

/** The core's handle on the open secret. */
type PcKeyHandle = import('$lib/wasm/mls_wasm.js').VssPcKey;

/** What the browser keeps of a PC's device: nothing that opens without the authenticator. */
export interface PcRecord {
  /** The fixed key of the one device per account. */
  key: typeof DEVICE;
  credentialId: Uint8Array;
  /** The core's wrapped secret (version, nonce, AES-256-GCM ciphertext and tag). */
  blob: Uint8Array;
  /** BE at creation: the passkey may be synced (the sentence says so), null when unknown. */
  backupEligible: boolean | null;
  /** BS at creation, null when unknown. */
  backupState: boolean | null;
  createdAt: number;
}

/** The wrapped records of ONE account, over a reopening connection. */
export class PcRecordStore {
  private readonly connection: IdbConnection;

  constructor(readonly userId: string) {
    this.connection = new IdbConnection({
      name: vssPcDbName(userId),
      version: DB_VERSION,
      upgrade: (db) => {
        if (!db.objectStoreNames.contains(KEYS)) db.createObjectStore(KEYS, { keyPath: 'key' });
      },
      // A delete (the account wipe) asks every connection to go: this one does and ENDS.
      onVersionChange: (event) => {
        if (event.newVersion !== null) return 'close';
        Log.i('VSS', 'the PC record database is being deleted - connection closed');
        return 'end';
      },
    });
  }

  async get(): Promise<PcRecord | null> {
    const tx = await this.connection.transaction(KEYS, 'readonly');
    return ((await idbRequest(tx.objectStore(KEYS).get(DEVICE))) as PcRecord | undefined) ?? null;
  }

  /**
   * Stores the FIRST record: `add`, never `put`, so two creations racing (two tabs, a double click)
   * cannot overwrite each other. The loser gets `pc-already-held`, classified here at the throw from
   * the DOMException's name.
   */
  async add(record: PcRecord): Promise<void> {
    const tx = await this.connection.transaction(KEYS, 'readwrite');
    const done = idbCommitted(tx);
    tx.objectStore(KEYS).add(record);
    try {
      await done;
    } catch (e) {
      if ((e as { name?: unknown } | null)?.name === 'ConstraintError') {
        Log.w('VSS', 'another creation stored a PC device first');
        throw new VssError('pc-already-held');
      }
      throw e;
    }
  }

  /**
   * Updates ONLY the backup state, in ONE transaction that re-reads the record and writes only if it is
   * still `seen` (same credential id AND blob): a device forgotten or re-made while an assertion
   * prompt was up is never written back or resurrected. Returns whether it wrote.
   */
  async refreshBackupState(seen: PcRecord, backupState: boolean): Promise<boolean> {
    const tx = await this.connection.transaction(KEYS, 'readwrite');
    const done = idbCommitted(tx);
    const store = tx.objectStore(KEYS);
    let wrote = false;
    const read = store.get(DEVICE);
    read.onsuccess = () => {
      const now = read.result as PcRecord | undefined;
      if (
        !now ||
        !sameBytes(now.credentialId, seen.credentialId) ||
        !sameBytes(now.blob, seen.blob)
      ) {
        return;
      }
      store.put({ ...now, backupState });
      wrote = true;
    };
    await done;
    return wrote;
  }

  async delete(): Promise<void> {
    const tx = await this.connection.transaction(KEYS, 'readwrite');
    const done = idbCommitted(tx);
    tx.objectStore(KEYS).delete(DEVICE);
    await done;
  }

  async close(): Promise<void> {
    await this.connection.close();
  }
}

/**
 * The open space: the core's key and the events that close it. Built only by {@link createPcSpace} and
 * {@link openPcSpace}.
 */
export class PcSpace {
  private disposeListeners: (() => void) | null;
  /** False once closed: the core's handle is freed then, so it is never asked again. */
  private held = true;

  constructor(
    private readonly key: PcKeyHandle,
    /** The record behind it, for the screens (the sync sentence reads the flags). */
    readonly record: PcRecord,
    private readonly onClosed?: () => void
  ) {
    const close = () => this.close('page');
    const hidden = () => {
      if (document.visibilityState === 'hidden') this.close('hidden');
    };
    window.addEventListener('pagehide', close);
    document.addEventListener('visibilitychange', hidden);
    this.disposeListeners = () => {
      window.removeEventListener('pagehide', close);
      document.removeEventListener('visibilitychange', hidden);
    };
    // A tab already hidden at the moment of opening (a slow passkey prompt, a switch while it ran)
    // never fires the event again: close at once.
    if (document.visibilityState === 'hidden') this.close('hidden');
  }

  get isOpen(): boolean {
    return this.held;
  }

  /**
   * Runs `use` with the device, derived on demand and freed when `use` ends: no handle outlives the
   * call, so closing the space leaves no derived key behind except while a call is in flight (an
   * `async` one holds it until it settles). After {@link close} this is refused as `locked`, the
   * code the phone's own space uses for a closed space.
   */
  async withDevice<T>(
    use: (device: ReturnType<PcKeyHandle['device']>) => T | Promise<T>
  ): Promise<T> {
    if (!this.held) throw new VssError('locked');
    const device = judged(() => this.key.device());
    try {
      return await use(device);
    } finally {
      device.free();
    }
  }

  /** Drops and zeroes the secret. Idempotent; `why` is only for the log. */
  close(why: 'route' | 'page' | 'hidden' = 'route'): void {
    if (!this.held) return;
    this.held = false;
    Log.i('VSS', `the PC space closes (${why})`);
    this.disposeListeners?.();
    this.disposeListeners = null;
    this.key.close();
    this.key.free();
    this.onClosed?.();
  }
}

/** The PC store of the signed-in account, or a `no-session` refusal: nobody to keep a device for. */
function recordsOfCurrentAccount(): PcRecordStore {
  const userId = currentUserId();
  if (!userId) {
    Log.w('VSS', 'no signed-in account - the PC space cannot be reached');
    throw new VssError('no-session');
  }
  return new PcRecordStore(userId);
}

/** Whether two byte strings are equal (neither is secret: an id and a wrapped blob). */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** Zero-fills what the authenticator gave, whatever happened to it. */
function wiped<T>(bytes: Uint8Array, run: () => T): T {
  try {
    return run();
  } finally {
    bytes.fill(0);
  }
}

/**
 * Whether this browser can hold a PC space at all, and whether a device already exists here. `none`:
 * the gesture is next; `held`: an assertion opens it; `unsupported`: the one refusal sentence.
 */
export async function pcSpaceState(): Promise<'unsupported' | 'none' | 'held'> {
  if (!webAuthnPresent()) return 'unsupported';
  const records = recordsOfCurrentAccount();
  try {
    return (await records.get()) ? 'held' : 'none';
  } finally {
    await records.close();
  }
}

/** What the caller hands {@link createPcSpace}. */
export interface CreateOptions {
  /** The account's name as the operating system's passkey list should show it. */
  accountLabel: string;
  onClosed?: () => void;
}

/**
 * Makes this PC's device: a passkey, a new secret wrapped under its PRF output, the record stored. The
 * passkey comes FIRST so that no unfinished ceremony leaves an orphan device in a chain. Refuses a
 * browser or an authenticator without PRF (`pc-no-prf`), and never replaces a device already held
 * (`pc-already-held`, also when two creations race: the record is added, not overwritten).
 * Re-pairing deletes the device first ({@link forgetPcDevice}). A creation that loses the race leaves
 * one unused passkey in the authenticator's own list (named for the account); the design says so.
 */
export async function createPcSpace(options: CreateOptions): Promise<PcSpace> {
  Log.d('VSS', 'createPcSpace');
  const records = recordsOfCurrentAccount();
  try {
    if (await records.get()) {
      Log.w('VSS', 'a PC device is already held here - creation refused');
      throw new VssError('pc-already-held');
    }
    const wasm = await vssEngine();
    const made = await makePasskey(wasm.vss_pc_prf_input(), options.accountLabel);
    const key = wiped(made.prf, () =>
      judged(() => wasm.VssPcKey.create(made.prf, made.credentialId, records.userId))
    );
    const record: PcRecord = {
      key: DEVICE,
      credentialId: made.credentialId,
      blob: key.blob(),
      backupEligible: made.backupEligible,
      backupState: made.backupState,
      createdAt: Date.now(),
    };
    try {
      await records.add(record);
    } catch (e) {
      key.close();
      key.free();
      throw e;
    }
    Log.i('VSS', 'a PC device was made and stored');
    return new PcSpace(key, record, options.onClosed);
  } finally {
    await records.close();
  }
}

/**
 * Opens the stored device with one assertion. `pc-no-key` when none is held, `pc-wrong-passkey` when
 * the assertion's output is not the one the blob was wrapped with (another authenticator, or the
 * record was altered: the AEAD cannot tell which, and says one thing). The backup state is refreshed
 * from each assertion: a passkey synced since its creation says so.
 */
export async function openPcSpace(onClosed?: () => void): Promise<PcSpace> {
  Log.d('VSS', 'openPcSpace');
  const records = recordsOfCurrentAccount();
  try {
    const record = await records.get();
    if (!record) {
      Log.w('VSS', 'no PC device is held here');
      throw new VssError('pc-no-key');
    }
    if (!webAuthnPresent()) {
      Log.w('VSS', 'no WebAuthn in this browser - the PC space cannot open');
      throw new VssError('pc-no-prf');
    }
    const wasm = await vssEngine();
    const { prf, backupState } = await assertPrf(record.credentialId, wasm.vss_pc_prf_input());
    let key;
    try {
      key = wiped(prf, () =>
        judged(() => wasm.VssPcKey.open(prf, record.credentialId, records.userId, record.blob))
      );
    } catch (e) {
      if (e instanceof VssError && e.code === 'refused') {
        Log.w('VSS', 'the passkey does not open this PC device');
        throw new VssError('pc-wrong-passkey');
      }
      throw e;
    }
    let current = record;
    if (backupState !== null && backupState !== record.backupState) {
      current = { ...record, backupState };
      try {
        const wrote = await records.refreshBackupState(record, backupState);
        Log.i(
          'VSS',
          wrote
            ? 'the passkey backup state changed since it was made - record refreshed'
            : 'the PC record changed while the prompt was up - backup state not written'
        );
      } catch (e) {
        // The space still opens: the flag is only what a sentence says, and the next entry reads it again.
        Log.w('VSS', 'the refreshed backup state could not be stored', e);
      }
    }
    return new PcSpace(key, current, onClosed);
  } finally {
    await records.close();
  }
}

/** Deletes the stored device (a lost passkey, or a re-pairing): the chain entry is removed from a phone. */
export async function forgetPcDevice(): Promise<void> {
  Log.i('VSS', 'the stored PC device is deleted');
  const records = recordsOfCurrentAccount();
  try {
    await records.delete();
  } finally {
    await records.close();
  }
}
