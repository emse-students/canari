/**
 * THE ADMIN OBSERVATORY'S MEDIA AGGREGATES (docs/wiki/frontend/modules/admin.md, "The observatory").
 *
 * One implementation, fed by the bucket listing and the index inside ONE section of
 * {@link MediaService.getStorageStats}: the JSON file and the Postgres tables both answer through
 * `MediaIndex`, so nothing here knows which one is live.
 *
 * CHARTER, PRINCIPLE 3: the admin observes the system, never an individual. The accumulator holds an
 * owner key only to SUM that owner's bytes; {@link ObservatoryAccumulator.finish} returns counts,
 * percentiles and a histogram, never a key, a name or a ranked list. A test serialises the result and
 * fails on any owner id it was fed.
 *
 * "NOT MEASURED" IS NOT ZERO. A percentile of no owner is `null`, bytes of objects with no recorded
 * owner are reported on their own line, and the client draws a missing block as "not measured".
 */
import { Logger } from '@nestjs/common';

const logger = new Logger('MediaObservatory');

const MB = 1024 * 1024;
const GB = 1024 * MB;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The kinds of bytes the owner reads; each retention class maps to exactly one. */
export type MediaKind =
  | 'ephemeral'
  | 'reel'
  | 'archive'
  | 'public'
  | 'association'
  | 'other'
  | 'unclassified';

/**
 * The kind a retention class belongs to. `reel` folds the three reel classes (a published reel, a
 * chat reel, a pending upload); `other` folds forms' files, posters and calendar sheets, which have
 * their own counters in the stats.
 */
export function kindOfClass(retentionClass: string | undefined, isPublic: boolean): MediaKind {
  if (isPublic) return 'public';
  switch (retentionClass) {
    case 'ephemeral':
      return 'ephemeral';
    case 'reel':
    case 'chat-reel':
    case 'reel-pending':
      return 'reel';
    case 'archive':
      return 'archive';
    case 'association':
      return 'association';
    case undefined:
      return 'unclassified';
    default:
      return 'other';
  }
}

/** Where an object's removal falls, in the order the chart draws them. */
export type ExpiryBucketId = 'overdue' | 'day1' | 'day3' | 'week1' | 'week2' | 'later' | 'unknown';

const EXPIRY_BUCKETS: ReadonlyArray<{ id: ExpiryBucketId; upToMs: number }> = [
  { id: 'overdue', upToMs: 0 },
  { id: 'day1', upToMs: DAY_MS },
  { id: 'day3', upToMs: 3 * DAY_MS },
  { id: 'week1', upToMs: 7 * DAY_MS },
  { id: 'week2', upToMs: 14 * DAY_MS },
  { id: 'later', upToMs: Infinity },
  // Sweepable, but no usable timestamp: not measured, never a far-off date.
  { id: 'unknown', upToMs: NaN },
];

/**
 * The smallest number of owners for which percentiles are shown. Below it a percentile (and the
 * maximum) IS one individual's exact total, which the observatory never shows (charter, principle 3).
 */
export const MIN_OWNER_COHORT = 5;

/** Upper bounds (exclusive, in bytes) of the per-owner histogram; the last bucket is open-ended. */
const OWNER_BOUNDS: readonly number[] = [MB, 10 * MB, 100 * MB, GB];

export interface KindStat {
  kind: MediaKind;
  count: number;
  bytes: number;
}

export interface OwnerPercentiles {
  p50: number;
  p90: number;
  p99: number;
  max: number;
}

export interface OwnerBucket {
  /** Exclusive upper bound in bytes; `null` for the open-ended last bucket. */
  upToBytes: number | null;
  owners: number;
}

export interface MonthStat {
  /** `YYYY-MM`, Europe/Paris. */
  month: string;
  count: number;
  bytes: number;
}

export interface ExpiryStat {
  bucket: ExpiryBucketId;
  count: number;
  bytes: number;
}

/** What the observatory shows of the media bucket: aggregates only. */
export interface MediaObservatory {
  byKind: KindStat[];
  owners: {
    /** Distinct owners holding at least one live object. */
    count: number;
    /** The cohort size under which percentiles are withheld. */
    minCohort: number;
    /** `null` below {@link MIN_OWNER_COHORT} owners: the distribution was not measured. */
    percentiles: OwnerPercentiles | null;
    histogram: OwnerBucket[];
    /** Live objects that name no owner (stored before 2026-08-11), counted apart from the owners. */
    unattributedCount: number;
    unattributedBytes: number;
  };
  /** Bytes by month of creation, oldest first, quiet months included as measured zeros. */
  monthly: MonthStat[];
  /** What the retention sweep will remove, by the time left before each object is due. */
  expiry: ExpiryStat[];
}

/**
 * Nearest-rank percentile of an ascending list: the smallest value with at least `p` percent of the
 * list at or below it. Deterministic and interpolation-free, so a byte count stays a byte count.
 * Returns `null` for an empty list - there is nothing to rank.
 */
