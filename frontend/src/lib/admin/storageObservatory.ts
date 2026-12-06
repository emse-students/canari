/**
 * The admin storage observatory's data (docs/wiki/frontend/modules/admin.md, "The observatory").
 *
 * Everything here arrives AGGREGATED from `MediaService.getStorageStats` (one implementation, reading
 * whichever media index is live): kinds, a per-owner distribution, months and an expiry schedule.
 * Charter principle 3 - the admin observes the system, never an individual - so this module has no
 * identity field to carry and the page shows a distribution, never a list of people.
 *
 * A missing figure is `null` and is drawn as "not measured", never as zero.
 */

/** The kinds of bytes, in the order of {@link KIND_SLOT}. */
export type MediaKind =
  | 'ephemeral'
  | 'reel'
  | 'archive'
  | 'public'
  | 'association'
  | 'other'
  | 'unclassified';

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

export type ExpiryBucketId = 'overdue' | 'day1' | 'day3' | 'week1' | 'week2' | 'later' | 'unknown';

export interface ExpiryStat {
  bucket: ExpiryBucketId;
  count: number;
  bytes: number;
}

export interface MediaObservatory {
  byKind: KindStat[];
  owners: {
    count: number;
    /** Percentiles are withheld below this many accounts (charter, principle 3). */
    minCohort: number;
    percentiles: OwnerPercentiles | null;
    histogram: OwnerBucket[];
    unattributedCount: number;
    unattributedBytes: number;
  };
  monthly: MonthStat[];
  expiry: ExpiryStat[];
}

/**
 * The categorical slot (`--chart-series-N` in `app.css`) of each kind. Colour follows the ENTITY and
 * never its rank: a kind keeps its hue whatever its size, so a reel is the same colour in every
 * month and every reload.
 */
export const KIND_SLOT: Record<MediaKind, number> = {
  ephemeral: 1,
  reel: 2,
  archive: 3,
  public: 4,
  association: 5,
  other: 6,
  unclassified: 7,
};

/** The CSS colour of a kind, a token reference and never a raw value. */
export function kindColor(kind: MediaKind): string {
  return `var(--chart-series-${KIND_SLOT[kind]})`;
}

/** The sentinel in {@link barPercents}: nothing to scale against. */
const FLOOR_PERCENT = 2;

/**
 * Bar sizes in percent of the tallest. A positive value never rounds to nothing (a 2 percent floor),
 * and a measured zero is exactly 0: the two must not look alike.
 */
export function barPercents(values: readonly number[]): number[] {
  const tallest = Math.max(0, ...values);
  if (tallest <= 0) return values.map(() => 0);
  return values.map((v) => (v <= 0 ? 0 : Math.max(FLOOR_PERCENT, Math.round((v / tallest) * 100))));
}

/** `2026-11` as a short month name in the given locale (`Nov 2026`). */
export function monthLabel(month: string, locale: string): string {
  const [year, m] = month.split('-').map(Number);
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    year: '2-digit',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, m - 1, 1)));
}
