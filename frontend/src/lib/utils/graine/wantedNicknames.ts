/**
 * The nickname a member's latest plaintext answer says and no record or journaled intent carries yet
 * (N4 preparation). DURABLE, per account: any tab of this origin, and a later launch, reads it, so an
 * edit made in a follower tab, before the app was killed, or whose write ended before its intent was
 * journaled is not lost. The resume of the state writes seals it (`stateWriter.ts`).
 *
 * The nickname rests SEALED under the device key (the journal it sits beside holds ciphertext only);
 * the community, the member row id and the plaintext revision are clear. One entry per member: the
 * answer with the highest revision wins.
 *
 * A DEVICE KEY CHANGE RE-SEALS IT ({@link resealWantedNicknames}, from `performPinChange`), and every
 * seal and open takes the device-key gate, so none runs under a key that is being retired. Every
 * read-modify-write of the stored map is ordered across tabs by a Web Lock.
 */

import { liveDeviceKey, withDeviceKeyHeld } from '$lib/db/deviceKeyGate';
import { openSealedBytes, sealBytes } from '$lib/encryption';
import { fromBase64, toBase64 } from '$lib/utils/hex';
import { ACCOUNT_KEY } from '../accountLocalKeys';
import { forgetWorkspaceRecord } from './workspaceRecords';

/** One member's nickname as the latest plaintext answer gave it. `null` is a reset. */
export interface WantedNickname {
  workspaceId: string;
  memberId: string;
  nickname: string | null;
  plainRev: number;
}

interface StoredWanted {
  plainRev: number;
  iv: string;
  cipherText: string;
}

type Wanted = Record<string, Record<string, StoredWanted>>;

function isStored(value: unknown): value is StoredWanted {
  const w = value as Partial<StoredWanted> | null;
  return (
    !!w &&
    Number.isSafeInteger(w.plainRev) &&
    typeof w.iv === 'string' &&
    typeof w.cipherText === 'string'
  );
}

function readAll(userId: string): Wanted {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(ACCOUNT_KEY.stateWantedNicknames(userId)) ?? '{}'
    );
    const out: Wanted = {};
    if (!parsed || typeof parsed !== 'object') return out;
    for (const [workspaceId, byMember] of Object.entries(parsed)) {
      if (!byMember || typeof byMember !== 'object') continue;
      for (const [memberId, entry] of Object.entries(byMember as Record<string, unknown>)) {
        if (isStored(entry)) (out[workspaceId] ??= {})[memberId] = entry;
      }
    }
    return out;
  } catch (error) {
    console.warn(`[STATE] the wanted nicknames could not be read, read as none: ${String(error)}`);
    return {};
  }
}

function writeAll(userId: string, all: Wanted): boolean {
  try {
    const key = ACCOUNT_KEY.stateWantedNicknames(userId);
    if (Object.keys(all).length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(all));
    return true;
  } catch (error) {
    console.error(`[STATE] the wanted nicknames could not be written: ${String(error)}`);
    return false;
  }
}

/** Ids are UUIDs the server writes in lower case; one spelling for every read, write and sweep. */
const norm = (id: string): string => id.toLowerCase();

/**
 * Runs a read-modify-write of the account's map with no other tab's inside it. Without Web Locks
 * (WebKitGTK, tests) there is one realm, and `fn` runs at once: `localStorage` is synchronous.
 */
function locked<T>(userId: string, fn: () => T): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (!locks || typeof locks.request !== 'function') return Promise.resolve(fn());
  return locks.request(ACCOUNT_KEY.stateWantedNicknames(userId), async () => fn()) as Promise<T>;
}

async function seal(nickname: string | null, deviceKey: string) {
  const sealed = await sealBytes(
    new TextEncoder().encode(JSON.stringify({ n: nickname })),
    deviceKey
  );
  return { iv: toBase64(sealed.iv), cipherText: toBase64(sealed.cipherText) };
}

/**
 * Keeps a member's wanted nickname. An entry of a HIGHER revision stays: a late answer never replaces
 * a newer one. Never rejects.
 */
export async function saveWantedNickname(
  userId: string,
  deviceKey: () => string,
  wanted: WantedNickname
): Promise<void> {
  const workspaceId = norm(wanted.workspaceId);
  const memberId = norm(wanted.memberId);
  const short = memberId.slice(0, 8);
  console.debug(`[STATE] keeping the wanted nickname of member ${short}`);
  try {
    // INSIDE THE GATE, so a key change in flight is waited for and the key read is the one the
    // device is under: an entry sealed with the retiring key would never open again.
    await withDeviceKeyHeld(userId, async () => {
      const sealed = await seal(wanted.nickname, liveDeviceKey(deviceKey()));
      await locked(userId, () => {
        const all = readAll(userId);
        const held = all[workspaceId]?.[memberId];
        if (held && held.plainRev > wanted.plainRev) {
          console.info(`[STATE] a newer nickname of member ${short} is already wanted, kept`);
          return;
        }
        (all[workspaceId] ??= {})[memberId] = { plainRev: wanted.plainRev, ...sealed };
        writeAll(userId, all);
      });
    });
  } catch (error) {
    console.error(`[STATE] the wanted nickname of member ${short} was not kept: ${String(error)}`);
  }
}

/**
 * Moves every wanted entry to a new device key (`performPinChange`, which holds the gate: this must
 * not take it). An entry already under the new key is left, as a resumed change finds it; one that
 * opens under neither is left and said. One entry's failure never stops the others.
 */
