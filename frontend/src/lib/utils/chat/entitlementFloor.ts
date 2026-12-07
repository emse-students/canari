/**
 * THE ENTITLEMENT FLOOR - THE SERVER INSTANT AT WHICH THIS DEVICE'S LATEST ENTITLEMENT STARTED
 * (docs/wiki/protocols/history-reconciliation.md, "The entitlement floor").
 *
 * A device that is admitted to a group - the first time on a fresh install after a revocation wipe,
 * or again after an eviction - can never read a frame of an epoch it was not a member of: those
 * frames fail with `past-epoch-application`, and that failure is a fact about the device's
 * ENTITLEMENT, not a loss of something it was owed. Without a floor the replay and the live path
 * cannot tell the two apart and raise a reconciliation for every such frame.
 *
 * So processing a Welcome writes, per group, the server instant the Welcome was queued at (the one
 * clock chat-delivery owns: `deliveryMeta.queuedCreatedAt`). A frame whose server time is at or
 * below it was queued before the device was admitted, and is pre-entitlement. NO CLOCK DECIDES
 * ANYTHING HERE: the instant is a fact the server stamped, written once per admission and compared
 * with another server stamp, never a timer and never the device's own wall clock.
 *
 * Max-merged: a floor only ever rises, so a redelivered or reordered older Welcome cannot lower it.
 * Durable (`localStorage`, per account) because the question outlives the page. Bounded as a FIFO
 * ({@link ENTITLEMENT_FLOOR_LIMIT}); a group pushed out simply loses the refinement and keeps
 * today's classification until its next Welcome. Wiped with the account (`accountLocalKeys.ts`).
 */
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/** How many groups keep a floor - far above the conversations of one account. */
export const ENTITLEMENT_FLOOR_LIMIT = 512;

type Floors = Record<string, number>;

function read(account: string): Floors {
  try {
    const raw = localStorage.getItem(ACCOUNT_KEY.entitlementFloor(account.toLowerCase()));
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Floors = {};
    for (const [group, at] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof at === 'number' && Number.isFinite(at) && at > 0) out[group] = at;
    }
    return out;
  } catch (e) {
    console.error(
      `[ENTITLEMENT] floor store unreadable - read as empty: ${String(e).slice(0, 120)}`
    );
    return {};
  }
}

function write(account: string, floors: Floors): boolean {
  try {
    const entries = Object.entries(floors).slice(-ENTITLEMENT_FLOOR_LIMIT);
    localStorage.setItem(
      ACCOUNT_KEY.entitlementFloor(account.toLowerCase()),
      JSON.stringify(Object.fromEntries(entries))
    );
    return true;
  } catch (e) {
    console.error(`[ENTITLEMENT] floor not written: ${String(e).slice(0, 120)}`);
    return false;
  }
}

/**
 * Records that `account` was admitted to `groupId` at server instant `admittedAtMs` (ms). Keeps the
 * higher of the stored and the new instant. An absent or invalid instant is said and ignored: a
 * Welcome delivered without server metadata gives no floor, and the group keeps today's behaviour.
 */
export function noteEntitlementFloor(
  account: string,
  groupId: string,
  admittedAtMs: number | null | undefined
): void {
  if (typeof admittedAtMs !== 'number' || !Number.isFinite(admittedAtMs) || admittedAtMs <= 0) {
    console.warn(
      `[ENTITLEMENT] ${groupId.slice(0, 8)}... admitted with no server instant - no floor written`
    );
    return;
  }
  const floors = read(account);
  const held = floors[groupId];
  if (held !== undefined && held >= admittedAtMs) {
    console.log(
      `[ENTITLEMENT] ${groupId.slice(0, 8)}... floor kept at ${held} (admission at ${admittedAtMs} is not newer)`
    );
    return;
  }
  // Re-inserted last so the FIFO bound drops the oldest group, not the one just admitted.
  delete floors[groupId];
  floors[groupId] = admittedAtMs;
  if (!write(account, floors)) return;
  console.log(`[ENTITLEMENT] ${groupId.slice(0, 8)}... entitlement starts at ${admittedAtMs}`);
}

/** The floor of `groupId` for `account` (server ms), or `null` when none was ever written. */
export function entitlementFloorOf(account: string, groupId: string): number | null {
  return read(account)[groupId] ?? null;
}

/**
 * Whether a frame queued at server instant `serverMs` precedes `account`'s entitlement to
 * `groupId`. `false` when there is no floor or no instant: the question then keeps its old answer.
 */
export function isBeforeEntitlement(
  account: string,
  groupId: string,
  serverMs: number | null | undefined
): boolean {
  if (typeof serverMs !== 'number' || !Number.isFinite(serverMs)) return false;
  const floor = entitlementFloorOf(account, groupId);
  return floor !== null && serverMs <= floor;
}
