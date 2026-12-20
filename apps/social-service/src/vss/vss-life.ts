/**
 * THE LIFE OF A DOSSIER ON THE SERVER: what it keeps of the life cycle (docs/wiki/vss-reporting.md,
 * "Life of a dossier") and when it acts on it. Pure functions, so every rule is a test and no rule
 * hides in a query.
 *
 * Only WEEKS exist here, as everywhere in VSS: the server stores no finer time beside a report. Each
 * deadline is therefore rounded LATER, never earlier: a report is never destroyed before the number
 * the scheme published, and an erase never before its delay (the depositor's request may have come
 * any time in its week, so it is taken at the END of that week).
 */
import type { CaseState } from './vss-dossier';

/** Retention after closure until the referents give their number (owner, 2026-12-19). */
export const DEFAULT_RETENTION_YEARS = 5;
/** The delay of an erase until the referents give their number (owner, 2026-12-19). */
export const DEFAULT_ERASE_DELAY_DAYS = 14;
/** A dossier still received this many weeks after its filing week is reminded, once. */
export const REMINDER_WEEKS = 2;
/** The longest delay a scheme may publish: a year, a bound against a delay that is no longer a delay. */
export const MAX_ERASE_DELAY_DAYS = 365;

const DAY_MS = 86_400_000;

const parse = (day: string): Date => new Date(`${day}T00:00:00Z`);
const format = (date: Date): string => date.toISOString().slice(0, 10);

/** The first Monday on or after a date: the only kind of date the server keeps. */
export function mondayOnOrAfter(day: string): string {
  const date = parse(day);
  const behind = (8 - date.getUTCDay()) % 7;
  return format(new Date(date.getTime() + behind * DAY_MS));
}

/**
 * The week an erase asked for in `requestWeek` is due: the first Monday on or after the END of that
 * week plus the delay, so it is never sooner than `delayDays` after the request.
 */
export function eraseDueWeek(requestWeek: string, delayDays: number): string {
  const end = parse(requestWeek).getTime() + 7 * DAY_MS;
  return mondayOnOrAfter(format(new Date(end + delayDays * DAY_MS)));
}

/** The week a dossier closed in `closedWeek` is destroyed: `years` after the END of that week, rounded up. */
export function destroyWeek(closedWeek: string, years: number): string {
  const end = new Date(parse(closedWeek).getTime() + 7 * DAY_MS);
  const later = new Date(
    Date.UTC(end.getUTCFullYear() + years, end.getUTCMonth(), end.getUTCDate())
  );
  return mondayOnOrAfter(format(later));
}

/** Whether a dossier received in `openWeek` is due its one reminder in `now`'s week. */
export function reminderDue(openWeek: string, now: string): boolean {
  return parse(now).getTime() >= parse(openWeek).getTime() + REMINDER_WEEKS * 7 * DAY_MS;
}

/** The numbers a scheme publishes in its signed document, or the defaults for what it does not say. */
export interface SchemeNumbers {
  retentionYears: number;
  eraseDelayDays: number;
}

/** Why a form's numbers could not be read: classified at the throw, since a deletion is decided from them. */
export type SchemeNumbersFault = 'missing' | 'unparseable' | 'out-of-range';

/** A form whose numbers cannot be trusted: the caller refuses the act and logs the code, never a default. */
export class SchemeNumbersError extends Error {
  constructor(readonly fault: SchemeNumbersFault) {
    super(fault);
  }
}

/**
 * Reads one number: an ABSENT one (a form signed before the life cycle) is the default, as on the phones;
 * a PRESENT one that is not a whole number in bounds is an error, never silently replaced.
 */
function readNumber(
  doc: Record<string, unknown>,
  name: string,
  min: number,
  max: number,
  fallback: number
): number {
  const value = doc[name];
  if (value === undefined) return fallback;
  if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max)
    return value;
  throw new SchemeNumbersError('out-of-range');
}

/**
 * Reads `retentionYears` and `eraseDelayDays` out of a form the dossier was FILED under. A missing or
 * unparseable form, or a number out of bounds, throws a {@link SchemeNumbersError}: these numbers decide
 * a deletion, so the server refuses the act rather than invent a delay. A number the form does not say
 * is the default (a form signed before the life cycle), the phones' own rule.
 */
export function schemeNumbers(content: string | null): SchemeNumbers {
  if (content === null) throw new SchemeNumbersError('missing');
  let doc: unknown;
  try {
    doc = JSON.parse(content);
  } catch {
    throw new SchemeNumbersError('unparseable');
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new SchemeNumbersError('unparseable');
  }
  const fields = doc as Record<string, unknown>;
  return {
    retentionYears: readNumber(fields, 'retentionYears', 1, 30, DEFAULT_RETENTION_YEARS),
    eraseDelayDays: readNumber(
      fields,
      'eraseDelayDays',
      1,
      MAX_ERASE_DELAY_DAYS,
      DEFAULT_ERASE_DELAY_DAYS
    ),
  };
}

/** What the server acts on, kept on a dossier's row (migration 237). Dates are Mondays, as text. */
export interface LifeRow {
  state: CaseState;
  closedWeek: string | null;
  destroyWeek: string | null;
  eraseDueWeek: string | null;
  /** Set by a restore that handed back an erase entry: it keeps the ERASE, never the retention. */
  held: boolean;
}

/**
 * THE ALLOWLIST OF DELETION: the states in which a dossier may be destroyed, and nothing else.
 * Either the depositor's erase fell due (and was not taken back: a cancel clears the week in the same
 * transaction as its entry), or the dossier is CLOSED OR WITHDRAWN and its retention has run out (it runs
 * from the closure, or from the withdrawal, which no referent can follow by a closure). A received or
 * taken dossier with no erase pending is never deleted, whatever its dates say. A HELD dossier is kept
 * from an erase alone.
 */
export function deletableIn(row: LifeRow, now: string): boolean {
  if (row.eraseDueWeek !== null && row.eraseDueWeek <= now && !row.held) return true;
  return retentionRanOut(row, now);
}

/**
 * Whether the RETENTION of a closed or withdrawn dossier has run out. A hold (a restore may have lost a
 * depositor's erase-cancel) keeps an erase, never this: otherwise anybody able to hand an entry back
 * could keep a dossier past the retention the scheme promised.
 */
export function retentionRanOut(row: LifeRow, now: string): boolean {
  return (
    (row.state === 'closed' || row.state === 'withdrawn') &&
    row.destroyWeek !== null &&
    row.destroyWeek <= now
  );
}
