/**
 * The pure half of the re-notification of a refused stale background Add: which devices are asked
 * again, and the durable once-per-epoch claim that keeps a repeated refusal from waking anyone twice.
 * The service owns the reads and the send; nothing here touches a store.
 */

/** The most devices one refusal re-wakes: a bound on the fan-out, whatever the roster. */
export const RENOTIFY_MAX_DEVICES = 8;

/**
 * Garbage collection of the claim key ONLY. Correctness never reads a clock: the claim holds the
 * server epoch it was taken at and a refusal wakes only when the epoch has MOVED past it. If the key
 * expires, the next refusal at the same epoch wakes once more (bounded by the cap above).
 */
export const RENOTIFY_CLAIM_GC_SECONDS = 30 * 24 * 3600;

/** The claim key of one (group, requester): its value is the last server epoch it woke at. */
export function renotifyClaimKey(groupId: string, requesterKey: string): string {
  return `welcome_renotify:${groupId}:${requesterKey}`;
}

/**
 * Atomic compare-and-set of the claim: returns 1 and stores the epoch when it is higher than the
 * stored one (or none is stored), 0 when this epoch was already answered. KEYS[1] = claim key,
 * ARGV[1] = server epoch, ARGV[2] = GC seconds.
 */
export const RENOTIFY_CLAIM_LUA = `
local cur = tonumber(redis.call('get', KEYS[1]))
if cur and cur >= tonumber(ARGV[1]) then return 0 end
redis.call('set', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[2]))
return 1`;

/** A device of the group's roster, as the renotify reads it. */
export interface RenotifyCandidate {
  userId: string;
  deviceId: string;
}

const keyOf = (d: RenotifyCandidate) => `${d.userId.trim().toLowerCase()}:${d.deviceId}`;

/** What {@link pickRenotifyTargets} decided, with every exclusion counted so each is loggable. */
export interface RenotifyPick {
  targets: RenotifyCandidate[];
  excludedRefuser: number;
  excludedRequester: number;
  excludedStale: number;
  overCap: number;
}

/**
 * The devices to wake: active seats other than the refusing (stale) device and the requester, that
 * hold NO undelivered commit of the group (`staleDeviceKeys`, from the queue: a commit still queued
 * is a commit the device has not applied, so its epoch is behind). Deterministic order, then capped.
 */
export function pickRenotifyTargets(
  roster: RenotifyCandidate[],
  refuser: RenotifyCandidate,
  requester: RenotifyCandidate,
  staleDeviceKeys: ReadonlySet<string>,
  max: number = RENOTIFY_MAX_DEVICES
): RenotifyPick {
  const pick: RenotifyPick = {
    targets: [],
    excludedRefuser: 0,
    excludedRequester: 0,
    excludedStale: 0,
    overCap: 0,
  };
  const seen = new Set<string>();
  const eligible: RenotifyCandidate[] = [];
  for (const d of roster) {
    const key = keyOf(d);
    if (seen.has(key)) continue;
    seen.add(key);
    if (key === keyOf(refuser)) pick.excludedRefuser++;
    else if (key === keyOf(requester)) pick.excludedRequester++;
    else if (staleDeviceKeys.has(key)) pick.excludedStale++;
    else eligible.push(d);
  }
  eligible.sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
  pick.targets = eligible.slice(0, max);
  pick.overCap = Math.max(0, eligible.length - max);
  return pick;
}
