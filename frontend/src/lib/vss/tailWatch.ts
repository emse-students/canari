import { Log } from '$lib/utils/Log';

/** What the server serves now, compared with what this page already saw of one's own log. */
export type TailVerdict = 'fine' | 'shorter' | 'forked';

/** The page of the log read from the last entry already held (see {@link tailStart}). */
export interface ServedTail {
  /** The length the server announces for the whole log. */
  length: number;
  /** The entries served from {@link tailStart} on. */
  entries: string[];
}

/**
 * Where to read from: the LAST entry already held again, so that a server serving a different head is
 * seen, and not only one serving fewer entries. Zero for a page that holds nothing yet.
 */
export function tailStart(held: readonly string[]): number {
  return Math.max(0, held.length - 1);
}

/**
 * Judges a log read from {@link tailStart} against the entries already held. A log is only appended to,
 * so a server serving fewer entries than were seen (`shorter`), or another entry where the last one seen
 * was (`forked`), is hiding or rewriting its end, which no signature can reveal: the entries still chain.
 * A page that held nothing, a fresh open, has no memory to be contradicted and is always `fine`.
 *
 * Judges and logs only; the caller decides what the depositor is told.
 */
export function judgeTail(held: readonly string[], served: ServedTail): TailVerdict {
  Log.d('VSS', `judging the tail: held ${held.length}, served length ${served.length}`);
  if (held.length === 0) return 'fine';
  if (served.length < held.length || served.entries.length === 0) {
    Log.w('VSS', `the server serves a shorter log than seen: ${served.length} < ${held.length}`);
    return 'shorter';
  }
  if (served.entries[0] !== held[held.length - 1]) {
    Log.w('VSS', 'the server serves another entry where the last one seen was');
    return 'forked';
  }
  return 'fine';
}
