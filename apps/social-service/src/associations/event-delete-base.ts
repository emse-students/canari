import { ConflictException, Logger } from '@nestjs/common';
import type { AssociationCalendarEvent } from './entities/association-calendar-event.entity';

const logger = new Logger('EventDeleteBase');

/** Refusal code of an owed event delete written from a state the event no longer holds. */
export const EVENT_DELETE_STALE = 'EVENT_DELETE_STALE';

/**
 * What an owed (offline) delete started from: the event as the member saw it when they confirmed,
 * and `at`, the instant they confirmed (an ISO date, the CLIENT's clock: a skew only ever errs toward
 * a spurious refusal when the device is behind, and a registration within the skew when it is ahead).
 */
export interface EventDeleteBase {
  title: string;
  description?: string | null;
  startsAt: string;
  endsAt?: string | null;
  kind?: string;
  at: string;
}

/** What the database holds that a delete would destroy and the member did not see. */
export interface EventDeleteFacts {
  /** `event_participants` rows (registrations, reminder choices) created after `base.at`. */
  participantsSince: number;
  /** Per-session changes (`association_calendar_event_exceptions`) created after `base.at`. */
  exceptionsSince: number;
}

const MINUTE_MS = 60_000;
const minute = (v: Date | string | null | undefined): number | null => {
  if (v === null || v === undefined) return null;
  const t = (v instanceof Date ? v : new Date(v)).getTime();
  return Number.isNaN(t) ? null : Math.floor(t / MINUTE_MS);
};

/** The instant `base.at` names, or null when it does not parse (then every row counts as newer). */
export function baseInstant(base: EventDeleteBase): Date | null {
  const d = new Date(base.at);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * AN OWED DELETE NEVER DESTROYS WHAT IT DID NOT SEE (charter principle 2). The delete cascades to the
 * registrations and the per-session exceptions of the event (migrations 249 and 250), and an offline
 * tap can be replayed days later: a registration made, or an edit done, after the member confirmed
 * would go with it. A delete carrying a `base` is therefore refused with a typed 409 when the event
 * no longer holds the fields it was confirmed on, or when a registration or a session change was
 * created after `base.at`. No payment or ticket hangs off an event row (a form's answers live in the
 * form), so those two are everything the cascade takes. A delete with no base (a direct, online tap)
 * is unaffected. The caller reads {@link EventDeleteFacts} BEFORE any mutation.
 *
 * @throws ConflictException `EVENT_DELETE_STALE`.
 */
export function assertEventDeleteBase(
  ev: Pick<
    AssociationCalendarEvent,
    'id' | 'title' | 'description' | 'startsAt' | 'endsAt' | 'kind'
  >,
  base: EventDeleteBase | undefined,
  facts: EventDeleteFacts
): void {
  if (!base) return;
  const stale: string[] = [];
  if ((ev.title ?? '').trim() !== base.title.trim()) stale.push('title');
  if (
    base.description !== undefined &&
    (ev.description ?? '').trim() !== (base.description ?? '').trim()
  ) {
    stale.push('description');
  }
  if (minute(ev.startsAt) !== minute(base.startsAt)) stale.push('startsAt');
  if (base.endsAt !== undefined && minute(ev.endsAt) !== minute(base.endsAt)) stale.push('endsAt');
  if (base.kind !== undefined && ev.kind !== base.kind) stale.push('kind');
  if (facts.participantsSince > 0) stale.push('registrations');
  if (facts.exceptionsSince > 0) stale.push('sessions');
  if (stale.length === 0) return;
  logger.warn(
    `[DELETE-OWED] event ${ev.id.slice(0, 8)} changed since the owed delete was confirmed (${stale.join(',')})`
  );
  throw new ConflictException({
    statusCode: 409,
    code: EVENT_DELETE_STALE,
    message: 'This event changed since you confirmed its deletion',
  });
}
