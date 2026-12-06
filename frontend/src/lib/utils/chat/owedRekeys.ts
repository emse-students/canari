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
