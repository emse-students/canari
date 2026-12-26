import { ConflictException } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { refusalBody } from '../common/refusal-body';
import { partnerOrganiserOnlyRefusal, type EventWriteSide } from '../associations/event-write-side';
import type { SeriesException } from '../associations/calendar-recurrence';
import { PARTICIPATION_ERROR_CODES as CODES, type ParticipationMode } from './event-participation';
import { changedSessionKeys, isSeries, liveSessionsOf, type SeriesRow } from './event-sessions';

const logger = new Logger('ParticipationSettings');

/** The columns this module decides on an event row. */
export interface ParticipationColumns {
  id: string;
  participationMode: ParticipationMode;
  participantLimit: number | null;
  linkedFormId: string | null;
}

/** What an update may carry; ABSENT means unchanged (an older client knows neither field). */
export interface ParticipationUpdate {
  participationMode?: ParticipationMode;
  participantLimit?: number | null;
}

/**
 * THE ORGANISER'S SETTING "INSCRIPTION" ON AN EVENT WRITE (owner, 2026-12-24), applied to `ev` (the
 * caller saves) inside the event's lock transaction. A field the client does not send is NEVER
 * cleared: an older client resubmits every field it knows and knows none of these (the series PATCH
 * lesson, docs/wiki/event-participation.md).
 *
 * Refused with a typed 409, before any write:
 * - "Par formulaire" with no linked form (`FORM_REQUIRED`);
 * - leaving "simple" while people are registered (`MODE_HAS_PARTICIPANTS`: the organiser removes
 *   them or tells them first, never a silent drop of a list);
 * - a limit below the people already registered in any one session (`LIMIT_BELOW_COUNT`).
 * Entering "simple" discards the rows of the previous mode: they were only reminder choices of a
 * form's registrants, never participants, and must not become some.
 */
export async function applyParticipationUpdate(
  manager: EntityManager,
  ev: ParticipationColumns,
  update: ParticipationUpdate,
  side: EventWriteSide
): Promise<void> {
  const nextMode = update.participationMode ?? ev.participationMode;
  let nextLimit =
    update.participantLimit !== undefined ? update.participantLimit : ev.participantLimit;
  if (nextMode !== 'simple' && nextLimit !== null) {
    logger.debug(`event ${ev.id.slice(0, 8)}: a limit under mode ${nextMode} is dropped`);
    nextLimit = null;
  }
  if (nextMode === ev.participationMode && nextLimit === ev.participantLimit) return;
  logger.log(
    `event ${ev.id.slice(0, 8)}: participation ${ev.participationMode}/${ev.participantLimit} -> ${nextMode}/${nextLimit}`
  );
  if (side === 'partner') throw partnerOrganiserOnlyRefusal('participation');
  if (nextMode === 'form' && !ev.linkedFormId) {
    throw new ConflictException(refusalBody(409, CODES.FORM_REQUIRED));
  }
  const [peak]: Array<{ n: number }> = await manager.query(
    `SELECT COALESCE(max(c), 0)::int AS n FROM
       (SELECT count(*) AS c FROM event_participants WHERE "eventId" = $1 GROUP BY "occurrenceKey") t`,
    [ev.id]
  );
  if (ev.participationMode === 'simple' && nextMode !== 'simple' && peak.n > 0) {
    throw new ConflictException(refusalBody(409, CODES.MODE_HAS_PARTICIPANTS));
  }
  if (
    nextMode === 'simple' &&
    ev.participationMode === 'simple' &&
    nextLimit !== null &&
    peak.n > nextLimit
  ) {
    throw new ConflictException(refusalBody(409, CODES.LIMIT_BELOW_COUNT));
  }
  if (nextMode === 'simple' && ev.participationMode !== 'simple') {
    await manager.query(`DELETE FROM event_participants WHERE "eventId" = $1`, [ev.id]);
  }
  ev.participationMode = nextMode;
  ev.participantLimit = nextLimit;
}

/**
 * A MOVED EVENT RE-PLANS ITS REMINDERS: the start changed, so each person's delay runs again from
 * now - the claim is cleared and `reminderSetAt` is now, exactly as a booking's edit does (Q-R6: a new
 * start already inside a delay gets none). Only the single-event key '': a session of a series is
 * re-planned by its own move ({@link rearmMovedSessions}).
 */
