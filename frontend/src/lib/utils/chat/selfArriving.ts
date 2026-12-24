import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { holdsGroupState } from './groupUsability';

/**
 * THE DURABLE FACT "THE SERVER SAID ANOTHER DEVICE HOLDS MY NOTES GROUP" (`otherHolders > 0` on the
 * 409 of the self creation), kept per account. Without it every SILENT caller of `ensureSelf` (the
 * calendar's personal-layer flush, the notepad move) POSTs a create, gets the same 409 and resets the
 * catch-up overlay, for as long as the Welcome has not landed.
 *
 * It is state, never a clock: it is read by a silent open only, ends when the group is held here (a
 * Welcome landed) and is rewritten or cleared by every explicit open, which always asks the server.
 */

/** Records that the server named `groupId` as held by another device of this account. */
export function noteSelfArriving(userId: string, groupId: string): void {
  try {
    localStorage.setItem(ACCOUNT_KEY.selfArriving(userId), groupId);
  } catch (e) {
    Log.w('SELF', `the arriving self group could not be recorded: ${String(e).slice(0, 80)}`);
  }
}

/** The group id the server last said another device holds, or null. */
export function readSelfArriving(userId: string): string | null {
  try {
    return localStorage.getItem(ACCOUNT_KEY.selfArriving(userId));
  } catch (e) {
    Log.w('SELF', `the arriving self group could not be read: ${String(e).slice(0, 80)}`);
    return null;
  }
}

/** Ends the record: the group is held here, or the server's answer changed. */
export function clearSelfArriving(userId: string): void {
  try {
    localStorage.removeItem(ACCOUNT_KEY.selfArriving(userId));
  } catch (e) {
    Log.w('SELF', `the arriving self group could not be cleared: ${String(e).slice(0, 80)}`);
  }
}

/**
 * Whether a SILENT open may answer "arriving" locally: the server already said another device holds
 * the group and this device does not hold it yet. A group held here ends the record (the Welcome
 * landed), and then the open goes on as usual.
 */
export function silentOpenIsArriving(
  mls: Pick<IMlsService, 'getLocalGroups'>,
  userId: string
): boolean {
  const groupId = readSelfArriving(userId);
  if (groupId === null) return false;
  if (holdsGroupState(mls, groupId)) {
    clearSelfArriving(userId);
    return false;
  }
  Log.d('SELF', `${groupId.slice(0, 8)}... already named as held by another device - no new ask`);
  return true;
}
