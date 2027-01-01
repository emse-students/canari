/**
 * The nickname a member's latest plaintext answer says and no record or journaled intent carries yet
 * (N4 preparation). DURABLE, per account: any tab of this origin, and a later launch, reads it, so an
 * edit made in a follower tab, before the app was killed, or whose write ended before its intent was
 * journaled is not lost. The resume of the state writes seals it (`stateWriter.ts`).
 *
 * The nickname rests SEALED under the device key (the journal it sits beside holds ciphertext only);
 * the community, the member row id and the plaintext revision are clear. One entry per member: the
 * answer with the highest revision wins.
 */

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

/**
 * Keeps a member's wanted nickname. An entry of a HIGHER revision stays: a late answer never replaces
 * a newer one. Never rejects.
 */
export async function saveWantedNickname(
  userId: string,
  deviceKey: string,
  wanted: WantedNickname
): Promise<void> {
  const short = wanted.memberId.slice(0, 8);
  console.debug(`[STATE] keeping the wanted nickname of member ${short}`);
  try {
    const sealed = await sealBytes(
      new TextEncoder().encode(JSON.stringify({ n: wanted.nickname })),
      deviceKey
    );
    // Read AFTER the seal: nothing awaits between this read and the write.
    const all = readAll(userId);
    const held = all[wanted.workspaceId]?.[wanted.memberId];
    if (held && held.plainRev > wanted.plainRev) {
      console.info(`[STATE] a newer nickname of member ${short} is already wanted, kept`);
      return;
    }
    (all[wanted.workspaceId] ??= {})[wanted.memberId] = {
      plainRev: wanted.plainRev,
      iv: toBase64(sealed.iv),
      cipherText: toBase64(sealed.cipherText),
    };
    writeAll(userId, all);
  } catch (error) {
    console.error(`[STATE] the wanted nickname of member ${short} was not kept: ${String(error)}`);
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
 * Opens a member's wanted entry. An entry that does not open (the device key changed since) can never
 * be sealed: it is dropped and said, and the plaintext stays the authority.
 */
export async function openWantedNickname(
  userId: string,
  deviceKey: string,
  workspaceId: string,
  memberId: string
): Promise<WantedNickname | null> {
  const held = readAll(userId)[workspaceId]?.[memberId];
  if (!held) return null;
  const bytes = await openSealedBytes(fromBase64(held.cipherText), fromBase64(held.iv), deviceKey);
  if (!bytes) {
    console.warn(
      `[STATE] the wanted nickname of member ${memberId.slice(0, 8)} does not open under this device key: dropped`
    );
    dropWantedNickname(userId, workspaceId, memberId, held.plainRev);
    return null;
  }
  const { n } = JSON.parse(new TextDecoder().decode(bytes)) as { n: string | null };
  return { workspaceId, memberId, nickname: n, plainRev: held.plainRev };
}

/** Drops a member's wanted entry unless it is newer than `upToRev`. */
export function dropWantedNickname(
  userId: string,
  workspaceId: string,
  memberId: string,
  upToRev: number
): void {
  const all = readAll(userId);
  const held = all[workspaceId]?.[memberId];
  if (!held || held.plainRev > upToRev) return;
  delete all[workspaceId][memberId];
  if (Object.keys(all[workspaceId]).length === 0) delete all[workspaceId];
  console.debug(`[STATE] the wanted nickname of member ${memberId.slice(0, 8)} is settled`);
  writeAll(userId, all);
}

/** Drops every wanted entry of a community (it left this device). */
export function forgetWantedNicknamesOf(userId: string, workspaceId: string): void {
  forgetWorkspaceRecord(userId, workspaceId, readAll, (id, records) => void writeAll(id, records));
}
