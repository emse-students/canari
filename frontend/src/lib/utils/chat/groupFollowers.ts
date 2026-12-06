/**
 * WHAT FOLLOWS A CONVERSATION'S GROUP, announced where the group's identity changes - so a store
 * keyed by group id (today the outbox) is told by the writer that changes the key, never left to
 * infer it from an absence.
 *
 * Two facts, each announced by the ONE place every writer of it passes through:
 *  - **re-keyed** (`moveDirectConversationRows`: a Welcome folding a DM onto the group it joined, and
 *    the boot merge of a crossed pair): the thread continues under another group id. The durable half
 *    - the queued entries' group column - is the storage's own atomic move
 *    (`IStorage.moveOutboxEntries`), made by the writer before it announces; the announce carries the
 *    in-process half (a reel take's sends, the native mirror, the flush);
 *  - **removed** (`purgeConversation` and `purgeLocalConversationRecord`: every path that deletes a
 *    conversation row outright): the group id is gone for good.
 *
 * A listener is registered by the outbox, which `conversations.ts` cannot import (the outbox imports
 * it), the same shape as `onConversationStored`. The announce is AWAITED, and NEVER WAITS ON A LANE:
 * a writer can run inside the inbound drain, whose end a lane's first step waits for, so a follower
 * that waited on the lane would deadlock the pipeline. A listener that throws costs only itself, says
 * so, and a re-key announce then answers `false` - the writer must not delete what it could not move.
 */
import { appendLog } from '$lib/utils/sessionLog';

/** What a store keyed by group id does when the group's identity changes. */
export interface GroupFollower {
  /**
   * The thread of `fromId` continues under `toId`; `movedIds` are the entries the storage re-addressed.
   * Resolves `true` when everything this follower keeps for the group followed, `false` when
   * something did not (and says so itself).
   */
  rekeyed: (fromId: string, toId: string, movedIds: readonly string[]) => Promise<boolean>;
  /** The group `groupId` is removed from this device for good. */
  removed: (groupId: string) => Promise<void>;
}

const followers = new Set<GroupFollower>();

/** Registers `follower`; returns its removal. */
export function registerGroupFollower(follower: GroupFollower): () => void {
  followers.add(follower);
  return () => void followers.delete(follower);
}

/**
 * Tells every follower that the thread of `fromId` now lives under `toId`; resolves `true` only when
 * every follower reported it followed.
 */
export async function announceGroupRekeyed(
  fromId: string,
  toId: string,
  movedIds: readonly string[]
): Promise<boolean> {
  let allFollowed = true;
  for (const follower of followers) {
    try {
      if (!(await follower.rekeyed(fromId, toId, movedIds))) allFollowed = false;
    } catch (e) {
      allFollowed = false;
      appendLog(
        `[GROUP] a follower of the re-key ${fromId.slice(0, 8)}... -> ${toId.slice(0, 8)}... threw - what it holds may stay under the old group: ${String(e)}`
      );
    }
  }
  return allFollowed;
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
