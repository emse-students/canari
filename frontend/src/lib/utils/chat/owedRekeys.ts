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
  /** The final target to record for `fromId`, or `null` when the owed re-keys loop back onto it. */
  target: string | null;
  /** Owed records whose chain ended at `fromId`, rewritten to the new target. */
  rewrite: Array<{ fromId: string; toId: string }>;
  /** Owed records that would loop back onto their own group once rewritten, dropped (by their stored target). */
  drop: Array<{ fromId: string; toId: string }>;
}

/**
 * THE NEWEST RE-KEY WINS. Recording `fromId -> toId` resolves its target through the records already
 * owed, and every OTHER record whose chain ends at `fromId` is re-pointed at that target - or dropped
 * if it would then point at its own group. Without it, `A -> B` owed followed by `B -> A` is a cycle
 * the iteration order of the redo would resolve either way (the older move undoing the newer).
 */
export function planRekeyRecord(
  owed: readonly OwedRekey[],
  fromId: string,
  toId: string
): RekeyRecordPlan {
  const others = owed.filter((r) => r.fromId !== fromId);
  const target = finalRekeyTarget([...others, { fromId, toId, attempts: 0 }], fromId);
  if (target === fromId) return { target: null, rewrite: [], drop: [] };
  const rewrite: RekeyRecordPlan['rewrite'] = [];
  const drop: RekeyRecordPlan['drop'] = [];
  for (const r of others) {
    if (finalRekeyTarget(others, r.fromId) !== fromId) continue;
    if (r.fromId === target) drop.push({ fromId: r.fromId, toId: r.toId });
    else if (r.toId !== target) rewrite.push({ fromId: r.fromId, toId: target });
  }
  return { target, rewrite, drop };
}
