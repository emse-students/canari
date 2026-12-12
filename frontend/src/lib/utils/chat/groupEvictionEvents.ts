/**
 * The ONE event "this device was removed from a group", announced by `recordEviction` (the single
 * disposition of an eviction, whatever the evidence) to whoever depends on it.
 *
 * WHY AN EVENT, AND WHY FROM THE EVICTION. A group call's keys follow the group's epoch, woken by
 * group events (`utils/callKeyRollover.ts`). `memberRemoved` DROPS the group's state first and only
 * then records the eviction: after the drop the exporter refuses, `isGroupActive` throws (an unheld
 * group), and the group produces no further event - so a removed member would sit in a silent call
 * for ever. The eviction record is a fact that survives the drop, and it is delivered, never polled.
 *
 * Deliberately NOT announced by `dropGroupState`: a drop is also a repair (a fork recovery, a
 * re-admission awaiting its Welcome), and the group is then rejoined - the rejoin's external join or
 * Welcome frame wakes the call's key watch (`noteGroupCommitSettled`, a frame applied), which is the
 * proven event that restores sending. Only an eviction is terminal for the call.
 *
 * It is not a mirrored membership flag: it carries no state and answers no question later.
 */

/** Who hears of an eviction: the group and the evidence `recordEviction` was given. */
export type GroupEvictionListener = (groupId: string, evidence: string) => void;

const listeners = new Set<GroupEvictionListener>();

/** Subscribes to every eviction of this device; returns the unsubscribe. */
export function onGroupEvicted(listener: GroupEvictionListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Announces that this device was removed from `groupId`. One listener throwing never reaches
 * another or the eviction record: it is logged and the rest are told.
 */
export function announceGroupEvicted(
  groupId: string,
  evidence: string,
  log: (msg: string) => void
): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener(groupId, evidence);
    } catch (e) {
      log(
        `[EVICT] an eviction listener failed for ${groupId.slice(0, 8)}... (${evidence}): ${String(e)}`
      );
    }
  }
}