export async function rearmReminders(manager: EntityManager, eventId: string): Promise<void> {
  const rows: unknown[] = await manager.query(
    `WITH rearmed AS (
       UPDATE event_participants SET "reminderSentAt" = NULL, "reminderSetAt" = now()
        WHERE "eventId" = $1 AND "occurrenceKey" = '' AND "reminderMinutes" IS NOT NULL RETURNING id
     ) SELECT id FROM rearmed`,
    [eventId]
  );
  logger.log(`event ${eventId.slice(0, 8)} moved: ${rows.length} reminder(s) re-planned`);
}

/**
 * A MOVED SESSION RE-PLANS ITS OWN REMINDERS, AND NO OTHER SESSION'S (owner, 2026-12-24: only the
 * session that moved). Called inside the event's lock transaction by every write that can change what
 * the agenda shows of a session (a move applied or undone, the BDE's verdict, the series' validation),
 * with the exceptions as they were and as they now are. The sessions are compared on the PUBLIC
 * reading, so a FIRST move waiting for the BDE re-plans nothing yet, and a validated one re-plans exactly
 * its sessions. A NEW pending move on a session whose earlier move was validated replaces that row, so
 * the agenda goes back to the original time: the session is re-planned at once (at the original time),
 * and again when the BDE answers. Returns the re-planned keys.
 */
export async function rearmMovedSessions(
  manager: EntityManager,
  row: SeriesRow & { id: string },
  before: readonly SeriesException[],
  after: readonly SeriesException[]
): Promise<string[]> {
  const keys = changedSessionKeys(row, before, after);
  logger.debug(`event ${row.id.slice(0, 8)}: ${keys.length} session(s) shown differently`);
  if (keys.length === 0) return keys;
  const rows: unknown[] = await manager.query(
    `WITH rearmed AS (
       UPDATE event_participants SET "reminderSentAt" = NULL, "reminderSetAt" = now()
        WHERE "eventId" = $1 AND "occurrenceKey" = ANY($2::text[]) AND "reminderMinutes" IS NOT NULL RETURNING id
     ) SELECT id FROM rearmed`,
    [row.id, keys]
  );
  logger.log(
    `event ${row.id.slice(0, 8)}: ${keys.length} session(s) moved, ${rows.length} reminder(s) re-planned`
  );
  return keys;
}

/**
 * WHAT A NEW RULE OR FIRST SESSION DOES TO THE REGISTRATIONS (the key of a session is its ORIGINAL instant,
 * so changing either re-keys every session). Called in the event's lock transaction after the row's new
 * values are known; `wasSeries` says whether the event was a series BEFORE the edit.
 *
 * - A single event that BECOMES a series in "simple" mode: its single-event rows (key '') name no session
 *   and would count against the limit forever, so they are deleted (WARN, with the count). The reminder
 *   claim also excludes a series' '' rows, so none can fire meanwhile.
 * - A series whose sessions changed: registrations keyed by a session that no longer exists stay as
 *   inert rows (nothing reminds them, no live count includes them); their number is logged at WARN so a
 *   loss is never silent. Returns what was done, for the test.
 */
export async function settleRegistrationsAfterRuleChange(
  manager: EntityManager,
  row: SeriesRow & { id: string; participationMode: ParticipationMode },
  wasSeries: boolean
): Promise<{ deleted: number; orphaned: number }> {
  const nowSeries = isSeries(row);
  logger.debug(`event ${row.id.slice(0, 8)}: rule changed, series ${wasSeries} -> ${nowSeries}`);
  let deleted = 0;
  let orphaned = 0;
  if (!wasSeries && nowSeries && row.participationMode === 'simple') {
    const gone: unknown[] = await manager.query(
      `WITH gone AS (DELETE FROM event_participants WHERE "eventId" = $1 AND "occurrenceKey" = '' RETURNING id)
       SELECT id FROM gone`,
      [row.id]
    );
    deleted = gone.length;
    if (deleted > 0) {
      logger.warn(
        `event ${row.id.slice(0, 8)} became a series: ${deleted} single-event registration(s) deleted`
      );
    }
  }
  if (wasSeries) {
    const live = nowSeries ? liveSessionsOf(row, []).map((s) => s.key) : [];
    const [r]: Array<{ n: number }> = await manager.query(
      `SELECT count(*)::int AS n FROM event_participants
        WHERE "eventId" = $1 AND "occurrenceKey" <> '' AND NOT ("occurrenceKey" = ANY($2::text[]))`,
      [row.id, live]
    );
    orphaned = r.n;
    if (orphaned > 0) {
      logger.warn(
        `event ${row.id.slice(0, 8)}: the rule or first session changed, ${orphaned} registration(s) now name no session`
      );
    }
  }
  return { deleted, orphaned };
}
