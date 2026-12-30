/**
 * What a drain says ONCE instead of once per frame.
 *
 * A catch-up applies thousands of frames one by one and several lines repeat for each of them
 * ("Duplicate delivery", "[READ] save ... held for the window's close"): measured 2026-12-30 on a
 * 10161 frame drain, a line of ~150 bytes per frame buried every line that mattered. Each such line
 * is a COUNT in disguise, so while a bulk-ingest window is open the call site hands the event here
 * and the total is said once when the last window closes (per kind and key, with the breakdown by
 * detail). Outside a window the call site says its line as before: a lone live frame is its own
 * report. Nothing is lost: every event is counted, and the closing line carries the same fields.
 */

/** One counted kind-and-key: its total and how that total splits by detail. */
interface Tally {
  total: number;
  details: Map<string, number>;
  samples: string[];
}

/** What the closing flush hands the reporter for one kind-and-key. */
export interface TallyReport {
  kind: string;
  key: string;
  total: number;
  /** The breakdown, most frequent first. */
  details: Array<[string, number]>;
  /** The first few identifiers (frame fingerprints), so a duplicate can be paired with a LOST line. */
  samples: string[];
}

/** Identifiers kept per kind and key. */
const MAX_SAMPLES = 5;

const tallies = new Map<string, Map<string, Tally>>();
let openWindows = 0;

/** A bulk-ingest window opened. */
export function openTallyDrain(): void {
  openWindows++;
}

/** Whether a window is open, i.e. whether {@link absorbDuringDrain} would count. */
export function isTallyDrainOpen(): boolean {
  return openWindows > 0;
}

/**
 * Counts one event for the closing report when a window is open.
 *
 * @returns true when absorbed (the caller says nothing now), false when no window is open (the
 *   caller says its own line)
 */
export function absorbDuringDrain(
  kind: string,
  key: string,
  detail: string,
  sample?: string
): boolean {
  if (openWindows === 0) return false;
  let byKey = tallies.get(kind);
  if (!byKey) {
    byKey = new Map();
    tallies.set(kind, byKey);
  }
  let tally = byKey.get(key);
  if (!tally) {
    tally = { total: 0, details: new Map(), samples: [] };
    byKey.set(key, tally);
  }
  tally.total++;
  if (sample !== undefined && tally.samples.length < MAX_SAMPLES) tally.samples.push(sample);
  tally.details.set(detail, (tally.details.get(detail) ?? 0) + 1);
  return true;
}

/**
 * A bulk-ingest window closed. The last one out hands every counted kind-and-key to `report` and
 * forgets them; an earlier close of a nested window says nothing.
 */
export function closeTallyDrain(report: (r: TallyReport) => void): void {
  if (openWindows > 0) openWindows--;
  if (openWindows > 0) return;
  const done = [...tallies.entries()];
  tallies.clear();
  for (const [kind, byKey] of done) {
    for (const [key, tally] of byKey) {
      report({
        kind,
        key,
        total: tally.total,
        details: [...tally.details.entries()].sort((a, b) => b[1] - a[1]),
        samples: tally.samples,
      });
    }
  }
}

/** Forgets every count and closes every window (a fresh session, a test). */
export function resetDrainTally(): void {
  tallies.clear();
  openWindows = 0;
}

/**
 * The one line a drain says for a counted kind-and-key. `key` is a group or conversation id, cut
 * to eight characters like every other id in a log.
 */
export function describeDrainTally(r: TallyReport): string {
  const split = r.details.map(([detail, n]) => `${n} ${detail}`).join(', ');
  const who = `${r.key.slice(0, 8)}…`;
  if (r.kind === 'duplicate-delivery') {
    return `[MLS] ${r.total} duplicate deliveries for ${who} acknowledged silently during this drain (already read by: ${split}${r.samples.length > 0 ? `; first frames ${r.samples.join(', ')}` : ''})`;
  }
  if (r.kind === 'read-save-held') {
    return `[READ] ${r.total} save(s) of ${who} held for the window's close, written once now`;
  }
  return `[DRAIN] ${r.total} x ${r.kind} for ${who} (${split})`;
}
