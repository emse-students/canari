/**
 * WHAT FOLLOWS A CONVERSATION'S GROUP, announced where the group's identity changes - so a store
 * keyed by group id (today the outbox) is told by the writer that changes the key, never left to
 * infer it from an absence.
 *
 * Two facts, each announced by the ONE place every writer of it passes through:
 *  - **re-keyed** (`moveDirectConversationRows`: a Welcome folding a DM onto the group it joined, and
 *    the boot merge of a crossed pair): the thread continues under another group id. The follower
 *    MOVES the queued entries itself (`IStorage.moveOutboxEntries`, one atomic step) because only the
 *    outbox's LEADER tab may: its lane re-reads an entry and claims it with no await between, and a
 *    move by another tab would interleave with that claim. A follower tab hands the move to the
 *    leader through the durable owed-re-key record (`owedRekeys.ts`) and answers `forwarded`;
 *  - **removed** (`purgeConversation` and `purgeLocalConversationRecord`: every path that deletes a
 *    conversation row outright): the group id is gone for good.
 *
 * A follower is registered by the outbox (re-key and removal) and by a live call (removal only), none
 * of which `conversations.ts` can import (the outbox imports it), the same shape as
 * `onConversationStored`. The announce is AWAITED, and NEVER WAITS ON A LANE:
 * a writer can run inside the inbound drain, whose end a lane's first step waits for, so a follower
 * that waited on the lane would deadlock the pipeline. A listener that throws costs only itself and
 * says so.
 */
import { appendLog } from '$lib/utils/sessionLog';

/**
 * How a re-key announce ended, and the writer must read the cause, never a boolean:
 *  - `followed`: the entries are under the new group and everything the page keeps for them followed;
 *  - `forwarded`: this tab does not lead the outbox; the owed record is written and the leader moves;
 *  - `storage-failed`: `moveOutboxEntries` threw - the entries are STILL under the old group;
 *  - `follow-failed`: the entries moved but a take's sends or the mirror did not follow;
 *  - `unfollowed`: no follower that moves anything is registered (no outbox in this page; a follower
 *    that only needs the removal does not count): nothing was moved.
 * Only `followed` lets a caller delete the old group.
 */
export type RekeyOutcome =
  | 'followed'
  | 'forwarded'
  | 'storage-failed'
  | 'follow-failed'
  | 'unfollowed';

/** What a store keyed by group id does when the group's identity changes. */
export interface GroupFollower {
  /**
   * The thread of `fromId` continues under `toId`. Optional: a follower that only needs the removal
   * (a call leaving a group deleted from this device) holds nothing a re-key must move, and is not
   * counted as one that followed it.
   */
  rekeyed?: (fromId: string, toId: string) => Promise<RekeyOutcome>;
  /** The group `groupId` is removed from this device for good. */
  removed: (groupId: string) => Promise<void>;
}

const followers = new Set<GroupFollower>();

/** Registers `follower`; returns its removal. */
export function registerGroupFollower(follower: GroupFollower): () => void {
  followers.add(follower);
  return () => void followers.delete(follower);
}

const OUTCOME_RANK: Record<RekeyOutcome, number> = {
  followed: 0,
  forwarded: 1,
  'follow-failed': 2,
  'storage-failed': 3,
  unfollowed: 4,
};

/**
 * Tells every follower that the thread of `fromId` now lives under `toId`; resolves the WORST outcome
 * (a thrown follower counts as `follow-failed`), `unfollowed` when nobody is registered.
 */
export async function announceGroupRekeyed(fromId: string, toId: string): Promise<RekeyOutcome> {
  const movers = [...followers].flatMap((f) => (f.rekeyed ? [f.rekeyed] : []));
  let worst: RekeyOutcome = movers.length === 0 ? 'unfollowed' : 'followed';
  for (const move of movers) {
    let outcome: RekeyOutcome;
    try {
      outcome = await move(fromId, toId);
    } catch (e) {
      outcome = 'follow-failed';
      appendLog(
        `[GROUP] a follower of the re-key ${fromId.slice(0, 8)}... -> ${toId.slice(0, 8)}... threw - what it holds may stay under the old group: ${String(e)}`
      );
    }
    if (OUTCOME_RANK[outcome] > OUTCOME_RANK[worst]) worst = outcome;
  }
  return worst;
}

/** Tells every follower that `groupId` is removed; resolves when all acted. */
export async function announceGroupRemoved(groupId: string): Promise<void> {
  for (const follower of followers) {
    try {
      await follower.removed(groupId);
    } catch (e) {
      appendLog(
        `[GROUP] a follower of the removal of ${groupId.slice(0, 8)}... threw - what it holds for that group stays: ${String(e)}`
      );
    }
  }
}
