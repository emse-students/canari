import type { AssociationCalendarEvent } from './entities/association-calendar-event.entity';

export const MINUTE_MS = 60_000;

/** An instant at the minute, the precision the form shows (seconds are not part of what was read). */
export function minute(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const t = (value instanceof Date ? value : new Date(value)).getTime();
  return Number.isNaN(t) ? null : Math.floor(t / MINUTE_MS);
}

/** The plain values an owed event write (edit or delete) names as the state it was made from. */
export interface EventBaseFields {
  title?: string;
  description?: string | null;
  startsAt?: string;
  endsAt?: string | null;
  kind?: string;
}

/**
 * THE ONE COMPARISON of an owed event write's `base` against the stored event, shared by the edit
 * guard (`EVENT_EDIT_STALE`) and the delete guard (`EVENT_DELETE_STALE`), which keep their own codes.
 * Texts are compared TRIMMED on both sides (the write trims what it stores); dates at the minute.
 * A field absent from `base` is not compared, except that `strict` (the delete) always compares the
 * title and the start, so a base missing them reads as changed, the safe side.
 *
 * @returns the names of the fields that differ, empty when the event still holds the base.
 */
export function staleEventFields(
  ev: Pick<AssociationCalendarEvent, 'title' | 'description' | 'startsAt' | 'endsAt' | 'kind'>,
  base: EventBaseFields,
  strict = false
): string[] {
  const stale: string[] = [];
  if ((strict || base.title !== undefined) && (ev.title ?? '').trim() !== (base.title ?? '').trim())
    stale.push('title');
  if (
    base.description !== undefined &&
    (ev.description ?? '').trim() !== (base.description ?? '').trim()
  ) {
    stale.push('description');
  }
  if ((strict || base.startsAt !== undefined) && minute(ev.startsAt) !== minute(base.startsAt)) {
    stale.push('startsAt');
  }
  if (base.endsAt !== undefined && minute(ev.endsAt) !== minute(base.endsAt)) {
    stale.push('endsAt');
  }
  if (base.kind !== undefined && ev.kind !== base.kind) stale.push('kind');
  return stale;
}
