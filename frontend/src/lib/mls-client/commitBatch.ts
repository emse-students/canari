/**
 * THE ADDS WAITING FOR THE MLS MUTEX ARE TAKEN TOGETHER, AND THE BATCH IS WHAT WAITED - NEVER A
 * WINDOW ON A CLOCK.
 *
 * A device answering a new device's restore commits one Add per group, and each Add held the global
 * MLS mutex alone: a stage, a checkpoint of the WHOLE state, a round trip to the commit gate, a merge.
 * 153 groups were 153 holds in a row, ~2 Welcomes a second (measured 2026-11-24,
 * `docs/wiki/backlog.d/p2-a-new-device-restore-is-paced-by-one-device-adding-it-group-by-group.md`).
 * Groups are independent: each has its own epoch, its own commit gate and its own add lock, so Adds
 * into DIFFERENT groups never compete for an epoch. What serialised them was only this device's
 * mutex, and a batch shares one hold among them: K stages, ONE checkpoint covering every stage, the
 * K first requests in parallel, K merges (`BaseMlsService.runCommitBatch`).
 *
 * **What a batch is made of is decided by an event, not a timer.** A commit asks to join; when no
 * batch is waiting for the mutex, one is started. The batch reads its members AT THE GRANT
 * ({@link CommitBatchQueue.takeAtGrant}): everything that arrived while it waited, up to
 * {@link COMMIT_BATCH_MAX_GROUPS}, one commit per group. Whatever it leaves starts the next batch at
 * once. So a lone Add is a batch of one granted as soon as the mutex is free, and a burst of Adds
 * is cut into batches by the holds themselves - deterministic, with no wait added to anything.
 *
 * **Never two commits of one group in one batch**: the second would be staged on an epoch the first
 * is about to change. It stays queued, FIFO, and goes in the next batch, which only starts after this
 * one merged or cleared.
 *
 * This module holds the queue alone, with no MLS in it, so the rules above are tested as rules
 * (`commitBatch.test.ts`); the transaction is the service's.
 */

/**
 * The most groups one batch commits into. A COUNT, never a duration: it bounds the requests one hold
 * puts on the network at once (one per group, all to the same commit gate) and the stages and merges
 * one hold runs, so a burst of 153 Adds is ten holds rather than one hold of 153. A frame of a group
 * in the batch waits for the whole hold - stages, the shared checkpoint, the requests with their
 * deadlines and any resubmission, merges - bounded by the hold budget (`COMMIT_LOCK_HOLD_BUDGET_MS`)
 * as a lone commit's frames are; the sixteen share that budget
 * (`docs/wiki/protocols/mls-protocol.md#adds-waiting-for-the-mutex-share-one-hold-2026-11-29`).
 */
export const COMMIT_BATCH_MAX_GROUPS = 16;

/** One commit waiting to be taken into a batch. */
export interface QueuedCommit {
  readonly groupId: string;
}

/**
 * The commits waiting for the MLS mutex, and whether a batch is already asking for it.
 *
 * Owned by one service instance. `T` carries whatever the transaction needs (the stage, its
 * options, the caller's promise); the queue reads only `groupId`.
 */
export class CommitBatchQueue<T extends QueuedCommit> {
  private readonly waiting: T[] = [];
  private batchWaiting = false;

  /**
   * Queues `item`. Returns `true` when the caller must START a batch (none is waiting for the mutex),
   * `false` when the batch already waiting will take it - or the one after it.
   */
  enqueue(item: T): boolean {
    this.waiting.push(item);
    if (this.batchWaiting) return false;
    this.batchWaiting = true;
    return true;
  }

  /**
   * Called AS THE MUTEX IS GRANTED to the waiting batch: takes, in arrival order, at most
   * {@link COMMIT_BATCH_MAX_GROUPS} commits, never two of one group. Returns the batch and whether
   * commits are left - in which case the caller starts the next batch at once, so it queues for the
   * mutex behind whoever already does.
   */
  takeAtGrant(): { batch: T[]; more: boolean } {
    this.batchWaiting = false;
    const batch: T[] = [];
    const groups = new Set<string>();
    for (let i = 0; i < this.waiting.length && batch.length < COMMIT_BATCH_MAX_GROUPS;) {
      const item = this.waiting[i];
      if (groups.has(item.groupId)) {
        i++;
        continue;
      }
      groups.add(item.groupId);
      batch.push(item);
      this.waiting.splice(i, 1);
    }
    const more = this.waiting.length > 0;
    if (more) this.batchWaiting = true;
    return { batch, more };
  }

  /** Commits queued and not yet taken. Diagnostics and tests. */
  get size(): number {
    return this.waiting.length;
  }
}
