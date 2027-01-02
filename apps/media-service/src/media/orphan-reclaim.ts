import type { StoredObject } from './storage.service';
import { uploadSessionTtlMs } from './upload-session';

/**
 * THE ORPHAN RECLAIM PLAN: what to do with a stored object the index does not describe.
 *
 * An object can outlive its index entry two ways, and both strand bytes the sweep (it only iterates
 * the index) can never see again:
 *  - `untracked`: no entry at all - the entry was trimmed, the index was restored from an older
 *    copy, or an upload wrote the object and never registered it;
 *  - `tombstoned`: the entry says purged and the object is still there - a delete failed.
 *
 * ONLY A RECORDED DECISION DELETES. A tombstone is one (the index itself says the object was ended
 * on purpose); the absence of an entry is NOT: an index that lost entries reads exactly like that,
 * and some row elsewhere may still name the object. An untracked object is therefore RE-REGISTERED as
 * an unclassified entry, which the sweep never takes, and the reference-based classification pass
 * (social-service, `scope: "all"`) decides its class later from the rows that name it.
 *
 * THE ALLOWLIST (a destructive control names what it may touch, never what it may not): an object is
 * planned at all ONLY when ALL of these hold, each one a fact read from the index or the store:
 *  - its key has the shape of a media id (a UUID), so upload staging parts and the `live/` folder
 *    are never matched;
 *  - the store dates it, and it is older than {@link orphanGraceMs}: an upload in flight has stored
 *    its object and not yet registered it;
 *  - the index has NO entry for it (planned for registration), or an entry that is a settled
 *    tombstone (`purgedAt` set, no delete owed - an owed one is the sweep's own retry; planned for
 *    deletion).
 * A live entry of ANY class keeps its object, whatever the object looks like.
 */

/** UUID v4, the shape of every media id the service mints (mirrors the service's own guard). */
const MEDIA_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * An object younger than this is never touched: an upload may still be about to register it. Derived
 * from the upload-session window (`MEDIA_UPLOAD_SESSION_TTL_MS`, the longest an upload may take from
 * its opening to its completion), doubled for the completion itself - never a number of its own. The
 * sessions' staging state is rows now, not files named by the final object, so the window is the
 * durable fact there is.
 */
export function orphanGraceMs(): number {
  return 2 * uploadSessionTtlMs();
}

/** The most one run deletes, so a surprise is bounded and the rest waits for the next run. */
export const ORPHAN_MAX_PER_RUN = 500;

/** What the index says about one id: no entry, a live one, or a tombstone (and whether a delete is owed). */
export type IndexVerdict = 'absent' | 'live' | 'tombstone' | 'tombstone-owed';

export interface OrphanReclaimPlan {
  /** Settled tombstones whose object is still stored: deleted. Oldest-listed first, capped. */
  toDelete: Array<{ id: string; size: number; ageMs: number }>;
  /** Objects with no index entry: re-registered as unclassified, never deleted. Capped. */
  toRegister: Array<{ id: string; size: number; lastModifiedMs: number }>;
  untracked: { count: number; bytes: number };
  tombstoned: { count: number; bytes: number };
  /** Matching objects past the per-run cap: they wait for the next run. */
  deferred: number;
  /**
   * Every listed object that is NOT planned, by cause, so a report of "nothing to do" can be told
   * from a listing that matched nothing. With `untracked` and `tombstoned` they add up to the listing.
   */
  ignored: { notMediaId: number; undated: number; young: number; live: number; deleteOwed: number };
}

/**
 * Judges the store's listing against the index. Pure: `verdictOf` is the one question asked of the
 * index (called inside a section by the service), `now` and `graceMs` are passed so a test fixes them.
 */
export function planOrphanReclaim(
  objects: readonly StoredObject[],
  verdictOf: (id: string) => IndexVerdict,
  now: number,
  graceMs: number = orphanGraceMs()
): OrphanReclaimPlan {
  const plan: OrphanReclaimPlan = {
    toDelete: [],
    toRegister: [],
    untracked: { count: 0, bytes: 0 },
    tombstoned: { count: 0, bytes: 0 },
    deferred: 0,
    ignored: { notMediaId: 0, undated: 0, young: 0, live: 0, deleteOwed: 0 },
  };
  for (const object of objects) {
    if (!MEDIA_ID.test(object.id)) {
      plan.ignored.notMediaId += 1;
      continue;
    }
    // An undated object cannot be shown to be past the grace: it is never planned.
    if (object.lastModifiedMs === null) {
      plan.ignored.undated += 1;
      continue;
    }
    const ageMs = now - object.lastModifiedMs;
    if (ageMs < graceMs) {
      plan.ignored.young += 1;
      continue;
    }
    const verdict = verdictOf(object.id);
    if (verdict !== 'absent' && verdict !== 'tombstone') {
      if (verdict === 'live') plan.ignored.live += 1;
      else plan.ignored.deleteOwed += 1;
      continue;
    }
    const bucket = verdict === 'absent' ? plan.untracked : plan.tombstoned;
    bucket.count += 1;
    bucket.bytes += object.size;
    if (plan.toDelete.length + plan.toRegister.length >= ORPHAN_MAX_PER_RUN) {
      plan.deferred += 1;
      continue;
    }
    if (verdict === 'absent') {
      plan.toRegister.push({
        id: object.id,
        size: object.size,
        lastModifiedMs: object.lastModifiedMs,
      });
    } else {
      plan.toDelete.push({ id: object.id, size: object.size, ageMs });
    }
  }
  return plan;
}
