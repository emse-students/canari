/**
 * The pure half of the re-notification of a refused stale background Add: which devices are asked
 * again, and the durable once-per-epoch claim that keeps a repeated refusal from waking anyone twice.
 * The service owns the reads and the send; nothing here touches a store.
 */

/** The most devices one refusal re-wakes: a bound on the fan-out, whatever the roster. */
export const RENOTIFY_MAX_DEVICES = 8;

/** The most candidates one refusal reads a queue for (the strand check), so the reads are bounded too. */
export const RENOTIFY_MAX_READS = 16;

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
 * Releases the claim taken at epoch ARGV[1] when nothing was woken, so a later refusal at the same
 * epoch can try again; a claim since raised to a higher epoch is left alone. KEYS[1] = claim key.
 */
export const RENOTIFY_RELEASE_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end
return 0`;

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
  excludedNoToken: number;
  overCap: number;
}

/**
 * The devices to wake: active seats other than the refusing (stale) device and the requester, NOT
 * known to be behind (`staleDeviceKeys`: an undelivered commit or Welcome of the group still queued
 * for the device) and WAKEABLE (`wakeableKeys`: an Android push token - a web or iOS seat could not
 * answer the wake and must not eat the cap). Deterministic order, THEN capped.
 */
export function pickRenotifyTargets(
  roster: RenotifyCandidate[],
  refuser: RenotifyCandidate,
  requester: RenotifyCandidate,
  staleDeviceKeys: ReadonlySet<string>,
  wakeableKeys: ReadonlySet<string>,
  max: number = RENOTIFY_MAX_DEVICES
): RenotifyPick {
  const pick: RenotifyPick = {
    targets: [],
    excludedRefuser: 0,
    excludedRequester: 0,
    excludedStale: 0,
    excludedNoToken: 0,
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
    else if (!wakeableKeys.has(key)) pick.excludedNoToken++;
    else eligible.push(d);
  }
  eligible.sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
  pick.targets = eligible.slice(0, max);
  pick.overCap = Math.max(0, eligible.length - max);
  return pick;
}

/**
 * The durable "a stale refusal awaits its device's lock release" marker of (group, refusing device).
 *
 * WHY: the refusing phone holds the group's add-lock while it settles its 409, and a device woken
 * before the release finds it held and drops the request. The server cannot release that lock itself
 * (it cannot tell the acquisition), so the wake hangs on the phone's OWN release by token: the 409
 * records this marker and wakes nobody; `release-add-lock` takes it and wakes once the release
 * succeeded. The marker's expiry is garbage collection only, never the mechanism. User ids are
 * lower-cased so the two doors name the same key.
 */
export function staleRefusalMarkerKey(groupId: string, userId: string, deviceId: string): string {
  return `stale_refusal_pending:${groupId}:${userId.trim().toLowerCase()}:${deviceId}`;
}

/** GC of the marker key only: an unreleased marker is simply never taken. */
export const STALE_REFUSAL_MARKER_GC_SECONDS = 24 * 3600;

/**
 * Atomic take of the marker (KEYS[1], a SET of requesters): every member once, then the key is gone,
 * so two releases wake once. A SET, not a string: two refusals of one device for two requesters before
 * one release each keep their own entry instead of the second overwriting the first.
 */
export const STALE_REFUSAL_TAKE_LUA = `
local v = redis.call('smembers', KEYS[1])
redis.call('del', KEYS[1])
return v`;

/** The most requesters one marker holds, enforced AT ADD TIME by {@link STALE_REFUSAL_ADD_LUA}: the set is really bounded. */
export const STALE_REFUSAL_MAX_REQUESTERS = 8;

/**
 * Adds one requester to the marker set (KEYS[1]) in ONE atomic step: SADD and EXPIRE together, so a
 * failure cannot leave a member without a TTL or report a recorded marker as lost. ARGV = member,
 * max members, GC seconds. Answers the set size, or -1 when the set is full and the member is new
 * (dropped, the caller says so at warn). EACH ADD RESETS THE TTL to a full day: the expiry is garbage
 * collection only (a marker nobody releases is simply never taken), never the mechanism.
 */
export const STALE_REFUSAL_ADD_LUA = `
if redis.call('sismember', KEYS[1], ARGV[1]) == 0 and redis.call('scard', KEYS[1]) >= tonumber(ARGV[2]) then return -1 end
redis.call('sadd', KEYS[1], ARGV[1])
redis.call('expire', KEYS[1], tonumber(ARGV[3]))
return redis.call('scard', KEYS[1])`;

/**
 * What one marker member carries: the request that was refused. No epoch: the service re-reads the
 * group's epoch itself, so storing one would only invite trusting it.
 */
export interface StaleRefusalMarker {
  requesterUserId: string;
  requesterDeviceId: string;
}
