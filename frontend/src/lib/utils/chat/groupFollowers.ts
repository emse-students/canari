/**
 * WHAT FOLLOWS A CONVERSATION'S GROUP, announced where the group's identity changes - so a store
 * keyed by group id (today the outbox) is told by the writer that changes the key, never left to
 * infer it from an absence.
 *
 * Two facts, each announced by the ONE place every writer of it passes through:
 *  - **re-keyed** (`moveDirectConversationRows`: a Welcome folding a DM onto the group it joined, and
 *    the boot merge of a crossed pair): the thread continues under another group id;
 *  - **removed** (`purgeConversation` and `purgeLocalConversationRecord`: every path that deletes a
 *    conversation row outright): the group id is gone for good.
 *
 * A listener is registered by the outbox, which `conversations.ts` cannot import (the outbox imports
 * it), the same shape as `onConversationStored`. The announce is AWAITED, so the follower has acted
 * before the writer returns - a removal never leaves a queue asking to re-add a row that is gone.
 * A listener that throws costs only itself, and says so.
 */
import { appendLog } from '$lib/utils/sessionLog';

/** What a store keyed by group id does when the group's identity changes. */
export interface GroupFollower {
  /** The thread of `fromId` continues under `toId`. */
  rekeyed: (fromId: string, toId: string) => Promise<void>;
  /** The group `groupId` is removed from this device for good. */
  removed: (groupId: string) => Promise<void>;
}

const followers = new Set<GroupFollower>();

/** Registers `follower`; returns its removal. */
export function registerGroupFollower(follower: GroupFollower): () => void {
  followers.add(follower);
  return () => void followers.delete(follower);
}

/** Tells every follower that the thread of `fromId` now lives under `toId`; resolves when all acted. */
export async function announceGroupRekeyed(fromId: string, toId: string): Promise<void> {
  for (const follower of followers) {
    try {
      await follower.rekeyed(fromId, toId);
    } catch (e) {
      appendLog(
        `[GROUP] a follower of the re-key ${fromId.slice(0, 8)}... -> ${toId.slice(0, 8)}... threw - what it holds stays under the old group: ${String(e)}`
      );
    }
  }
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
