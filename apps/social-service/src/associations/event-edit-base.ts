import { ConflictException, Logger } from '@nestjs/common';
import type { AssociationCalendarEvent } from './entities/association-calendar-event.entity';

const logger = new Logger('EventEditBase');

/** Refusal code of an owed event edit written from a state the event no longer holds. */
export const EVENT_EDIT_STALE = 'EVENT_EDIT_STALE';

/** What an owed edit started from: only the fields it changes, as the form read them. */
export interface EventEditBase {
  title?: string;
  description?: string | null;
  startsAt?: string;
  endsAt?: string | null;
  kind?: string;
}

export const MINUTE_MS = 60_000;

/** An instant at the minute, the precision the form shows (seconds are not part of what was read). */
export function minute(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const t = (value instanceof Date ? value : new Date(value)).getTime();
  return Number.isNaN(t) ? null : Math.floor(t / MINUTE_MS);
}

/**
 * AN OWED EVENT EDIT NEVER OVERWRITES A NEWER STATE. An edit made offline is sent at the reconnect,
 * maybe days later, after an organiser moved the event or reworded it. It therefore names the value of
 * each field it changes as it read it, and an event that no longer holds one of them is a typed 409
 * the member is told about. Only the changed fields are compared, so an unrelated change (a co-organiser,
 * a recurrence) never refuses an edit nobody contradicted, and an edit sending only the changed fields
 * cannot overwrite what it did not touch.
 *
 * Texts are compared TRIMMED on both sides: the write trims what it stores, so a legacy untrimmed
 * stored value must not read as a change the member never saw.
 *
 * @throws ConflictException `EVENT_EDIT_STALE` when a named field changed since.
 */
export function assertEventEditBase(
  ev: Pick<
    AssociationCalendarEvent,
    'id' | 'title' | 'description' | 'startsAt' | 'endsAt' | 'kind'
  >,
  base: EventEditBase | undefined
): void {
  if (!base) return;
  const stale: string[] = [];
  if (base.title !== undefined && (ev.title ?? '').trim() !== base.title.trim())
    stale.push('title');
  if (
    base.description !== undefined &&
    (ev.description ?? '').trim() !== (base.description ?? '').trim()
  ) {
    stale.push('description');
  }
  if (base.startsAt !== undefined && minute(ev.startsAt) !== minute(base.startsAt)) {
    stale.push('startsAt');
  }
  if (base.endsAt !== undefined && minute(ev.endsAt) !== minute(base.endsAt)) {
    stale.push('endsAt');
  }
  if (base.kind !== undefined && ev.kind !== base.kind) stale.push('kind');
  if (stale.length === 0) return;
  logger.warn(
    `[EDIT-OWED] event ${ev.id.slice(0, 8)} changed since the owed edit was written (${stale.join(',')})`
  );
  throw new ConflictException({
    statusCode: 409,
    code: EVENT_EDIT_STALE,
    message: 'This event changed since you wrote this edit',
  });
}

/**
 * AN OWED DATE NEVER MEETS A SERIES IT WAS NOT WRITTEN FOR. An event single when the form opened may
 * have become a series before the replay; a PATCH with a date and no `recurrence` on a stored series
 * touches the text only (`seriesDatesLocked`) and would answer 200 with the date dropped. An owed edit
 * (it carries a `base`) in that case is the same typed 409 as any other changed state.
 *
 * @throws ConflictException `EVENT_EDIT_STALE` for an owed date sent to a stored series without its rule.
 */
export function assertOwedDateNotOnSeries(
  ev: Pick<AssociationCalendarEvent, 'id'>,
  isSeries: boolean,
  dto: { base?: unknown; startsAt?: string; endsAt?: string; recurrence?: unknown }
): void {
  if (!dto.base || !isSeries || dto.recurrence !== undefined) return;
  if (dto.startsAt === undefined && dto.endsAt === undefined) return;
  logger.warn(`[EDIT-OWED] event ${ev.id.slice(0, 8)} became a series since the owed date edit`);
  throw new ConflictException({
    statusCode: 409,
    code: EVENT_EDIT_STALE,
    message: 'This event became a recurring series since you wrote this edit',
  });
}
