/** One counted class of avatar request: the key of a row of `avatar_access_daily`. */
export interface AvatarAccessKey {
  /** UTC day, `YYYY-MM-DD`. */
  day: string;
  access: string;
  via: string;
  origin: string;
}

/** A class and how many requests fell in it since the last drain. */
export interface AvatarAccessCount extends AvatarAccessKey {
  count: number;
}

/** The placeholder of `via` / `origin` for a request that is not unsigned. */
export const NOT_APPLICABLE = '-';

/** The UTC day of `now`, `YYYY-MM-DD`. The day is read from the request instant, never a flush's. */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * An in-memory, per-process tally of avatar requests by (UTC day, access, via, origin), cheap enough
 * for the hot path (one Map increment). `AvatarAccessDailyService` drains it into the table on a
 * bounded cadence and at shutdown; this class owns no clock and no database.
 */
export class AvatarAccessTally {
  private counts = new Map<string, AvatarAccessCount>();

  /** Counts one request. */
  record(key: AvatarAccessKey, n = 1): void {
    const id = `${key.day}|${key.access}|${key.via}|${key.origin}`;
    const row = this.counts.get(id);
    if (row) row.count += n;
    else this.counts.set(id, { ...key, count: n });
  }

  /** Takes everything counted so far and starts over. */
  drain(): AvatarAccessCount[] {
    const rows = [...this.counts.values()];
    this.counts = new Map();
    return rows;
  }

  /** Puts back rows a failed flush could not write, so the next flush retries them. */
  restore(rows: AvatarAccessCount[]): void {
    for (const { count, ...key } of rows) this.record(key, count);
  }

  /** How many classes wait for a flush. */
  get pending(): number {
    return this.counts.size;
  }
}

/** The process-wide tally the avatar route writes and the flush service drains. */
export const avatarAccessTally = new AvatarAccessTally();
