import {
  expandSeries,
  readStoredRule,
  type SeriesException,
  type SeriesOccurrence,
} from '../associations/calendar-recurrence';

/**
 * THE SESSIONS OF A SERIES, AS PARTICIPATION SEES THEM (docs/wiki/event-participation.md, "Series").
 *
 * PURE: no database, no clock. A session is named by its ORIGINAL instant (`t<ms>`), which a move
 * never changes, so a registration survives a move; what a move changes is the instant the reminder
 * and the "started" test are judged against. Only the PUBLIC reading counts: a move still waiting for
 * the BDE (or refused) moves nothing, so nobody is reminded at a time the agenda does not show.
 */

/** The facts of a series row this module reads. */
export interface SeriesRow {
  startsAt: Date;
  endsAt: Date | null;
  recurrence: unknown;
}

/** One live session: its key and the instant it is shown at. */
export interface LiveSession {
  key: string;
  startsAt: Date;
}

/** The sessions of a series as the public agenda shows them (cancelled ones dropped), in order. */
export function liveSessionsOf(
  row: SeriesRow,
  exceptions: readonly SeriesException[]
): LiveSession[] {
  const rule = readStoredRule(row.recurrence);
  if (!rule) return [];
  return expandSeries({ startsAt: row.startsAt, endsAt: row.endsAt }, rule, exceptions)
    .filter((o: SeriesOccurrence) => o.state !== 'cancelled')
    .map((o) => ({ key: o.key, startsAt: o.startsAt }))
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

/** Whether the row is a series (it carries a rule that reads back). */
export function isSeries(row: Pick<SeriesRow, 'recurrence'>): boolean {
  return readStoredRule(row.recurrence) !== null;
}

/**
 * The sessions whose shown instant (or presence) differs between two sets of exceptions: exactly the
 * sessions whose reminder must be planned again. A pending move changes neither set's public reading,
 * so it yields nothing until the BDE validates it - "only the moved one" (owner, 2026-12-24).
 */
export function changedSessionKeys(
  row: SeriesRow,
  before: readonly SeriesException[],
  after: readonly SeriesException[]
): string[] {
  const shown = (ex: readonly SeriesException[]) =>
    new Map(liveSessionsOf(row, ex).map((s) => [s.key, s.startsAt.getTime()]));
  const was = shown(before);
  const now = shown(after);
  const keys = new Set([...was.keys(), ...now.keys()]);
  return [...keys].filter((k) => was.get(k) !== now.get(k)).sort();
}
