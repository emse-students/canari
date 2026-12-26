import { createHash } from 'node:crypto';
import { ConflictException, Logger } from '@nestjs/common';
import type { AssociationCalendarEvent } from './entities/association-calendar-event.entity';

const logger = new Logger('EventDeleteBase');

/** Refusal code of an owed event delete written from a state the event no longer holds. */
export const EVENT_DELETE_STALE = 'EVENT_DELETE_STALE';

/**
 * What an owed (offline) delete was confirmed on: the event as the member saw it, and `marker`, the
 * {@link registrationMarkers registration marker} the SERVER served with that event. No device clock
 * is part of it: a marker the server computes now either equals the one it served or it does not.
 * An event read from a server that served none carries an empty marker and is refused (the safe side).
 */
export interface EventDeleteBase {
  title: string;
  description?: string | null;
  startsAt: string;
  endsAt?: string | null;
  kind?: string;
  marker: string;
}

const MINUTE_MS = 60_000;
const minute = (v: Date | string | null | undefined): number | null => {
  if (v === null || v === undefined) return null;
  const t = (v instanceof Date ? v : new Date(v)).getTime();
  return Number.isNaN(t) ? null : Math.floor(t / MINUTE_MS);
};

/** The raw query function of a repository (`Repository.query`). */
export type RawQuery = (sql: string, params: unknown[]) => Promise<unknown[]>;

/**
 * THE REGISTRATION MARKER of each event: what its delete would cascade to (migrations 249, 250),
 * summarised as a short hash of two parts. The registrations (`event_participants`, insert and delete
 * only) are a count and the newest creation instant (epoch ms, as the DATABASE read it): a registration
 * that arrives changes both, a leave followed by a join the newest one. The per-session changes
 * (`association_calendar_event_exceptions`) are a CONTENT hash of every row, because they are also
 * UPDATED in place (an upsert on the same session, a BDE validating or rejecting a move) with the count
 * and the creation instant unchanged, and the table has no update clock. The marker thus moves
 * whatever the device clock says. Served with the event in the feeds and recomputed by the guard: one aggregate per table for
 * a whole page of events.
 */
export async function registrationMarkers(
  query: RawQuery,
  eventIds: string[]
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (eventIds.length === 0) return out;
  const part = (await query(
    `SELECT "eventId" AS id, count(*)::text AS n,
            coalesce(floor(extract(epoch FROM max("createdAt")) * 1000)::bigint::text, '0') AS newest
       FROM event_participants WHERE "eventId" = ANY($1::uuid[]) GROUP BY "eventId"`,
    [eventIds]
  )) as { id: string; n: string; newest: string }[];
  const exc = (await query(
    `SELECT event_id AS id, count(*)::text AS n,
            md5(string_agg(x::text, '|' ORDER BY x.id)) AS newest
       FROM association_calendar_event_exceptions x WHERE event_id = ANY($1::uuid[]) GROUP BY event_id`,
    [eventIds]
  )) as { id: string; n: string; newest: string }[];
  const p = new Map(part.map((r) => [r.id, `${r.n}.${r.newest}`]));
  const x = new Map(exc.map((r) => [r.id, `${r.n}.${r.newest}`]));
  // OPAQUE: the feeds are readable by anyone who sees the event, and the counts are not theirs to read.
  for (const id of eventIds) {
    const digest = `${p.get(id) ?? '0.0'}:${x.get(id) ?? '0.0'}`;
    out.set(id, createHash('sha256').update(digest).digest('hex').slice(0, 16));
  }
  return out;
}

/**
 * AN OWED DELETE NEVER DESTROYS WHAT IT DID NOT SEE (charter principle 2). The delete cascades to the
 * registrations and the per-session exceptions of the event (migrations 249 and 250), and an offline
 * tap can be replayed days later: a registration made, or an edit done, after the member confirmed
 * would go with it. A delete carrying a `base` is therefore refused with a typed 409 when the event
 * no longer holds the fields it was confirmed on, or when its {@link registrationMarkers marker} is no
 * longer the one the server served. No payment or ticket hangs off an event row (a form's answers live
 * in the form), so those two are everything the cascade takes. A delete with no base (a direct,
 * online tap) is unaffected. The caller computes `currentMarker` BEFORE any mutation.
 *
 * @throws ConflictException `EVENT_DELETE_STALE`.
 */
export function assertEventDeleteBase(
  ev: Pick<
    AssociationCalendarEvent,
    'id' | 'title' | 'description' | 'startsAt' | 'endsAt' | 'kind'
  >,
  base: EventDeleteBase | undefined,
  currentMarker: string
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
  // An empty marker (an event read from a server that served none) never equals a computed one.
  if (base.marker !== currentMarker) stale.push('registrations-or-sessions');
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
