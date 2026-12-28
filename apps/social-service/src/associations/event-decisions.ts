import { Logger } from '@nestjs/common';
import { AssociationPermissionFlag } from './entities/association-member.entity';
import {
  EVENT_SLICE_GOVERNORS_SQL,
  EVENT_SPACES_BY_GOVERNOR_SQL,
  ASSOCIATION_LIVE_EVENT_IDS_SQL,
} from '../spaces/event-slices';
import type { EventReopenReason } from './event-reopen';

/**
 * THE DECISIONS OF AN EVENT, PER SPACE SLICE (WP-E, reform section 4; migration 260).
 *
 * Plain statements over anything that runs SQL (an `EntityManager`, a transaction's manager), like
 * `opening-reminders.ts`: the agenda writes call them inside their own transactions. Only the
 * DECISIONS are stored (`association_calendar_event_decisions`); the slices - the event's spaces
 * grouped by governor - are derived by {@link EVENT_SLICE_GOVERNORS_SQL} at every call, so there is no
 * copy to keep in sync. `association_calendar_events.status` stays as the SUMMARY of the decisions,
 * recomputed by {@link recomputeEventSummary} in the transaction of every write that changes one.
 */

const logger = new Logger('EventDecisions');
const short = (id: string) => id.slice(0, 8);

