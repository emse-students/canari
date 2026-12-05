import { liveDeviceKey, withDeviceKeyHeld } from '$lib/db/deviceKeyGate';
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
 */

/** Which kind of sealed draft a store holds. */
export interface SealedDraftKind {
  /** The key of one slot of one account (an `ACCOUNT_KEY` builder). */
  keyOf(userId: string, slot: string): string;
  /** A short name for the log lines; never a content. */
  label: string;
}

/** The entry points of one kind of sealed draft. */
export interface SealedDraftStore {
  /** Keeps `value`, sealed. Resolves whether it was written (`false`: erased meanwhile, or failed). */
  save(
    userId: string,
    deviceKeyB64: string,
    slot: string,
    binding: string,
    value: unknown,
    store?: Storage
  ): Promise<boolean>;
  /** The kept value of `slot` for `binding`, or `null`. A refused entry is removed and said. */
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
  /** Re-seals every entry of `userId` from the old device key to the new one (idempotent). */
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
  const slotGeneration = new Map<string, number>();
  const accountGeneration = new Map<string, number>();
  const slotGen = (key: string) => slotGeneration.get(key) ?? 0;
  const accountGen = (userId: string) => accountGeneration.get(userId) ?? 0;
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

  return {
    keys,

    async save(userId, deviceKeyB64, slot, binding, value, store = localStorage) {
      const key = kind.keyOf(userId, slot);
      const slotAt = slotGen(key);
      const accountAt = accountGen(userId);
      const epochAt = currentSignOutEpoch();
      try {
        return await withDeviceKeyHeld(userId, async () => {
          const entry = await sealJson(
            { userId, slot, binding, value } satisfies Payload,
            liveDeviceKey(deviceKeyB64)
          );
          if (
            slotGen(key) !== slotAt ||
            accountGen(userId) !== accountAt ||
            currentSignOutEpoch() !== epochAt
          ) {
            Log.d('SEALED-DRAFT', `${kind.label}: erased while it was sealed - not written`);
            return false;
          }
          store.setItem(key, JSON.stringify(entry));
          Log.d('SEALED-DRAFT', `${kind.label}: kept on this device`);
          return true;
        });
      } catch (err) {
        Log.w('SEALED-DRAFT', `ERROR: ${kind.label} could not be kept on this device`, err);
        return false;
      }
    },

    async load(userId, deviceKeyB64, slot, binding, store = localStorage) {
      const key = kind.keyOf(userId, slot);
      try {
        return await withDeviceKeyHeld(userId, async () => {
          const entry = readSealedEntry(store, key);
          if (entry === 'absent') return null;
          if (entry === 'foreign') {
            Log.w(
              'SEALED-DRAFT',
              `ERROR: a kept ${kind.label} is not an entry this build wrote - removed`
            );
            store.removeItem(key);
            return null;
          }
          const payload = await openSealedJson(entry, liveDeviceKey(deviceKeyB64));
          if (!isPayload(payload)) {
            Log.w(
              'SEALED-DRAFT',
              `ERROR: a kept ${kind.label} does not open under the device key - removed`
            );
            store.removeItem(key);
            return null;
          }
          if (payload.userId !== userId || payload.slot !== slot || payload.binding !== binding) {
            Log.w(
              'SEALED-DRAFT',
              `ERROR: a kept ${kind.label} belongs to another account, slot or mailbox - refused and removed`
            );
            store.removeItem(key);
            return null;
          }
          Log.i('SEALED-DRAFT', `a kept ${kind.label} is restored from this device`);
          return payload.value;
        });
      } catch (err) {
        Log.w('SEALED-DRAFT', `ERROR: the kept ${kind.label} could not be read`, err);
        return null;
      }
    },

    clear(userId, slot, store = localStorage) {
      const key = kind.keyOf(userId, slot);
      bumpSlot(key);
      if (store.getItem(key) === null) return;
      store.removeItem(key);
      Log.d('SEALED-DRAFT', `${kind.label}: cleared`);
    },

    erase(userId, store = localStorage) {
      accountGeneration.set(userId, accountGen(userId) + 1);
      const removed = keys(userId, store);
      for (const key of removed) store.removeItem(key);
      if (removed.length > 0) Log.d('SEALED-DRAFT', `${kind.label}: ${removed.length} erased`);
      return removed;
    },

    async reseal(userId, oldDeviceKeyB64, newDeviceKeyB64, log, store = localStorage) {
      for (const key of keys(userId, store)) {
        const entry = readSealedEntry(store, key);
        if (entry === 'absent') continue;
        if (entry === 'foreign') {
          store.removeItem(key);
          log(
            `[SEALED-DRAFT] ERROR: a kept ${kind.label} is not an entry this build wrote - removed`
          );
          continue;
        }
        // A clear, an erase or a sign-out that lands while the entry is open and sealed must win: the
        // generations are captured before the first await and checked in the step that writes.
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
        store.removeItem(key);
        log(`[SEALED-DRAFT] ERROR: a kept ${kind.label} opens under neither key - removed`);
      }
    },
  };
}
