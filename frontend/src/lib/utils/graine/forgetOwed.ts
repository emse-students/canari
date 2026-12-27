import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/**
 * The communities whose Graine purge is OWED on this device (audit item G-E10).
 *
 * `forgetCommunityGraine` runs inside a local purge the server has already decided. When it finds no
 * Graine runtime, or its durable seed delete fails, the community is gone from every list while its
 * seeds and its distribution groups stay - a residue nothing would come back for. Writing the
 * community id here is the way back: it is durable (survives a reload), per account, and read by
 * the next install of the Graine wiring, so the exit does not depend on a clock or on the user.
 *
 * Community ids only: no key material, no member id. An entry is removed ONLY after a purge ran to
 * its end (`settleForgetOwed`), so "owed" is a statement about the device, never about a timer.
 */

type Owed = Record<string, true>;

function readAll(userId: string): Owed {
  let raw: string | null;
  try {
    raw = localStorage.getItem(ACCOUNT_KEY.graineForgetOwed(userId));
  } catch (error) {
    console.warn(`[GRAINE] the owed-purge record could not be read: ${String(error)}`);
    return {};
  }
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.warn(
      `[GRAINE] the owed-purge record is not valid JSON - read as none: ${String(error)}`
    );
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    console.warn('[GRAINE] the owed-purge record is not an object - read as none');
    return {};
  }
  const owed: Owed = {};
  for (const [workspaceId, flag] of Object.entries(parsed)) {
    if (flag === true) owed[workspaceId] = true;
    else
      console.warn(
        `[GRAINE] the owed-purge entry of community ${workspaceId.slice(0, 8)} is malformed - dropped`
      );
  }
  return owed;
}

function writeAll(userId: string, owed: Owed): void {
  try {
    if (Object.keys(owed).length === 0)
      localStorage.removeItem(ACCOUNT_KEY.graineForgetOwed(userId));
    else localStorage.setItem(ACCOUNT_KEY.graineForgetOwed(userId), JSON.stringify(owed));
  } catch (error) {
    // Lost, and said: the residue is the one this record exists to prevent, so this is an ERROR.
    console.error(
      `[GRAINE] the owed-purge record could not be written - a purge may stay undone: ${String(error)}`
    );
  }
}

/** Records that the purge of `workspaceId` did not run to its end on this device. Idempotent. */
export function noteForgetOwed(userId: string, workspaceId: string): void {
  if (!userId || !workspaceId) return;
  const owed = readAll(userId);
  if (owed[workspaceId]) return;
  owed[workspaceId] = true;
  console.info(
    `[GRAINE] purge of community ${workspaceId.slice(0, 8)} is owed - kept for the next session wiring`
  );
  writeAll(userId, owed);
}

/** Every community whose purge this account still owes, in no particular order. */
export function forgetsOwed(userId: string): string[] {
  if (!userId) return [];
  return Object.keys(readAll(userId));
}

/** Clears the debt of `workspaceId`: call it only once a purge ran to its end. */
export function settleForgetOwed(userId: string, workspaceId: string): void {
  if (!userId) return;
  const owed = readAll(userId);
  if (!owed[workspaceId]) return;
  delete owed[workspaceId];
  writeAll(userId, owed);
}
