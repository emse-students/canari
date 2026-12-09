import { Log } from '$lib/utils/Log';

/**
 * The most rows one `PUT .../entries` may carry: 330 rows x 3 leaves = 990, under the shared host's
 * WAF ceiling of 1000 JSON leaves (docs/wiki/infrastructure/request-body-ceiling.md). It MUST equal
 * `POSTER_ENTRIES_MAX` in social-service's `poster.dto.ts`; `poster.dto.spec.ts` reads this file
 * and fails on any drift, so the two cannot disagree silently.
 */
export const POSTER_ENTRIES_MAX = 330;

/**
 * Splits rows into consecutive batches of at most {@link POSTER_ENTRIES_MAX}, order kept, so a map
 * with more associations than one request may carry is written by several requests instead of
 * refused. An empty list gives no batch (nothing to send).
 */
export function posterEntryBatches<T>(rows: readonly T[], max: number = POSTER_ENTRIES_MAX): T[][] {
  Log.d('posterEntryBatches', { rows: rows.length, max });
  if (!Number.isInteger(max) || max < 1) {
    Log.d('posterEntryBatches refused a non-positive batch size', { max });
    throw new RangeError(`batch size must be a positive integer, got ${max}`);
  }
  const batches: T[][] = [];
  for (let i = 0; i < rows.length; i += max) batches.push(rows.slice(i, i + max));
  return batches;
}
