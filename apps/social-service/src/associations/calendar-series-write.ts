/**
 * WHAT CHANGING ONE SESSION OF A SERIES MEANS (owner, 2026-12-24; docs/wiki/frontend/modules/calendar-recurrence.md),
 * decided here so the service only applies it. Pure: no database.
 *
 * The phone-calendar model: "this session only" or "this session and the following". Both are stored
 * as exceptions keyed by the session's ORIGINAL instant, so a moved session keeps the key a member's
 * note hangs on. The one thing that is not an exception is CANCELLING the following sessions: that
 * ends the series the day of the last kept session (and forgets the exceptions it no longer holds).
 */
import {
  epochDayToDate,
  expandSeries,
  MAX_SHIFT_MINUTES,
  parisWall,
  parseOccurrenceKey,
  type RecurrenceRule,
  type SeriesException,
} from './calendar-recurrence';
import type { AssociationRefusalCode } from '../common/association-refusal-codes';

/** A refused change, as a code of the associations area; the service picks the HTTP class from the code. */
export class SeriesWriteError extends Error {
  constructor(readonly code: AssociationRefusalCode) {
    super(code);
    this.name = 'SeriesWriteError';
  }
}

/** What the caller sent (see `SetCalendarOccurrenceDto`). */
export interface OccurrenceChangeInput {
  scope: 'one' | 'following';
  cancelled?: boolean;
  title?: string;
  description?: string;
  shiftMinutes?: number;
  durationMinutes?: number;
}

/** What to do with it. */
export type OccurrencePlan =
  | { kind: 'truncate'; until: string; deleteFrom: Date }
  | { kind: 'upsert'; row: SeriesException }
  | { kind: 'clear'; originalStart: Date; scope: 'one' | 'following' };

/**
 * Settles a change of the session `key`. Refuses, with a typed code, a key that is not a session of
 * this series, a move of more than a week, a length outside a minute to a week, and the cancellation
 * of every session (that is deleting the event).
 */
export function planOccurrenceChange(
  base: { startsAt: Date; endsAt: Date | null },
  rule: RecurrenceRule,
  exceptions: readonly SeriesException[],
  key: string,
  input: OccurrenceChangeInput
): OccurrencePlan {
  const original = parseOccurrenceKey(key);
  if (!original) throw new SeriesWriteError('OCCURRENCE_KEY_INVALID');
  const all = expandSeries(base, rule, exceptions);
  const index = all.findIndex((o) => o.originalStart.getTime() === original.getTime());
  if (index < 0) throw new SeriesWriteError('OCCURRENCE_NOT_FOUND');

  const shift = input.shiftMinutes ?? null;
  if (shift !== null && Math.abs(shift) > MAX_SHIFT_MINUTES) {
    throw new SeriesWriteError('OCCURRENCE_SHIFT_TOO_FAR');
  }
  const duration = input.durationMinutes ?? null;
  if (duration !== null && (duration < 1 || duration > MAX_SHIFT_MINUTES)) {
    throw new SeriesWriteError('OCCURRENCE_DURATION_INVALID');
  }

  if (input.scope === 'following' && input.cancelled === true) {
    if (index === 0) throw new SeriesWriteError('OCCURRENCE_CANCEL_ALL');
    // The series now ends on the last kept session's own (Paris) date.
    const lastKept = all[index - 1].originalStart;
    return {
      kind: 'truncate',
      until: epochDayToDate(parisWall(lastKept).epochDay),
      deleteFrom: original,
    };
  }

  const title = input.title?.trim() ? input.title.trim() : null;
  const description = input.description?.trim() ? input.description.trim() : null;
  const cancelled = input.cancelled === true;
  const nothing =
    !cancelled && title === null && description === null && shift === null && duration === null;
  if (nothing) return { kind: 'clear', originalStart: original, scope: input.scope };
  return {
    kind: 'upsert',
    row: {
      originalStart: original,
      scope: input.scope,
      cancelled,
      title,
      description,
      shiftMinutes: shift,
      durationMinutes: duration,
    },
  };
}