export async function resealWantedNicknames(
  userId: string,
  oldDeviceKeyB64: string,
  newDeviceKeyB64: string,
  log: (msg: string) => void
): Promise<void> {
  let moved = 0;
  let left = 0;
  for (const [workspaceId, byMember] of Object.entries(readAll(userId))) {
    for (const [memberId, held] of Object.entries(byMember)) {
      try {
        const iv = fromBase64(held.iv);
        const cipherText = fromBase64(held.cipherText);
        const plain = await openSealedBytes(cipherText, iv, oldDeviceKeyB64);
        if (!plain) {
          if (!(await openSealedBytes(cipherText, iv, newDeviceKeyB64))) left++;
          continue;
        }
        const sealed = await sealBytes(plain, newDeviceKeyB64);
        await locked(userId, () => {
          const all = readAll(userId);
          const current = all[workspaceId]?.[memberId];
          // Only the entry that was read: a newer one was sealed by the gate, under the live key.
          if (current?.cipherText !== held.cipherText) return;
          all[workspaceId][memberId] = {
            plainRev: held.plainRev,
            iv: toBase64(sealed.iv),
            cipherText: toBase64(sealed.cipherText),
          };
          if (writeAll(userId, all)) moved++;
        });
      } catch (error) {
        left++;
        log(
          `[DEVICEKEY_CHANGE] ERROR: a wanted nickname of member ${memberId.slice(0, 8)} was not re-sealed: ${String(error)}`
        );
      }
    }
  }
  if (moved + left > 0) {
    log(`[DEVICEKEY_CHANGE] Wanted nicknames re-sealed: ${moved}, left as they were: ${left}`);
  }
}

/** The members owed a record, with the revision each is wanted at. */
export function wantedNicknamesOf(
  userId: string
): { workspaceId: string; memberId: string; plainRev: number }[] {
  return Object.entries(readAll(userId)).flatMap(([workspaceId, byMember]) =>
    Object.entries(byMember).map(([memberId, w]) => ({
      workspaceId,
      memberId,
      plainRev: w.plainRev,
    }))
  );
}

/**
 * Opens a member's wanted entry, under the gate. An entry that cannot be read (it does not open under
 * the device's key, or is not what this module writes) can never be sealed: it is dropped and
 * accused, and the plaintext stays the authority. A failure that is not the entry's (no key, a
 * refused gate) keeps it. Never rejects.
 */
export async function openWantedNickname(
  userId: string,
  deviceKey: () => string,
  workspaceId: string,
  memberId: string
): Promise<WantedNickname | null> {
  const [workspace, member] = [norm(workspaceId), norm(memberId)];
  const short = member.slice(0, 8);
  if (!readAll(userId)[workspace]?.[member]) return null;
  try {
    return await withDeviceKeyHeld(userId, async () => {
      // READ INSIDE THE GATE: a key change waited for here re-seals the entry, and bytes read before
      // it would fail under the new key and take the re-sealed entry with them.
      const held = readAll(userId)[workspace]?.[member];
      if (!held) return null;
      const key = liveDeviceKey(deviceKey());
      let nickname: string | null;
      try {
        const iv = fromBase64(held.iv);
        const bytes = await openSealedBytes(fromBase64(held.cipherText), iv, key);
        if (!bytes) throw new Error('it does not open under this device key');
        const { n } = JSON.parse(new TextDecoder().decode(bytes)) as { n?: unknown };
        if (n !== null && typeof n !== 'string') throw new Error('it holds no nickname');
        nickname = n;
      } catch (error) {
        console.error(
          `[STATE] ACCUSATION: the wanted nickname of member ${short} is dropped: ${String(error)}`
        );
        await dropUnreadable(userId, workspace, member, held.cipherText);
        return null;
      }
      return { workspaceId: workspace, memberId: member, nickname, plainRev: held.plainRev };
    });
  } catch (error) {
    console.error(
      `[STATE] the wanted nickname of member ${short} could not be opened now, kept: ${String(error)}`
    );
    return null;
  }
}

/** Drops the entry that failed to read, and no other: a newer save of the same revision stays. */
function dropUnreadable(
  userId: string,
  workspaceId: string,
  memberId: string,
  cipherText: string
): Promise<void> {
  return locked(userId, () => {
    const all = readAll(userId);
    if (all[workspaceId]?.[memberId]?.cipherText !== cipherText) return;
    delete all[workspaceId][memberId];
    if (Object.keys(all[workspaceId]).length === 0) delete all[workspaceId];
    writeAll(userId, all);
  });
}

/** Drops a member's wanted entry unless it is newer than `upToRev` (read again under the lock). */
export function dropWantedNickname(
  userId: string,
  workspaceId: string,
  memberId: string,
  upToRev: number
): Promise<void> {
  const [workspace, member] = [norm(workspaceId), norm(memberId)];
  return locked(userId, () => {
    const all = readAll(userId);
    const held = all[workspace]?.[member];
    if (!held || held.plainRev > upToRev) return;
    delete all[workspace][member];
    if (Object.keys(all[workspace]).length === 0) delete all[workspace];
    console.debug(`[STATE] the wanted nickname of member ${member.slice(0, 8)} is settled`);
    writeAll(userId, all);
  });
}

/** Drops every wanted entry of a community (it left this device). */
export function forgetWantedNicknamesOf(userId: string, workspaceId: string): Promise<void> {
  return locked(userId, () =>
    forgetWorkspaceRecord(
      userId,
      norm(workspaceId),
      readAll,
      (id, records) => void writeAll(id, records)
    )
  );
}