export function percentileNearestRank(
  sortedAscending: readonly number[],
  p: number
): number | null {
  if (sortedAscending.length === 0) return null;
  const rank = Math.max(1, Math.ceil((p / 100) * sortedAscending.length));
  return sortedAscending[Math.min(rank, sortedAscending.length) - 1];
}

const MONTH_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Paris',
  year: 'numeric',
  month: '2-digit',
});

/** `YYYY-MM` of an instant, in Paris time (the calendar the school reads). */
export function parisMonthOf(ms: number): string {
  const parts = MONTH_FORMAT.formatToParts(new Date(ms));
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  return `${year}-${month}`;
}

/** The month after `YYYY-MM`. */
function nextMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

/** Accumulates one pass over the listing; build one per stats request. */
export class ObservatoryAccumulator {
  private readonly kinds = new Map<MediaKind, KindStat>();
  private readonly ownerBytes = new Map<string, number>();
  private unattributedCount = 0;
  private unattributedBytes = 0;
  private readonly months = new Map<string, MonthStat>();
  private readonly expiry = new Map<ExpiryBucketId, ExpiryStat>();

  /**
   * Records one live (tracked, not tombstoned) object.
   * `dueAt` is when the sweep removes it, or `null` when no sweep ever will (exempt classes).
   */
  add(object: {
    kind: MediaKind;
    bytes: number;
    ownerId: string | undefined;
    createdAt: number;
    dueAt: number | null;
    now: number;
  }): void {
    const kind = this.kinds.get(object.kind) ?? { kind: object.kind, count: 0, bytes: 0 };
    kind.count += 1;
    kind.bytes += object.bytes;
    this.kinds.set(object.kind, kind);

    if (object.ownerId) {
      this.ownerBytes.set(
        object.ownerId,
        (this.ownerBytes.get(object.ownerId) ?? 0) + object.bytes
      );
    } else {
      this.unattributedCount += 1;
      this.unattributedBytes += object.bytes;
    }

    // An entry with no creation date is in no month (not measured), and must not throw: one bad
    // entry would otherwise take the whole storage answer down.
    if (Number.isFinite(object.createdAt)) {
      const month = parisMonthOf(object.createdAt);
      const monthStat = this.months.get(month) ?? { month, count: 0, bytes: 0 };
      monthStat.count += 1;
      monthStat.bytes += object.bytes;
      this.months.set(month, monthStat);
    }

    if (object.dueAt !== null) {
      const left = object.dueAt - object.now;
      const bucket = Number.isFinite(left)
        ? EXPIRY_BUCKETS.find(
            (b) => b.id !== 'unknown' && (b.id === 'overdue' ? left < 0 : left < b.upToMs)
          )
        : undefined;
      const id: ExpiryBucketId = Number.isFinite(left) ? (bucket?.id ?? 'later') : 'unknown';
      const stat = this.expiry.get(id) ?? { bucket: id, count: 0, bytes: 0 };
      stat.count += 1;
      stat.bytes += object.bytes;
      this.expiry.set(id, stat);
    }
  }

  /** The aggregates. No owner key survives this call. */
  finish(): MediaObservatory {
    logger.debug(
      `observatory: ${this.ownerBytes.size} owners, ${this.months.size} months, ${this.kinds.size} kinds`
    );
    const perOwner = [...this.ownerBytes.values()].sort((a, b) => a - b);
    const histogram: OwnerBucket[] = [...OWNER_BOUNDS, null].map((upToBytes) => ({
      upToBytes,
      owners: 0,
    }));
    for (const bytes of perOwner) {
      const at = OWNER_BOUNDS.findIndex((bound) => bytes < bound);
      histogram[at === -1 ? OWNER_BOUNDS.length : at].owners += 1;
    }

    const monthKeys = [...this.months.keys()].sort();
    const monthly: MonthStat[] = [];
    if (monthKeys.length > 0) {
      const last = monthKeys[monthKeys.length - 1];
      for (let m = monthKeys[0]; m <= last; m = nextMonth(m)) {
        monthly.push(this.months.get(m) ?? { month: m, count: 0, bytes: 0 });
      }
    }

    return {
      byKind: [...this.kinds.values()].sort((a, b) => b.bytes - a.bytes),
      owners: {
        count: perOwner.length,
        minCohort: MIN_OWNER_COHORT,
        percentiles:
          perOwner.length < MIN_OWNER_COHORT
            ? null
            : {
                p50: percentileNearestRank(perOwner, 50) as number,
                p90: percentileNearestRank(perOwner, 90) as number,
                p99: percentileNearestRank(perOwner, 99) as number,
                max: perOwner[perOwner.length - 1],
              },
        histogram,
        unattributedCount: this.unattributedCount,
        unattributedBytes: this.unattributedBytes,
      },
      monthly,
      expiry: EXPIRY_BUCKETS.map(
        (b) => this.expiry.get(b.id) ?? { bucket: b.id, count: 0, bytes: 0 }
      ),
    };
  }
}
