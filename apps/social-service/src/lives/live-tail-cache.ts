import { Logger } from '@nestjs/common';

const logger = new Logger('LiveTailCache');

/**
 * THE SEGMENT WINDOW OF A LIVE, SHARED BY ITS VIEWERS (live-scaling F3, second half). Every viewer of
 * a live is told the same newest segments, so the window is read from PostgreSQL once per segment
 * written and not once per poll.
 *
 * It is keyed by the live's `nextIndex`, which the poll's own row read already carries, so FRESHNESS
 * COMES FROM DURABLE STATE, never from a time-to-live: the ingest inserts the segment row in the
 * same transaction that bumps `nextIndex`, and a row never changes after (a repeat of a segment
 * answers the stored one), so "the window as of `nextIndex` n" is immutable. A poll that read a
 * newer `nextIndex` than the cached one simply misses and reloads; one that read an older one
 * (a lagging replica read) gets a window of its own and replaces nothing newer.
 *
 * SINGLE FLIGHT: viewers arriving on the same miss share ONE load (the stored value is the promise),
 * and a load that fails is forgotten so the next poll asks again - the failure is the caller's to
 * log and surface, as the uncached read would have been.
 *
 * Bounded by `maxLives` (oldest entry out first) and emptied of a live by {@link forget} when its
 * purge deletes the row; one entry per live, holding at most one window.
 */
export class LiveTailCache<T> {
  private readonly entries = new Map<string, { nextIndex: number; window: Promise<T[]> }>();

  constructor(private readonly maxLives = 256) {}

  /** How many lives hold an entry (tests, and the log line of an eviction). */
  get size(): number {
    return this.entries.size;
  }

  /**
   * The window of `liveId` as of `nextIndex`: the cached one when it is for that very `nextIndex`,
   * else `load()`'s, stored for the viewers behind this one.
   */
  window(liveId: string, nextIndex: number, load: () => Promise<T[]>): Promise<T[]> {
    const hit = this.entries.get(liveId);
    if (hit && hit.nextIndex === nextIndex) return hit.window;
    if (hit && hit.nextIndex > nextIndex) {
      // An older snapshot than the one held: answer it without disturbing the newer entry.
      logger.debug(
        `[LIVE_TAIL] ${liveId}: poll at ${nextIndex} behind the cached ${hit.nextIndex}, read uncached`
      );
      return load();
    }
    const window = load();
    this.entries.delete(liveId);
    this.entries.set(liveId, { nextIndex, window });
    window.catch((e: unknown) => {
      const held = this.entries.get(liveId);
      if (held && held.window === window) this.entries.delete(liveId);
      logger.warn(
        `[LIVE_TAIL] ${liveId}: window at ${nextIndex} did not load, not cached: ${String(e)}`
      );
    });
    while (this.entries.size > this.maxLives) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
      logger.debug(`[LIVE_TAIL] ${oldest}: evicted, more than ${this.maxLives} lives held`);
    }
    return window;
  }

  /** Drops a live's entry (its purge). Idempotent. */
  forget(liveId: string): void {
    if (this.entries.delete(liveId)) logger.debug(`[LIVE_TAIL] ${liveId}: forgotten`);
  }
}
