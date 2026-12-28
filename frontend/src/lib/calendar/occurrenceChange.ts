/**
 * WHAT CHANGING ONE SESSION OF A SERIES SENDS (owner, 2026-12-24; docs/wiki/frontend/modules/calendar-recurrence.md).
 *
 * `PUT .../occurrences/:key` REPLACES the exception row of its scope, so the payload carries the
 * whole difference from the SERIES as stored, never from the session as shown: resending a title the
 * session already had keeps it, leaving a field out drops it. Pure: no network, no component.
 */
import type { AssociationCalendarFeedEvent, CalendarOccurrenceChange } from '$lib/associations/api';
import { toDatetimeLocalValue } from '$lib/utils/dates';
import { Log } from '$lib/utils/Log';

/** The scopes of the phone calendar's dialog. */
export type OccurrenceScope = 'one' | 'following';

/** What the occurrence form edits. `start` and `end` are `datetime-local` values (`YYYY-MM-DDTHH:mm`). */
export interface OccurrenceFormValues {
  title: string;
  description: string;
  start: string;
  end: string;
}

/** Minutes since the epoch of a local wall time, read as UTC so a difference is wall minutes. */
export function wallMinutes(local: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return null;
  return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 60_000);
}

/** A session row that can be edited: it knows its key, its original instant and the series it belongs to. */
export type EditableSession = Pick<
  AssociationCalendarFeedEvent,
  'title' | 'description' | 'startsAt' | 'endsAt' | 'occurrenceKey' | 'originalStartsAt' | 'series'
>;

/** True when `ev` is one session of a series (the only rows the session editor opens on). */
export function isSession(
  ev: Partial<EditableSession>
): ev is EditableSession & { occurrenceKey: string; originalStartsAt: string } {
  return !!ev.occurrenceKey && !!ev.originalStartsAt;
}

/** The form a session opens with: what the session shows now. */
export function occurrenceFormValuesFrom(ev: EditableSession): OccurrenceFormValues {
  return {
    title: ev.title,
    description: ev.description ?? '',
    start: toDatetimeLocalValue(ev.startsAt),
    end: ev.endsAt ? toDatetimeLocalValue(ev.endsAt) : '',
  };
}

/**
 * The payload for `values`, as the difference from the series: a title or description other than the
 * series', a start other than the ORIGINAL instant (wall minutes), a length other than the series'.
 * `null` when the end is before the start (the form refuses it).
 */
export function occurrencePayload(
  ev: EditableSession & { originalStartsAt: string },
  values: OccurrenceFormValues,
  scope: OccurrenceScope
): CalendarOccurrenceChange | null {
  const seriesTitle = ev.series?.title ?? ev.title;
  const seriesDescription = ev.series?.description ?? ev.description ?? '';
  const start = wallMinutes(values.start);
  const original = wallMinutes(toDatetimeLocalValue(ev.originalStartsAt));
  if (start === null || original === null) {
    Log.d('occurrencePayload: a start is not a local time', values.start);
    return null;
  }
  const end = values.end ? wallMinutes(values.end) : null;
  if (end !== null && end < start) return null;

  const payload: CalendarOccurrenceChange = { scope };
  if (values.title.trim() !== seriesTitle) payload.title = values.title.trim();
  if (values.description.trim() !== seriesDescription.trim()) {
    payload.description = values.description.trim();
  }
  if (start !== original) payload.shiftMinutes = start - original;
  if (end !== null) {
    const baseStart = ev.series ? wallMinutes(toDatetimeLocalValue(ev.series.startsAt)) : null;
    const baseEnd =
      ev.series?.endsAt != null ? wallMinutes(toDatetimeLocalValue(ev.series.endsAt)) : null;
    const baseLength = baseStart !== null && baseEnd !== null ? baseEnd - baseStart : null;
    if (end - start !== baseLength) payload.durationMinutes = end - start;
  }
  Log.d('occurrencePayload', { scope, keys: Object.keys(payload) });
  return payload;
}

/** True when `payload` moves the session (its start or its length): the BDE is asked again for it. */
export function movesSession(payload: CalendarOccurrenceChange): boolean {
  return payload.shiftMinutes !== undefined || payload.durationMinutes !== undefined;
}
