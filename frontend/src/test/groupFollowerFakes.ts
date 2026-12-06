import { registerGroupFollower } from '$lib/utils/chat/groupFollowers';

/**
 * Stand-ins for the outbox, the one real follower of a DM re-key (`groupFollowers.ts`): a page under
 * test that registers none would answer every re-key `unfollowed`, and the boot merge keeps the
 * duplicate it could not move entries off. Each returns its own removal.
 */

/** A leader outbox that moves nothing because nothing is queued: every re-key is `followed`. */
export function registerFollowingOutbox(): () => void {
  return registerGroupFollower({ rekeyed: async () => 'followed', removed: async () => undefined });
}

/** A leader outbox over `storage`: it makes the atomic move itself, as the real follower does. */
export function registerMovingOutbox(storage: {
  moveOutboxEntries: (from: string, to: string) => Promise<string[]>;
}): () => void {
  return registerGroupFollower({
    rekeyed: async (from, to) => {
      try {
        await storage.moveOutboxEntries(from, to);
        return 'followed';
      } catch {
        return 'storage-failed';
      }
    },
    removed: async () => undefined,
  });
}