/** Anything that runs a statement - an `EntityManager`, a transaction's manager. */
export interface DecisionDb {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/** The governor of a slice: an association id, or `null` for the platform admin's own slice. */
export type Governor = string | null;

/** What a slice says: a decision, or `pending` when its governor has not decided. */
export type SliceVerdict = 'validated' | 'rejected' | 'pending';

/** One slice of an event, as the people it concerns read it ("Valide : X - En attente : Y - Refuse : Z"). */
export interface EventSlice {
  governorId: Governor;
  /** The governor's name, or null for the platform admin's slice. */
  governorName: string | null;
  verdict: SliceVerdict;
  reason: string | null;
  decidedAt: string | null;
}

/** The event's summary status, derived from its slices. */
export type SummaryStatus = 'pending' | 'validated' | 'rejected';

interface DecisionRow {
  governor_id: string | null;
  verdict: 'validated' | 'rejected';
  decided_by: string | null;
  decided_at: Date;
  reason: string | null;
}

/** The governors of the slices of event `eventId` (NULL = the platform admin's slice). */
export async function eventGovernors(db: DecisionDb, eventId: string): Promise<Governor[]> {
  const rows = (await db.query(EVENT_SLICE_GOVERNORS_SQL, [eventId])) as {
    governor: string | null;
  }[];
  return rows.map((r) => r.governor);
}

/**
 * The slices of event `eventId`: one per governor of its spaces, carrying that governor's decision
 * or `pending`. A decision whose governor no longer has a space in the event is INERT and is not
 * listed (it would revive if the space came back, and that is the reason a changed set deletes it).
 */
export async function eventSlices(db: DecisionDb, eventId: string): Promise<EventSlice[]> {
  const governors = await eventGovernors(db, eventId);
  const decisions = (await db.query(
    `SELECT governor_id, verdict, decided_by, decided_at, reason
       FROM association_calendar_event_decisions WHERE event_id = $1::uuid`,
    [eventId]
  )) as DecisionRow[];
  const named = governors.filter((g): g is string => g !== null);
  const names = new Map<string, string>(
    named.length === 0
      ? []
      : (
          (await db.query(`SELECT id, name FROM associations WHERE id = ANY($1::uuid[])`, [
            named,
          ])) as { id: string; name: string }[]
        ).map((r) => [r.id, r.name])
  );
  return governors.map((governorId) => {
    const d = decisions.find((x) => x.governor_id === governorId);
    return {
      governorId,
      governorName: governorId === null ? null : (names.get(governorId) ?? null),
      verdict: d?.verdict ?? 'pending',
      reason: d?.verdict === 'rejected' ? d.reason : null,
      decidedAt: d ? new Date(d.decided_at).toISOString() : null,
    };
  });
}

/**
 * The slices of event `eventId` that user `userId` may DECIDE: those whose governor they hold
 * `VALIDATE_EVENTS` in (the per-space standing, `bdeStandingInSpaceSql`). The platform admin is the
 * caller's own check - it decides every slice, the NULL one included - so this answers the
 * non-admin's set only; an empty set is "no right on this event".
 */
export async function governorsHeldBy(
  db: DecisionDb,
  eventId: string,
  userId: string
): Promise<Governor[]> {
  const rows = (await db.query(
    `SELECT DISTINCT sg.governor FROM (${EVENT_SLICE_GOVERNORS_SQL}) sg
      WHERE sg.governor IS NOT NULL AND EXISTS (SELECT 1 FROM association_members sg_m
        WHERE sg_m."associationId" = sg.governor AND sg_m."userId" = $2
          AND (sg_m.permissions & ${AssociationPermissionFlag.VALIDATE_EVENTS}) <> 0)`,
    [eventId, userId]
  )) as { governor: string }[];
  return rows.map((r) => r.governor);
}

/**
 * Records `verdict` for each of `governors` on event `eventId` (an upsert: a slice decided again is
 * REPLACED, so a rejection can be answered by a validation and the reverse). Logged per slice.
 */
export async function decideSlices(
  db: DecisionDb,
  eventId: string,
  governors: readonly Governor[],
  verdict: 'validated' | 'rejected',
  userId: string,
  reason?: string | null
): Promise<void> {
  for (const governor of governors) {
    logger.debug(
      `[EVENT_SLICE] ${short(eventId)} slice ${governor ? short(governor) : 'admin'} ${verdict} by ${short(userId)}`
    );
    const values = [eventId, verdict, userId, verdict === 'rejected' ? (reason ?? null) : null];
    if (governor === null) {
      await db.query(
        `INSERT INTO association_calendar_event_decisions (event_id, governor_id, verdict, decided_by, decided_at, reason)
         VALUES ($1::uuid, NULL, $2, $3, now(), $4)
         ON CONFLICT (event_id) WHERE governor_id IS NULL
         DO UPDATE SET verdict = EXCLUDED.verdict, decided_by = EXCLUDED.decided_by,
                       decided_at = EXCLUDED.decided_at, reason = EXCLUDED.reason`,
        values
      );
    } else {
      await db.query(
        `INSERT INTO association_calendar_event_decisions (event_id, governor_id, verdict, decided_by, decided_at, reason)
         VALUES ($1::uuid, $5::uuid, $2, $3, now(), $4)
         ON CONFLICT (event_id, governor_id) WHERE governor_id IS NOT NULL
         DO UPDATE SET verdict = EXCLUDED.verdict, decided_by = EXCLUDED.decided_by,
                       decided_at = EXCLUDED.decided_at, reason = EXCLUDED.reason`,
        [...values, governor]
      );
    }
  }
}

/**
 * Deletes the decisions of event `eventId` - of `governors` only, or of every slice when omitted -
 * and LOGS the typed `cause` (F7: a slice returning to pending always says why). Returns the
 * governors whose decision was removed, so the caller tells exactly those.
 */
export async function clearDecisions(
  db: DecisionDb,
  eventId: string,
  cause: EventReopenReason,
  governors?: readonly Governor[],
  /** Only the decisions of this verdict (a date move spends validations, never a refusal). */
  verdict?: 'validated' | 'rejected'
): Promise<Governor[]> {
  const all = governors === undefined;
  const named = (governors ?? []).filter((g): g is string => g !== null);
  const clearsAdmin = all || (governors ?? []).includes(null);
  const result = (await db.query(
    `DELETE FROM association_calendar_event_decisions
      WHERE event_id = $1::uuid
        AND ($2::boolean OR governor_id = ANY($3::uuid[]) OR ($4::boolean AND governor_id IS NULL))
        AND ($5::text IS NULL OR verdict = $5::text)
      RETURNING governor_id`,
    [eventId, all, named, clearsAdmin, verdict ?? null]
  )) as unknown;
  // TypeORM answers a DELETE ... RETURNING as `[rows, count]`.
  const rows = (
    Array.isArray(result) && result.length === 2 && Array.isArray(result[0]) ? result[0] : result
  ) as { governor_id: string | null }[];
  logger.log(
    `[EVENT_SLICE] ${short(eventId)}: ${rows.length} decision(s) deleted, cause ${cause}${all ? ' (every slice)' : ''}`
  );
  return rows.map((r) => r.governor_id);
}

/**
 * Recomputes the SUMMARY of event `eventId` from its slices and writes it, in the caller's
 * transaction: `validated` if any slice is, `rejected` if every slice is rejected, `pending`
 * otherwise (nothing auto-validates, so no slice and no decision is pending). `validatedAt/By` follow
 * the latest validation (cleared when no slice is validated), `rejectedAt/By/Reason` the latest
 * rejection when the whole event is rejected. No reader path trusts it for more than a coarse
 * pre-filter; the old image reads it as the event's whole status. Returns the new summary.
 */
export async function recomputeEventSummary(
  db: DecisionDb,
  eventId: string
): Promise<SummaryStatus> {
  const governors = await eventGovernors(db, eventId);
  const rows = (
    (await db.query(
      `SELECT governor_id, verdict, decided_by, decided_at, reason
         FROM association_calendar_event_decisions WHERE event_id = $1::uuid
        ORDER BY decided_at DESC`,
      [eventId]
    )) as DecisionRow[]
  ).filter((r) => governors.includes(r.governor_id));
  const validated = rows.filter((r) => r.verdict === 'validated');
  const rejected = rows.filter((r) => r.verdict === 'rejected');
  let status: SummaryStatus = 'pending';
  if (validated.length > 0) status = 'validated';
  else if (governors.length > 0 && rejected.length === governors.length) status = 'rejected';
  const lastValidated = validated[0];
  const lastRejected = status === 'rejected' ? rejected[0] : undefined;
  await db.query(
    `UPDATE association_calendar_events SET status = $2::varchar,
        "validatedAt" = $3::timestamptz, "validatedBy" = $4::varchar,
        "rejectedAt" = CASE WHEN $2::varchar = 'rejected' THEN $5::timestamptz ELSE "rejectedAt" END,
        "rejectedBy" = CASE WHEN $2::varchar = 'rejected' THEN $6::varchar ELSE "rejectedBy" END,
        "rejectionReason" = CASE WHEN $2::varchar = 'rejected' THEN $7::text ELSE "rejectionReason" END
      WHERE id = $1::uuid`,
    [
      eventId,
      status,
      lastValidated ? new Date(lastValidated.decided_at) : null,
      lastValidated?.decided_by ?? null,
      lastRejected ? new Date(lastRejected.decided_at) : null,
      lastRejected?.decided_by ?? null,
      lastRejected?.reason ?? null,
    ]
  );
  logger.debug(`[EVENT_SLICE] ${short(eventId)} summary ${status} (${governors.length} slice(s))`);
  return status;
}

/** The spaces of each governor of an event, as `formation/campus` lists keyed by governor (`''` = admin slice). */
export type SpaceSnapshot = Map<string, string[]>;

const keyOf = (governor: Governor): string => governor ?? '';

/** Snapshot of the spaces of event `eventId` by governor - taken BEFORE a write that may move them. */
export async function snapshotEventSpaces(db: DecisionDb, eventId: string): Promise<SpaceSnapshot> {
  const rows = (await db.query(EVENT_SPACES_BY_GOVERNOR_SQL, [eventId])) as {
    governor: string | null;
    spaces: string[];
  }[];
  return new Map(rows.map((r) => [keyOf(r.governor), r.spaces]));
}

/**
 * The governors whose set of spaces GAINED a space between `before` and `after` (a governor newly
 * reached included). A set that only SHRANK is not a change to re-ask: the governor validated a
 * superset of what it now holds - a reversible reading of reform D4's "whose set CHANGED", chosen so
 * that a partner withdrawing never makes a validated event vanish from the agenda.
 */
function changedGovernors(before: SpaceSnapshot, after: SpaceSnapshot): Governor[] {
  const changed: Governor[] = [];
  for (const [key, spaces] of after) {
    const prior = new Set(before.get(key) ?? []);
    if (spaces.some((s) => !prior.has(s))) changed.push(key === '' ? null : key);
  }
  // A governor whose set shrank to NOTHING is absent from `after`: its decision stays INERT (reform
  // 5.2) and nothing re-opens for it.
  return changed;
}

/**
 * D4, "the event's spaces change": deletes the VALIDATIONS of the governors whose set of spaces in
 * the event GAINED a space between `before` and now (a partner joined or left, an audience or an
 * institution's ticks were edited), and recomputes the summary. A governor newly reached had no
 * decision, so it is pending already; the others stand. Returns the governors whose set `changed`
 * (newly reached ones included, which are pending) and those whose decision was `removed`, so the
 * caller tells the validators concerned.
 */
export async function reopenChangedSlices(
  db: DecisionDb,
  eventId: string,
  before: SpaceSnapshot,
  cause: EventReopenReason
): Promise<{ changed: Governor[]; removed: Governor[] }> {
  const after = await snapshotEventSpaces(db, eventId);
  const changed = changedGovernors(before, after);
  // VALIDATIONS only: a governor's refusal stands through a change of the event's spaces, as it stands
  // through a date move (a refusal is never resurrected by an edit; a newly reached governor has no
  // decision and is pending anyway).
  const removed =
    changed.length > 0 ? await clearDecisions(db, eventId, cause, changed, 'validated') : [];
  await recomputeEventSummary(db, eventId);
  return { changed, removed };
}

/**
 * The snapshots of every LIVE event of association `associationId` (organiser or accepted
 * co-organiser), taken BEFORE an edit of ITS audience; {@link reopenChangedEventsOfAssociation} runs
 * AFTER it, in the same transaction.
 */
export async function snapshotAssociationEvents(
  db: DecisionDb,
  associationId: string
): Promise<Map<string, SpaceSnapshot>> {
  const rows = (await db.query(ASSOCIATION_LIVE_EVENT_IDS_SQL, [associationId])) as {
    id: string;
  }[];
  const byEvent = new Map<string, SpaceSnapshot>();
  for (const r of rows) byEvent.set(r.id, await snapshotEventSpaces(db, r.id));
  return byEvent;
}

/** Re-opens, per event of {@link snapshotAssociationEvents}, the slices an audience edit changed. */
export async function reopenChangedEventsOfAssociation(
  db: DecisionDb,
  before: Map<string, SpaceSnapshot>,
  cause: EventReopenReason
): Promise<Map<string, Governor[]>> {
  const reopened = new Map<string, Governor[]>();
  for (const [eventId, snapshot] of before) {
    const { changed } = await reopenChangedSlices(db, eventId, snapshot, cause);
    if (changed.length > 0) reopened.set(eventId, changed);
  }
  return reopened;
}
