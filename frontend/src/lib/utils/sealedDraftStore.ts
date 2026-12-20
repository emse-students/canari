import { liveDeviceKey, withDeviceKeyHeld } from '$lib/db/deviceKeyGate';
import { isQuotaError } from '$lib/db/outboxBlob';
import { Log } from '$lib/utils/Log';
import { currentSignOutEpoch } from '$lib/utils/localDraftErase';
import { openSealedJson, readSealedEntry, sealJson } from '$lib/utils/sealedEntry';

/**
 * WHAT THE ACCOUNT IS TYPING THAT IS PERSONAL TEXT, KEPT ON THE DEVICE SEALED UNDER THE DEVICE KEY
 * (owner, 2026-11-30, offline rule - `docs/wiki/offline.md`): a mail being written
 * (`mail/mailLocalDraft.ts`) and the answers of a form (`forms/answersDraft.ts`) share this ONE store.
 * The plain drafts (`localDraft.ts`) stay in the clear: they are the text the server is about to hold.
 *
 * A store is built from a key builder (`ACCOUNT_KEY.*`), so the account deletion, the sign-out sweep and
 * the device key change reach its entries by their prefix. The sealed plaintext names the account, the
 * slot AND a `binding` (the mailbox a mail was written in; `''` where none) - all checked at the open: an
 * entry copied under another key, or opened under another binding, is refused and said.
 *
 * NO WRITE LANDS AFTER ITS ERASE. A write seals first, which waits behind the cipher and the device key
 * gate; a clear, an erase or a sign-out sweep that happens meanwhile must win. Each write captures the
 * slot's, the account's and the sign-out generations before it seals and checks them in the same
 * synchronous step as the write, as the remembered password does (`stillWanted`).
 *
 * AN ENTRY THAT WILL NOT OPEN is removed for a draft (a convenience: losing it loses keystrokes), but
 * PARKED for a kind whose entry is a promise to the reader (`unopenable: 'park'`, the mail outbox: an
 * owed send is never dropped without the reader seeing it). A parked entry stays where it is, reported
 * by {@link SealedDraftStore.read} as `unopenable`, until the reader discards it or the account's data
 * is erased.
 */

/** Which kind of sealed draft a store holds. */
export interface SealedDraftKind {
  /** The key of one slot of one account (an `ACCOUNT_KEY` builder). */
  keyOf(userId: string, slot: string): string;
  /** A short name for the log lines; never a content. */
  label: string;
  /** What becomes of an entry that will not open: `remove` (the default) or `park` (kept, reported). */
  unopenable?: 'remove' | 'park';
}

/**
 * What a write came to: `written`; `superseded` (a clear, an erase or a sign-out won meanwhile);
 * `quota` (the browser refused it for room, typed by the error's NAME); `failed` (anything else).
 */
export type SealedWrite = 'written' | 'superseded' | 'quota' | 'failed';

/** What a read found: the value, nothing, or an entry that is there and will not open (parked). */
type SealedRead =
  | { state: 'kept'; value: unknown }
  | { state: 'absent' }
  | { state: 'unopenable' }
  /** The entry could not be examined now (no device key held, the cipher down): it says NOTHING about the entry. */
  | { state: 'unreadable' };

/** The entry points of one kind of sealed draft. */
export interface SealedDraftStore {
  /** Keeps `value`, sealed, and says what the write came to. */
  write(
    userId: string,
    deviceKeyB64: string,
    slot: string,
    binding: string,
    value: unknown,
    store?: Storage
  ): Promise<SealedWrite>;
  /** {@link SealedDraftStore.write}, as whether it was written. */
  save(
    userId: string,
    deviceKeyB64: string,
    slot: string,
    binding: string,
    value: unknown,
    store?: Storage
  ): Promise<boolean>;
  /** What `slot` holds for `binding`. A refused entry is removed, or parked, and said. */
  read(
    userId: string,
    deviceKeyB64: string,
    slot: string,
    binding: string,
    store?: Storage
  ): Promise<SealedRead>;
  /** The kept value of `slot` for `binding`, or `null` (absent, removed or parked). */
  load(
    userId: string,
    deviceKeyB64: string,
    slot: string,
    binding: string,
    store?: Storage
  ): Promise<unknown | null>;
  /** Forgets one slot, and wins over a write in flight. */
  clear(userId: string, slot: string, store?: Storage): void;
  /** Every key of `userId`'s kept entries. */
  keys(userId: string, store?: Storage): string[];
  /** Forgets every entry of `userId`, and wins over every write in flight. Returns the keys removed. */
  erase(userId: string, store?: Storage): string[];
  /**
   * Re-seals every entry of `userId` from the old device key to the new one (idempotent). Each entry
   * is its own attempt: one that throws is logged and left, and the next one goes on.
   */
  reseal(
    userId: string,
    oldDeviceKeyB64: string,
    newDeviceKeyB64: string,
    log: (msg: string) => void,
    store?: Storage
  ): Promise<void>;
}

