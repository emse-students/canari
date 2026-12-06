/**
 * THE DM RE-KEYS WHOSE QUEUED ENTRIES ARE NOT ALL MOVED YET are a durable fact of the outbox's own
 * store (`IStorage.recordOwedRekey`, one record per old group: a `storeMeta` key on IndexedDB, the
 * `owed_rekeys` table on SQLite - both per account, wiped with it). This module is only the PURE
 * reading of those records.
 *
 * The mapping old -> new is known only at the instant of the re-key (page memory afterwards, and a
 * peer can have several groups), so it is WRITTEN BEFORE the move is tried and dropped only once the
 * move and everything after it landed: a refused storage write, a follower tab's hand-off and a kill
 * in between all leave it, and the leader's next flush redoes the move from it.
 */
import type { OwedRekey } from '$lib/db/types';

/**
 * The group the entries of `fromId` finally belong to, following every owed record (A -> B, B -> C
 * gives C for A), as `movedKeyOf` follows a thread's moves. A cycle ends the walk where it started to
 * repeat; an id with no record resolves to itself.
 */
export function finalRekeyTarget(owed: readonly OwedRekey[], fromId: string): string {
  const next = new Map(owed.map((r) => [r.fromId, r.toId]));
  const seen = new Set<string>([fromId]);
  let current = fromId;
  for (let to = next.get(current); to !== undefined; to = next.get(current)) {
    if (seen.has(to)) break;
    seen.add(to);
    current = to;
  }
  return current;
}

/** What recording one re-key does to the records already owed (`planRekeyRecord`). */
export interface RekeyRecordPlan {
  /** The group the entries of `fromId` are owed to: always the writer's own `toId`. */
  target: string;
  /** Owed records whose chain ended at `fromId`, re-pointed at `toId`. */
  rewrite: Array<{ fromId: string; toId: string }>;
  /** Owed records FROM `toId`, dropped (by their stored target): the writer says `toId` is live. */
  drop: Array<{ fromId: string; toId: string }>;
}

/**
 * THE NEWEST RE-KEY WINS, and a re-key onto `toId` is its writer's decision that `toId` is LIVE.
 * Recording `fromId -> toId`: the target is `toId`; any owed record FROM `toId` is dropped (a thread
 * that has just been moved onto `toId` is not leaving it by an older record); and every other record
 * whose chain ended at `fromId` is re-pointed at `toId`. Without it a 3-cycle (A -> B, B -> C owed,
 * then C -> A) is resolved by the iteration order of the redo, and the entries go to a group the
 * thread no longer lives in.
 */
export function planRekeyRecord(
  owed: readonly OwedRekey[],
  fromId: string,
  toId: string
): RekeyRecordPlan {
  const others = owed.filter((r) => r.fromId !== fromId);
  const rewrite: RekeyRecordPlan['rewrite'] = [];
  const drop: RekeyRecordPlan['drop'] = [];
  for (const r of others) {
    if (r.fromId === toId) {
      drop.push({ fromId: r.fromId, toId: r.toId });
    } else if (r.toId !== toId && finalRekeyTarget(others, r.fromId) === fromId) {
      rewrite.push({ fromId: r.fromId, toId });
    }
  }
  return { target: toId, rewrite, drop };
}
