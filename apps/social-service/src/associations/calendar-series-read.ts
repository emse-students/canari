/**
 * HOW A SERIES IS SERVED ON A READ (owner, 2026-12-24; docs/wiki/frontend/modules/calendar-recurrence.md).
 *
 * The queries hand back ONE row per series (its first session plus its rule). This file turns those
 * rows into what the reader's route promised, in the SAME place for every route:
 *
 * - `expand`: one entry per live session in the window, each carrying the series `id` (every route
 *   takes the event's id) and its own `occurrenceKey`. Only a client that asked for it
 *   (`?occurrences=1`) gets this: its keyed lists use `occurrenceKey ?? id`.
 * - `next`: the FIRST live session in the window, as an ordinary event row. This is what every older
 *   build reads, so it never meets two rows of one id (a keyed list refuses duplicates) and still
 *   sees a recurring event as an event.
 * - `raw`: the series row untouched, with its changes attached, for the iCal export (RRULE, EXDATE,
 *   RECURRENCE-ID are written from the rule, never from an expansion).
 */
import {
  expandSeries,
  occurrencesInWindow,
  readStoredRule,
  type RecurrenceRule,
  type SeriesException,
  type SeriesOccurrence,
} from './calendar-recurrence';

export type SeriesReadMode = 'expand' | 'next' | 'raw';

/**
 * The mode a JSON route serves a series in: `?occurrences=1` (or `true`) is the opt-in of a client
 * that keys its lists by `occurrenceKey ?? id`; anything else is the older client's `next`.
 */
export function seriesModeOf(raw: string | undefined): SeriesReadMode {
  return raw === '1' || raw === 'true' ? 'expand' : 'next';
}

/** The minimum a row needs to be a series member: what the serialisers of both queries share. */
export interface SeriesReadable {
  id: string;
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string | null;
  recurrence?: RecurrenceRule | null;
}

/** What a session of a `raw` series changed, for the iCal export. */
export interface SeriesChange {
  key: string;
  originalStart: string;
  state: 'changed' | 'cancelled';
  startsAt: string;
  endsAt: string | null;
  title: string | null;
  description: string | null;
}

/** The window of a read: any bound may be open; `notBefore` is the reader's promo cutoff. */
export interface SeriesWindow {
  from: Date | null;
  to: Date | null;
  notBefore: Date | null;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** The sessions of `row` the reader may see in `window`, live ones only, in order. */
export function liveSessions(
  row: SeriesReadable,
  exceptions: readonly SeriesException[],
  window: SeriesWindow,
  showPendingMoves = false
): SeriesOccurrence[] {
  const rule = readStoredRule(row.recurrence);
  if (!rule) return [];
  const all = expandSeries(
    { startsAt: new Date(row.startsAt), endsAt: row.endsAt ? new Date(row.endsAt) : null },
    rule,
    exceptions,
    { showPendingMoves }
  );
  const inWindow = occurrencesInWindow(all, window.from, window.to);
  return window.notBefore
    ? inWindow.filter((o) => o.startsAt.getTime() >= window.notBefore!.getTime())
    : inWindow;
}

/**
 * Applies the read `mode` to `rows`. A row without a stored rule passes through untouched (a series
 * row whose rule cannot be read is kept as its first session: failing open on a corrupt rule would
 * hide an event, which is worse than showing one session). The result is ordered by start.
 */
export function applySeries<T extends SeriesReadable>(
  rows: readonly T[],
  exceptionsOf: (eventId: string) => readonly SeriesException[],
  window: SeriesWindow,
  mode: SeriesReadMode,
  showPendingMoves = false,
  onUnreadableRule: (eventId: string) => void = () => undefined
): T[] {
  const out: T[] = [];
  for (const row of rows) {
    const rule = readStoredRule(row.recurrence);
    if (!rule) {
      if (row.recurrence) onUnreadableRule(row.id);
      out.push(row);
      continue;
    }
    const exceptions = exceptionsOf(row.id);
    if (mode === 'raw') {
      const changes = expandSeries(
        { startsAt: new Date(row.startsAt), endsAt: row.endsAt ? new Date(row.endsAt) : null },
        rule,
        exceptions
      )
        .filter((o) => o.state !== 'regular')
        .map((o): SeriesChange => ({
          key: o.key,
          originalStart: o.originalStart.toISOString(),
          state: o.state as 'changed' | 'cancelled',
          startsAt: o.startsAt.toISOString(),
          endsAt: iso(o.endsAt),
          title: o.title,
          description: o.description,
        }));
      out.push({ ...row, recurrence: rule, seriesChanges: changes } as T);
      continue;
    }
    const sessions = liveSessions(row, exceptions, window, showPendingMoves);
    for (const s of mode === 'next' ? sessions.slice(0, 1) : sessions) {
      out.push({
        ...row,
        recurrence: rule,
        startsAt: s.startsAt.toISOString(),
        endsAt: iso(s.endsAt),
        title: s.title ?? row.title,
        description: s.description ?? row.description,
        // The series as STORED: an editor opened on a session seeds its form from these, never from the
        // session's own (possibly moved or reworded) values, or saving would rewrite the whole series.
        series: {
          startsAt: row.startsAt,
          endsAt: row.endsAt,
          title: row.title,
          description: row.description,
        },
        occurrenceKey: s.key,
        originalStartsAt: s.originalStart.toISOString(),
        occurrenceChanged: s.state === 'changed',
        // A move waiting for the BDE (shown greyed to readers of pending work) or refused (the session
        // stayed where the series puts it, and says why).
        ...(s.movePending ? { movePending: true } : {}),
        ...(s.moveRejected
          ? { moveRejected: true, moveRejectionReason: s.moveRejectionReason }
          : {}),
      } as T);
    }
  }
  return out.sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
}

/** One moved session waiting for the BDE, as the validators' queue shows it. */
export interface PendingMove {
  key: string;
  scope: 'one' | 'following';
  originalStartsAt: string;
  startsAt: string;
  endsAt: string | null;
}

/** The moved sessions of a series that wait for an answer, with the time each would take. */
export function pendingMovesOf(
  base: { startsAt: Date; endsAt: Date | null },
  rule: RecurrenceRule | null,
  exceptions: readonly SeriesException[]
): PendingMove[] {
  if (!rule) return [];
  const pending = exceptions.filter((e) => e.moveStatus === 'pending');
  if (pending.length === 0) return [];
  const shown = expandSeries(base, rule, exceptions, { showPendingMoves: true });
  return pending.flatMap((e) => {
    const o = shown.find((x) => x.originalStart.getTime() === e.originalStart.getTime());
    return o
      ? [
          {
            key: o.key,
            scope: e.scope,
            originalStartsAt: o.originalStart.toISOString(),
            startsAt: o.startsAt.toISOString(),
            endsAt: iso(o.endsAt),
          },
        ]
      : [];
  });
}