/** The sealed plaintext. */
interface Payload {
  userId: string;
  slot: string;
  binding: string;
  value: unknown;
}

function isPayload(raw: unknown): raw is Payload {
  if (typeof raw !== 'object' || raw === null) return false;
  const p = raw as Record<string, unknown>;
  return (
    typeof p.userId === 'string' &&
    typeof p.slot === 'string' &&
    typeof p.binding === 'string' &&
    'value' in p
  );
}

/** Builds the store of one kind of sealed draft. */
export function sealedDraftStore(kind: SealedDraftKind): SealedDraftStore {
  const parks = kind.unopenable === 'park';
  const slotGeneration = new Map<string, number>();
  const accountGeneration = new Map<string, number>();
  const slotGen = (key: string) => slotGeneration.get(key) ?? 0;
  const accountGen = (userId: string) => accountGeneration.get(userId) ?? 0;
  // Slots whose keeping was already said: a write lands on every keystroke, so the DECISION (a
  // composition is kept here) is logged once per slot, and again only after a clear, an erase or a
  // failure ended it. NOISE IS NEVER ACCEPTABLE (CLAUDE.md): a line per keystroke hides the next defect.
  const announced = new Set<string>();
  const bumpSlot = (key: string) => slotGeneration.set(key, slotGen(key) + 1);

  const keys = (userId: string, store: Storage = localStorage): string[] => {
    const prefix = kind.keyOf(userId, '');
    const found: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key?.startsWith(prefix)) found.push(key);
    }
    return found;
  };

  /** An entry that will not open: removed, or parked where it is, and said either way. */
  const refuse = (store: Storage, key: string, why: string): SealedRead => {
    if (parks) {
      Log.w('SEALED-DRAFT', `ERROR: a kept ${kind.label} ${why} - parked`);
      return { state: 'unopenable' };
    }
    Log.w('SEALED-DRAFT', `ERROR: a kept ${kind.label} ${why} - removed`);
    store.removeItem(key);
    return { state: 'absent' };
  };

  const write = async (
    userId: string,
    deviceKeyB64: string,
    slot: string,
    binding: string,
    value: unknown,
    store: Storage = localStorage
  ): Promise<SealedWrite> => {
    const key = kind.keyOf(userId, slot);
    const slotAt = slotGen(key);
    const accountAt = accountGen(userId);
    const epochAt = currentSignOutEpoch();
    try {
      return await withDeviceKeyHeld(userId, async (): Promise<SealedWrite> => {
        const entry = await sealJson(
          { userId, slot, binding, value } satisfies Payload,
          liveDeviceKey(deviceKeyB64)
        );
        if (
          slotGen(key) !== slotAt ||
          accountGen(userId) !== accountAt ||
          currentSignOutEpoch() !== epochAt
        ) {
          announced.delete(key);
          Log.d('SEALED-DRAFT', `${kind.label}: erased while it was sealed - not written`);
          return 'superseded';
        }
        try {
          store.setItem(key, JSON.stringify(entry));
        } catch (err) {
          if (!isQuotaError(err)) throw err;
          announced.delete(key);
          Log.w('SEALED-DRAFT', `ERROR: no room left on this device to keep a ${kind.label}`);
          return 'quota';
        }
        if (!announced.has(key)) {
          announced.add(key);
          Log.d('SEALED-DRAFT', `${kind.label}: kept on this device`);
        }
        return 'written';
      });
    } catch (err) {
      announced.delete(key);
      Log.w('SEALED-DRAFT', `ERROR: ${kind.label} could not be kept on this device`, err);
      return 'failed';
    }
  };

  const read = async (
    userId: string,
    deviceKeyB64: string,
    slot: string,
    binding: string,
    store: Storage = localStorage
  ): Promise<SealedRead> => {
    const key = kind.keyOf(userId, slot);
    try {
      return await withDeviceKeyHeld(userId, async (): Promise<SealedRead> => {
        const entry = readSealedEntry(store, key);
        if (entry === 'absent') return { state: 'absent' };
        if (entry === 'foreign') return refuse(store, key, 'is not an entry this build wrote');
        const payload = await openSealedJson(entry, liveDeviceKey(deviceKeyB64));
        if (!isPayload(payload)) return refuse(store, key, 'does not open under the device key');
        if (payload.userId !== userId || payload.slot !== slot || payload.binding !== binding) {
          return refuse(store, key, 'belongs to another account, slot or mailbox');
        }
        Log.i('SEALED-DRAFT', `a kept ${kind.label} is restored from this device`);
        return { state: 'kept', value: payload.value };
      });
    } catch (err) {
      // The device key could not be held (locked, cipher down): the entry is left untouched and is
      // read again at the next call, so it is neither removed nor parked here.
      Log.w('SEALED-DRAFT', `ERROR: the kept ${kind.label} could not be read`, err);
      return { state: 'unreadable' };
    }
  };

  return {
    keys,
    write,
    read,

    async save(userId, deviceKeyB64, slot, binding, value, store = localStorage) {
      return (await write(userId, deviceKeyB64, slot, binding, value, store)) === 'written';
    },

    async load(userId, deviceKeyB64, slot, binding, store = localStorage) {
      const found = await read(userId, deviceKeyB64, slot, binding, store);
      return found.state === 'kept' ? found.value : null;
    },

    clear(userId, slot, store = localStorage) {
      const key = kind.keyOf(userId, slot);
      bumpSlot(key);
      announced.delete(key);
      if (store.getItem(key) === null) return;
      store.removeItem(key);
      Log.d('SEALED-DRAFT', `${kind.label}: cleared`);
    },

    erase(userId, store = localStorage) {
      accountGeneration.set(userId, accountGen(userId) + 1);
      const removed = keys(userId, store);
      for (const key of removed) {
        store.removeItem(key);
        announced.delete(key);
      }
      if (removed.length > 0) Log.d('SEALED-DRAFT', `${kind.label}: ${removed.length} erased`);
      return removed;
    },

    async reseal(userId, oldDeviceKeyB64, newDeviceKeyB64, log, store = localStorage) {
      const drop = (key: string, why: string) => {
        if (parks) {
          log(`[SEALED-DRAFT] ERROR: a kept ${kind.label} ${why} - parked`);
          return;
        }
        store.removeItem(key);
        log(`[SEALED-DRAFT] ERROR: a kept ${kind.label} ${why} - removed`);
      };
      for (const key of keys(userId, store)) {
        // One entry is one attempt: a throw (a cipher failure, a full storage) is that entry's alone.
        try {
          const entry = readSealedEntry(store, key);
          if (entry === 'absent') continue;
          if (entry === 'foreign') {
            drop(key, 'is not an entry this build wrote');
            continue;
          }
          // A clear, an erase or a sign-out that lands while the entry is open and sealed must win:
          // the generations are captured before the first await and checked in the step that writes.
          const slotAt = slotGen(key);
          const accountAt = accountGen(userId);
          const epochAt = currentSignOutEpoch();
          const underOld = await openSealedJson(entry, oldDeviceKeyB64);
          if (isPayload(underOld)) {
            const sealed = await sealJson(underOld, newDeviceKeyB64);
            if (
              slotGen(key) !== slotAt ||
              accountGen(userId) !== accountAt ||
              currentSignOutEpoch() !== epochAt
            ) {
              log(
                `[SEALED-DRAFT] a kept ${kind.label} was erased while it was re-sealed - not written back`
              );
              continue;
            }
            store.setItem(key, JSON.stringify(sealed));
            log(`[SEALED-DRAFT] a kept ${kind.label} is re-sealed under the new device key`);
            continue;
          }
          if (isPayload(await openSealedJson(entry, newDeviceKeyB64))) continue;
          drop(key, 'opens under neither key');
        } catch (err) {
          // Left as it is, under the old key: a parked kind reports it unopenable at its next read,
          // a draft kind removes it then.
          log(`[SEALED-DRAFT] ERROR: a kept ${kind.label} could not be re-sealed: ${String(err)}`);
        }
      }
    },
  };
}
