/**
 * WHERE CHECKPOINT TIME WENT, as running totals for this document. The web checkpoint adds its two
 * awaits here and logs nothing: a hidden leader tab writes one checkpoint per drain, so a line of its
 * own would be noise on an ordinary path. The drain reads the totals at its start and end and says the
 * difference on its one summary line (`drainCompleteLine`), only when it ran partly hidden.
 */

let sealTotalMs = 0;
let storeTotalMs = 0;

/** Adds one checkpoint's export-and-seal and IndexedDB transaction times. */
export function noteCheckpointPhases(sealMs: number, storeMs: number): void {
  sealTotalMs += sealMs;
  storeTotalMs += storeMs;
}

/** The totals so far; only a difference between two readings means anything. */
export function checkpointPhasesSoFar(): { sealMs: number; storeMs: number } {
  return { sealMs: sealTotalMs, storeMs: storeTotalMs };
}
