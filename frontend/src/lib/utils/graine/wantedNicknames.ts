/**
 * The nickname a member's latest plaintext answer says, still to be sealed after an EARLIER write of
 * the same member (N4 preparation). No imports on purpose: the sign-out resets it.
 */

/** A wanted nickname and the two flags that keep a re-seal from doubling a write. */
export interface WantedNickname {
  workspaceId: string;
  memberId: string;
  nickname: string | null;
  plainRev: number;
  /** The account that made the edit; a write for another account is refused by the writer. */
  userId?: string;
  /** A write of this entry is running: an end heard meanwhile is recorded, never acted on twice. */
  inFlight: boolean;
  /** An earlier write ended while this entry's own write was in flight: one more attempt is owed. */
  endedDuringFlight: boolean;
}

const wanted = new Map<string, WantedNickname>();

/** The key of a member's wanted entry. */
export const wantedKey = (workspaceId: string, memberId: string): string =>
  `${workspaceId.toLowerCase()}|${memberId.toLowerCase()}`;

/** The wanted entry of a member, if any. */
export function getWanted(key: string): WantedNickname | undefined {
  return wanted.get(key);
}

/** Sets (replaces) a member's wanted entry: the latest answer wins. */
export function setWanted(key: string, entry: WantedNickname): void {
  wanted.set(key, entry);
}

/** Drops a member's wanted entry. */
export function deleteWanted(key: string): void {
  wanted.delete(key);
}

/** Drops every wanted entry of a community (it left this device). */
export function forgetWantedNicknamesOf(workspaceId: string): void {
  const prefix = `${workspaceId.toLowerCase()}|`;
  for (const key of wanted.keys()) if (key.startsWith(prefix)) wanted.delete(key);
}

/** Forgets every wanted nickname (tests, sign-out). */
export function resetWantedNicknames(): void {
  wanted.clear();
}
