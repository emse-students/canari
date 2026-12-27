import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/**
 * The communities whose Graine purge is OWED on this device (audit item G-E10).
 *
 * `forgetCommunityGraine` runs inside a local purge the server has already decided. When it finds no
 * Graine runtime, or its purge cannot run to its end, the community is gone from every list while
 * its seeds and its distribution groups stay - a residue nothing would come back for. Writing the
 * community id here is the way back: it is durable (survives a reload), per account, and read by
 * the next install of the Graine wiring, so the exit does not depend on a clock or on the user.
 *
 * Community ids only: no key material, no member id. The value is the number of RETRIES that have
 * failed since the debt was written (0 when fresh): a debt that fails again is a defect that
 * accuses at ERROR level, not a retry to be believed. An entry is removed ONLY by a purge that ran
 * to its end, or because the server lists the community as HELD again (a rejoin): never by a timer.
 */

type Owed = Record<string, number>;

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
  for (const [workspaceId, attempts] of Object.entries(parsed)) {
    if (typeof attempts === 'number' && Number.isInteger(attempts) && attempts >= 0) {
      owed[workspaceId] = attempts;
    } else {
      console.warn(
        `[GRAINE] the owed-purge entry of community ${workspaceId.slice(0, 8)} is malformed - dropped`
      );
    }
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
  if (workspaceId in owed) return;
  owed[workspaceId] = 0;
  console.info(
    `[GRAINE] purge of community ${workspaceId.slice(0, 8)} is owed - kept for the next session wiring`
  );
  writeAll(userId, owed);
}

/**
 * Counts one failed retry of an owed purge and says so at ERROR level: a debt that was retried and
 * is still owed is residue the app could not remove.
 *
 * @returns the number of failed retries so far.
 */
export function noteForgetRetryFailed(userId: string, workspaceId: string): number {
  if (!userId || !workspaceId) return 0;
  const owed = readAll(userId);
  const attempts = (owed[workspaceId] ?? 0) + 1;
  owed[workspaceId] = attempts;
  writeAll(userId, owed);
  console.error(
    `[GRAINE] owed purge of community ${workspaceId.slice(0, 8)} failed again (retry ${attempts}) - its seeds may still be on this device`
  );
  return attempts;
}

/** Every community whose purge this account still owes, in no particular order. */
export function forgetsOwed(userId: string): string[] {
  if (!userId) return [];
  return Object.keys(readAll(userId));
}

/** How many retries of `workspaceId`'s owed purge have failed; null when nothing is owed for it. */
export function forgetRetriesFailed(userId: string, workspaceId: string): number | null {
  if (!userId) return null;
  return readAll(userId)[workspaceId] ?? null;
}

/**
 * Clears the debt of `workspaceId`: only after a purge ran to its end, or because the community is
 * HELD again (a rejoin makes a purge of it wrong, not merely late).
 *
 * @param reason what cleared it, for the log.
 */
export function settleForgetOwed(
  userId: string,
  workspaceId: string,
  reason: 'purged' | 'held-again' = 'purged'
): void {
  if (!userId) return;
  const owed = readAll(userId);
  if (!(workspaceId in owed)) return;
  delete owed[workspaceId];
  if (reason === 'held-again') {
    console.info(
      `[GRAINE] owed purge of community ${workspaceId.slice(0, 8)} dropped: the account holds it again`
    );
  }
  writeAll(userId, owed);
}

/**
 * Drops the debt of every community in `heldIds`: the account HOLDS them (a listing, a join, an
 * accepted invite, an admin re-adding it), and purging a held community would erase seeds received
 * after the rejoin. One read and at most one write, so a listing can call it every time.
 *
 * @returns the community ids whose debt was dropped.
 */
export function dropForgetsOwedForHeld(userId: string, heldIds: readonly string[]): string[] {
  if (!userId || heldIds.length === 0) return [];
  const owed = readAll(userId);
  const dropped = heldIds.filter((id) => id in owed);
  if (dropped.length === 0) return [];
  for (const id of dropped) {
    delete owed[id];
    console.info(
      `[GRAINE] owed purge of community ${id.slice(0, 8)} dropped: the account holds it again`
    );
  }
  writeAll(userId, owed);
  return dropped;
}
