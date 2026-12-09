import type { StoredObject } from './storage.service';

/**
 * THE ORPHAN RECLAIM PLAN: which stored objects the index PROVES nobody owns.
 *
 * An object can outlive its index entry two ways, and both strand bytes the sweep (it only iterates
 * the index) can never see again:
 *  - `untracked`: no entry at all - the entry was trimmed after a failed delete, or an upload wrote
 *    the object and never registered it;
 *  - `tombstoned`: the entry says purged and the object is still there - a delete failed.
 *
 * THE ALLOWLIST (a destructive control names what it may touch, never what it may not): an object is
 * planned for deletion ONLY when ALL of these hold, each one a fact read from the index or the store,
 * never a guess:
 *  - its key has the shape of a media id (a UUID), so upload staging parts, sidecars and the `live/`
 *    folder are never matched;
 *  - the store dates it, and it is older than {@link ORPHAN_GRACE_MS}: an upload in flight has stored
 *    its object and not yet registered it, and a session may take hours;
 *  - the index has NO entry for it (`untracked`), or an entry that is a settled tombstone
 *    (`purgedAt` set, no delete owed - an owed one is the sweep's own retry).
 * A live entry of ANY class keeps its object, whatever the object looks like.
 *
 * ALSO A CIRCUIT BREAKER, because "no entry" is only evidence while the index is the truth: an index
 * that failed to load, or was restored empty, would read every object as an orphan. {@link planOrphanReclaim}
 * refuses to apply when the untracked share is implausible ({@link ORPHAN_MAX_SHARE}) - the state is
 * then not known to be an ordinary stranding, and the report says so instead of deleting.
 */

/** UUID v4, the shape of every media id the service mints (mirrors the service's own guard). */
const MEDIA_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** An object younger than this is never reclaimed: an upload may still be about to register it. */
export const ORPHAN_GRACE_MS = 48 * 60 * 60 * 1000;

/** The most one run deletes, so a surprise is bounded and the rest waits for the next run. */
export const ORPHAN_MAX_PER_RUN = 500;

/** Above this share of the bucket, "untracked" is read as a damaged index, not as orphans. */
export const ORPHAN_MAX_SHARE = 0.2;

/** Below this many untracked objects the share test does not apply (a tiny bucket is all noise). */
export const ORPHAN_SHARE_FLOOR = 25;

/** What the index says about one id: no entry, a live one, or a tombstone (and whether a delete is owed). */
export type IndexVerdict = 'absent' | 'live' | 'tombstone' | 'tombstone-owed';

export interface OrphanReclaimPlan {
  /** Objects to delete, with why, oldest-listed first, capped at {@link ORPHAN_MAX_PER_RUN}. */
  toDelete: Array<{ id: string; kind: 'untracked' | 'tombstoned'; size: number; ageMs: number }>;
  untracked: { count: number; bytes: number };
  tombstoned: { count: number; bytes: number };
  /** Matching objects past the per-run cap: they wait for the next run. */
  deferred: number;
  /** Set when the breaker tripped: nothing may be applied, the reason is for the report. */
  refused: string | null;
}

/**
 * Judges the store's listing against the index. Pure: `verdictOf` is the one question asked of the
 * index (called inside a section by the service), `now` is passed so a test fixes the age.
 */
export function planOrphanReclaim(
  objects: readonly StoredObject[],
  verdictOf: (id: string) => IndexVerdict,
  now: number
): OrphanReclaimPlan {
  const plan: OrphanReclaimPlan = {
    toDelete: [],
    untracked: { count: 0, bytes: 0 },
    tombstoned: { count: 0, bytes: 0 },
    deferred: 0,
    refused: null,
  };
  let mediaObjects = 0;
  for (const object of objects) {
    if (!MEDIA_ID.test(object.id)) continue;
    mediaObjects += 1;
    // An undated object cannot be shown to be past the grace: it is never planned.
    if (object.lastModifiedMs === null) continue;
    const ageMs = now - object.lastModifiedMs;
    if (ageMs < ORPHAN_GRACE_MS) continue;
    const verdict = verdictOf(object.id);
    const kind = verdict === 'absent' ? 'untracked' : verdict === 'tombstone' ? 'tombstoned' : null;
    if (!kind) continue;
    const bucket = kind === 'untracked' ? plan.untracked : plan.tombstoned;
    bucket.count += 1;
    bucket.bytes += object.size;
    if (plan.toDelete.length >= ORPHAN_MAX_PER_RUN) {
      plan.deferred += 1;
      continue;
    }
    plan.toDelete.push({ id: object.id, kind, size: object.size, ageMs });
  }
  if (
    plan.untracked.count >= ORPHAN_SHARE_FLOOR &&
    plan.untracked.count > mediaObjects * ORPHAN_MAX_SHARE
  ) {
    plan.refused = `${plan.untracked.count} of ${mediaObjects} objects have no index entry (over ${Math.round(ORPHAN_MAX_SHARE * 100)}%): the index is not trusted as the truth, nothing is deleted`;
  }
  return plan;
}
