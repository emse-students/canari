import { Logger } from '@nestjs/common';
import { AssociationPermissionFlag } from './entities/association-member.entity';
import {
  EVENT_SLICE_GOVERNORS_SQL,
  EVENT_SPACES_BY_GOVERNOR_SQL,
  ASSOCIATION_LIVE_EVENT_IDS_SQL,
  LIVE_EVENTS_OF_SPACES_SQL,
  eventLiveSql,
  eventSpaceSql,
} from '../spaces/event-slices';
import type { EventReopenReason } from './event-reopen';
import type { EntityManager } from 'typeorm';
import { readStoredRule, type SeriesException } from './calendar-recurrence';
import { rearmMovedSessions } from '../event-participation/participation-settings';

/**
 * THE DECISIONS OF AN EVENT, PER SPACE SLICE (WP-E, reform section 4; migration 261).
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
  return (await eventSlicesOf(db, [eventId])).get(eventId) ?? [];
}

/** {@link eventSlices} for many events in ONE statement (a list's `slices` column), keyed by event. */
export async function eventSlicesOf(
  db: DecisionDb,
  eventIds: readonly string[]
): Promise<Map<string, EventSlice[]>> {
  const out = new Map<string, EventSlice[]>();
  if (eventIds.length === 0) return out;
  const rows = (await db.query(
    `SELECT ev.id AS event_id, sg.governor, a.name, d.verdict, d.reason, d.decided_at
       FROM association_calendar_events ev
       CROSS JOIN LATERAL (
         SELECT DISTINCT sg_space."bdeAssociationId" AS governor FROM spaces sg_space
          WHERE ${eventSpaceSql('ev', 'sg_space')}
         UNION ALL
         SELECT NULL::uuid WHERE NOT EXISTS (SELECT 1 FROM spaces sg_space2 WHERE ${eventSpaceSql('ev', 'sg_space2')})
       ) sg
       LEFT JOIN association_calendar_event_decisions d
         ON d.event_id = ev.id AND d.governor_id IS NOT DISTINCT FROM sg.governor
       LEFT JOIN associations a ON a.id = sg.governor
      WHERE ev.id = ANY($1::uuid[])`,
    [eventIds]
  )) as {
    event_id: string;
    governor: string | null;
    name: string | null;
    verdict: 'validated' | 'rejected' | null;
    reason: string | null;
    decided_at: Date | null;
  }[];
  for (const r of rows) {
    const list = out.get(r.event_id) ?? [];
    list.push({
      governorId: r.governor,
      governorName: r.governor === null ? null : r.name,
      verdict: r.verdict ?? 'pending',
      reason: r.verdict === 'rejected' ? r.reason : null,
      decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
    });
    out.set(r.event_id, list);
  }
  return out;
}

/** Who reads the slices: the signed-in user and whether they are a platform admin. */
export interface SliceViewer {
  userId?: string;
  isGlobalAdmin?: boolean;
}

/**
 * Hides the refusal REASON of every slice from whoever the reform page (4.3) does not name: the
 * members of the organiser and of an accepted partner, the validators (VALIDATE_EVENTS) of the
 * governor that decided the slice, and the platform admin. Everyone else keeps the governor's name
 * and the verdict, with `reason: null`. No viewer = nobody is named: every reason is hidden.
 */
export async function redactSliceReasons(
  db: DecisionDb,
  slices: Map<string, EventSlice[]>,
  viewer: SliceViewer | undefined
): Promise<Map<string, EventSlice[]>> {
  const withReason = [...slices.values()].some((list) => list.some((s) => s.reason !== null));
  if (!withReason || viewer?.isGlobalAdmin === true) return slices;
  const userId = viewer?.userId?.trim();
  const parties = new Set<string>();
  const held = new Set<string>();
  if (userId) {
    const eventIds = [...slices.keys()];
    const partyRows = (await db.query(
      `SELECT ev.id FROM association_calendar_events ev
        WHERE ev.id = ANY($1::uuid[]) AND EXISTS (
          SELECT 1 FROM association_members sr_m
           WHERE sr_m."userId" = $2 AND (sr_m."associationId" = ev."associationId"
             OR sr_m."associationId" IN (SELECT sr_co.association_id
                  FROM association_calendar_event_co_owners sr_co WHERE sr_co.event_id = ev.id)))`,
      [eventIds, userId]
    )) as { id: string }[];
    for (const r of partyRows) parties.add(r.id);
    const heldRows = (await db.query(
      `SELECT "associationId" FROM association_members
        WHERE "userId" = $1 AND (permissions & ${AssociationPermissionFlag.VALIDATE_EVENTS}) <> 0`,
      [userId]
    )) as { associationId: string }[];
    for (const r of heldRows) held.add(r.associationId);
  }
  const out = new Map<string, EventSlice[]>();
  let hidden = 0;
  for (const [eventId, list] of slices) {
    const party = parties.has(eventId);
    out.set(
      eventId,
      list.map((s) => {
        if (s.reason === null || party || (s.governorId !== null && held.has(s.governorId))) {
          return s;
        }
        hidden += 1;
        return { ...s, reason: null };
      })
    );
  }
  logger.debug(
    `[EVENT_SLICE] ${hidden} reason(s) hidden from ${userId ? short(userId) : 'nobody'} over ${slices.size} event(s)`
  );
  return out;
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
  /** Only the decisions of this verdict (a gained space spends validations, never a refusal; a date move clears every decision). */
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
  eventId: string,
  /**
   * The caller expects NOTHING to change (a verdict already given, a no-op): a summary that then
   * disagrees with the decisions is an ANOMALY - typically a write by the previous image while migration 261
   * ran - and is logged at ERROR with its typed tag, corrected by this very write.
   */
  expectStable = false
): Promise<SummaryStatus> {
  const governors = await eventGovernors(db, eventId);
  const [stored] = expectStable
    ? ((await db.query(`SELECT status FROM association_calendar_events WHERE id = $1::uuid`, [
        eventId,
      ])) as { status: string }[])
    : [];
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
  if (expectStable && stored && stored.status !== status) {
    logger.error(
      `[EVENT_SLICE_SUMMARY_ANOMALY] ${short(eventId)}: stored summary '${stored.status}' disagrees with its decisions ('${status}'), corrected - a write by an older image, or a path that skipped the recompute`
    );
  }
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

/**
 * The ids of EVERY event (live or ended) that reaches one of `spaceIds` or is co-organised by
 * `coOrganiserId`, so a write that removes a space or a partner can re-derive their summaries after it
 * ({@link recomputeEventSummaries}): the summary follows the slices, and a slice that vanished must not
 * leave a stale one behind (it would be logged as an older image's anomaly).
 */
export async function eventsAffectedBy(
  db: DecisionDb,
  spaceIds: readonly string[],
  coOrganiserId: string | null = null
): Promise<string[]> {
  const rows = (await db.query(
    `SELECT ev.id FROM association_calendar_events ev
      WHERE EXISTS (SELECT 1 FROM spaces ea_space WHERE ea_space.id = ANY($1::uuid[])
          AND ${eventSpaceSql('ev', 'ea_space')})
         OR ($2::uuid IS NOT NULL AND EXISTS (SELECT 1 FROM association_calendar_event_co_owners ea_co
          WHERE ea_co.event_id = ev.id AND ea_co.association_id = $2::uuid))
      ORDER BY ev.id`,
    [spaceIds, coOrganiserId]
  )) as { id: string }[];
  return rows.map((r) => r.id);
}

/** Re-derives the summary of each event, in the caller's transaction. */
export async function recomputeEventSummaries(
  db: DecisionDb,
  eventIds: readonly string[]
): Promise<void> {
  for (const id of eventIds) {
    await recomputeEventSummary(db, id);
    await settlePendingMoves(db, id);
  }
}

/**
 * Settles every PENDING moved session of event `eventId` from the slice decisions it has now
 * ({@link settleMove}). Run whenever the SET of slices changed (a partner left, a couple was detached, a
 * governor released): a move whose remaining slices have all validated must apply, not wait for ever for a
 * slice that no longer exists. Returns how many it settled (applied or refused).
 */
export async function settlePendingMoves(db: DecisionDb, eventId: string): Promise<number> {
  const pending = (await db.query(
    `SELECT id FROM association_calendar_event_exceptions WHERE event_id = $1::uuid AND move_status = 'pending' ORDER BY id`,
    [eventId]
  )) as { id: string }[];
  let settled = 0;
  for (const m of pending) {
    if ((await settleMove(db, eventId, m.id)) !== 'pending') settled += 1;
  }
  return settled;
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
  // VALIDATIONS only: a governor's refusal stands through a change of the event's spaces (unlike a date
  // move, which clears every decision); a newly reached governor has no
  // decision and is pending anyway.
  const removed =
    changed.length > 0 ? await clearDecisions(db, eventId, cause, changed, 'validated') : [];
  await recomputeEventSummary(db, eventId);
  await settlePendingMoves(db, eventId);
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

/** `formation/campus` of the spaces named, with the governor each has NOW. */
export async function governorsOfSpaces(
  db: DecisionDb,
  spaceIds: readonly string[]
): Promise<Map<string, Governor>> {
  const rows = (await db.query(
    `SELECT id, "bdeAssociationId" AS governor FROM spaces WHERE id = ANY($1::uuid[])`,
    [spaceIds]
  )) as { id: string; governor: string | null }[];
  return new Map(rows.map((r) => [r.id, r.governor]));
}

/**
 * The snapshots of every LIVE event that reaches one of `spaceIds`, taken BEFORE a write that changes
 * which slice a space belongs to (a governor designated, replaced or released), the events locked in ONE
 * id order across every space. The caller holds the event-slices lock (`lockEventSlices`).
 *
 * KNOWN WINDOW: an event that reaches a space only through a co-organisation ACCEPTED after the
 * locking statement read its snapshot is not in the set (its lock was free then). Its new governor
 * then has no decision on it, so it is PENDING for that governor, which is the right answer: what is
 * lost is the notice to the validators, never a visibility.
 */
export async function snapshotLiveEventsOfSpaces(
  db: DecisionDb,
  spaceIds: readonly string[]
): Promise<Map<string, SpaceSnapshot>> {
  const byEvent = new Map<string, SpaceSnapshot>();
  const rows = (await db.query(LIVE_EVENTS_OF_SPACES_SQL, [spaceIds])) as { id: string }[];
  for (const r of rows) byEvent.set(r.id, await snapshotEventSpaces(db, r.id));
  return byEvent;
}

/**
 * ENDED events keep their visibility when a space changes governor (reform 4.2, owner's rule: history
 * is never hidden, and nothing newly shown undecided): the NEW governor of each space inherits the
 * decision the PREVIOUS one held on every ended event of that space, unless it already holds one.
 * Run AFTER the write, with the governors read BEFORE it. Returns the rows written.
 */
export async function carryPastDecisions(
  db: DecisionDb,
  previous: ReadonlyMap<string, Governor>
): Promise<number> {
  let written = 0;
  const now = await governorsOfSpaces(db, [...previous.keys()]);
  for (const [spaceId, prior] of previous) {
    const next = now.get(spaceId) ?? null;
    if (next === prior) continue;
    const result = (await db.query(
      `INSERT INTO association_calendar_event_decisions (event_id, governor_id, verdict, decided_by, decided_at, reason)
       SELECT DISTINCT ON (cp_ev.id) cp_ev.id, cp_space."bdeAssociationId", cp_d.verdict, cp_d.decided_by, cp_d.decided_at, cp_d.reason
         FROM spaces cp_space
         JOIN association_calendar_events cp_ev ON ${eventSpaceSql('cp_ev', 'cp_space')}
         JOIN association_calendar_event_decisions cp_d
           ON cp_d.event_id = cp_ev.id AND cp_d.governor_id IS NOT DISTINCT FROM $2::uuid
        WHERE cp_space.id = $1::uuid AND NOT ${eventLiveSql('cp_ev')}
          AND NOT EXISTS (SELECT 1 FROM association_calendar_event_decisions cp_n
            WHERE cp_n.event_id = cp_ev.id AND cp_n.governor_id IS NOT DISTINCT FROM cp_space."bdeAssociationId")
        RETURNING event_id`,
      [spaceId, prior]
    )) as unknown;
    const rows = (
      Array.isArray(result) && result.length === 2 && Array.isArray(result[0]) ? result[0] : result
    ) as unknown[];
    written += rows.length;
    logger.log(
      `[EVENT_SLICE] space ${short(spaceId)} governor ${prior ? short(prior) : 'admin'} -> ${next ? short(next) : 'admin'}: ${rows.length} ended event(s) keep their visibility`
    );
  }
  return written;
}

/**
 * A NEW space (a couple attached) joins the platform admin's slice of every LIVE event whose ceiling
 * reaches it: that slice GAINED a space, so its validation is spent (D4). The before-image is the
 * after-image minus the space, since the space did not exist. Run right after the insert, in its
 * transaction. Ended events keep what they had: the admin slice's own decision already covers them.
 */
export async function reopenAfterSpaceAdded(
  db: DecisionDb,
  spaceId: string,
  formation: string,
  campus: string,
  cause: EventReopenReason
): Promise<Map<string, Governor[]>> {
  const key = `${formation}/${campus}`;
  const events = (await db.query(LIVE_EVENTS_OF_SPACES_SQL, [[spaceId]])) as { id: string }[];
  const reopened = new Map<string, Governor[]>();
  for (const { id } of events) {
    const after = await snapshotEventSpaces(db, id);
    const before: SpaceSnapshot = new Map();
    for (const [gov, spaces] of after) {
      const kept = spaces.filter((sp) => sp !== key);
      if (kept.length > 0) before.set(gov, kept);
    }
    const { changed } = await reopenChangedSlices(db, id, before, cause);
    if (changed.length > 0) reopened.set(id, changed);
  }
  return reopened;
}

/**
 * Records `verdict` for each of `governors` on the moved sessions (exception rows) `exceptionIds` of an
 * event: a MOVED SESSION is decided per slice like the event (owner, 2026-12-28). An upsert, logged.
 */
export async function decideMoves(
  db: DecisionDb,
  exceptionIds: readonly string[],
  governors: readonly Governor[],
  verdict: 'validated' | 'rejected',
  userId: string,
  reason?: string | null
): Promise<void> {
  for (const exceptionId of exceptionIds) {
    for (const governor of governors) {
      logger.debug(
        `[EVENT_SLICE] move ${short(exceptionId)} slice ${governor ? short(governor) : 'admin'} ${verdict} by ${short(userId)}`
      );
      const values = [
        exceptionId,
        verdict,
        userId,
        verdict === 'rejected' ? (reason ?? null) : null,
      ];
      if (governor === null) {
        await db.query(
          `INSERT INTO association_calendar_exception_decisions (exception_id, governor_id, verdict, decided_by, decided_at, reason)
           VALUES ($1::uuid, NULL, $2, $3, now(), $4)
           ON CONFLICT (exception_id) WHERE governor_id IS NULL
           DO UPDATE SET verdict = EXCLUDED.verdict, decided_by = EXCLUDED.decided_by,
                         decided_at = EXCLUDED.decided_at, reason = EXCLUDED.reason`,
          values
        );
      } else {
        await db.query(
          `INSERT INTO association_calendar_exception_decisions (exception_id, governor_id, verdict, decided_by, decided_at, reason)
           VALUES ($1::uuid, $5::uuid, $2, $3, now(), $4)
           ON CONFLICT (exception_id, governor_id) WHERE governor_id IS NOT NULL
           DO UPDATE SET verdict = EXCLUDED.verdict, decided_by = EXCLUDED.decided_by,
                         decided_at = EXCLUDED.decided_at, reason = EXCLUDED.reason`,
          [...values, governor]
        );
      }
    }
  }
}

/** The status a moved session's slice decisions imply (a pure rule, exported for its test). */
export function moveStatusOf(
  governors: readonly Governor[],
  rows: readonly {
    governor_id: Governor;
    verdict: 'validated' | 'rejected';
    reason: string | null;
  }[]
): { status: SummaryStatus; reason: string | null } {
  const mine = rows.filter((r) => governors.includes(r.governor_id));
  const refused = mine.find((r) => r.verdict === 'rejected');
  // ONE refusal keeps the session at its original time for everyone: a move is never shown to a slice
  // that refused it.
  if (refused) return { status: 'rejected', reason: refused.reason };
  // It is applied once EVERY slice validated it: never shown, at its new time, to a slice that has not.
  const everyone =
    governors.length > 0 &&
    governors.every((g) => mine.some((r) => r.governor_id === g && r.verdict === 'validated'));
  return { status: everyone ? 'validated' : 'pending', reason: null };
}

/** The stored exceptions of an event, as the series reading and the reminders' re-planning take them. */
async function loadExceptions(db: DecisionDb, eventId: string): Promise<SeriesException[]> {
  const rows = (await db.query(
    `SELECT original_start, scope, cancelled, title, description, shift_minutes, duration_minutes,
            move_status, move_rejection_reason
       FROM association_calendar_event_exceptions WHERE event_id = $1::uuid`,
    [eventId]
  )) as {
    original_start: Date;
    scope: 'one' | 'following';
    cancelled: boolean;
    title: string | null;
    description: string | null;
    shift_minutes: number | null;
    duration_minutes: number | null;
    move_status: SeriesException['moveStatus'];
    move_rejection_reason: string | null;
  }[];
  return rows.map((r) => ({
    originalStart: new Date(r.original_start),
    scope: r.scope,
    cancelled: r.cancelled,
    title: r.title,
    description: r.description,
    shiftMinutes: r.shift_minutes,
    durationMinutes: r.duration_minutes,
    moveStatus: r.move_status,
    moveRejectionReason: r.move_rejection_reason,
  }));
}

/**
 * RUNS A WRITE THAT CHANGES A MOVED SESSION'S STATUS AND RE-PLANS THE REMINDERS OF THE SESSIONS IT SHOWS
 * DIFFERENTLY (`rearmMovedSessions`), in the same transaction. EVERY status change of a move goes through here
 * ({@link settleMove}, {@link reopenMovesForReturningSlices}), so no caller - the slice verdict, a partner leaving,
 * a governor released - can apply a move and forget its reminder. A single event (no rule) has no session.
 */
async function withSessionsRearmed(
  db: DecisionDb,
  eventId: string,
  write: () => Promise<unknown>
): Promise<void> {
  const [ev] = (await db.query(
    `SELECT id, "startsAt", "endsAt", recurrence FROM association_calendar_events WHERE id = $1::uuid`,
    [eventId]
  )) as { id: string; startsAt: Date; endsAt: Date | null; recurrence: unknown }[];
  if (!ev || !readStoredRule(ev.recurrence)) {
    await write();
    return;
  }
  const before = await loadExceptions(db, eventId);
  await write();
  const after = await loadExceptions(db, eventId);
  await rearmMovedSessions(
    db as EntityManager,
    {
      id: ev.id,
      startsAt: new Date(ev.startsAt),
      endsAt: ev.endsAt ? new Date(ev.endsAt) : null,
      recurrence: ev.recurrence,
    },
    before,
    after
  );
}

/**
 * A slice that REJECTED the event and now VALIDATES it comes back into the moves' governors. A move applied while it
 * was out (every other slice had validated it) was never decided by it, and must not be shown to it at its new time
 * (reform 4.2: a move is applied once EVERY slice validated it): it goes back to PENDING, the session to its original
 * time, until the returning slice decides it. Only a move decided under the per-slice rule is touched (it has decision
 * rows; a move validated before migration 261 has none and keeps its answer). Returns the ids put back.
 */
export async function reopenMovesForReturningSlices(
  db: DecisionDb,
  eventId: string,
  governors: readonly Governor[]
): Promise<string[]> {
  const reopened: string[] = [];
  for (const governor of governors) {
    await withSessionsRearmed(db, eventId, async () => {
      const rows = (await db.query(
        `UPDATE association_calendar_event_exceptions x SET move_status = 'pending', move_rejection_reason = NULL
          WHERE x.event_id = $1::uuid AND x.move_status = 'validated'
            AND EXISTS (SELECT 1 FROM association_calendar_exception_decisions any_d WHERE any_d.exception_id = x.id)
            AND NOT EXISTS (SELECT 1 FROM association_calendar_exception_decisions d
                             WHERE d.exception_id = x.id AND d.governor_id IS NOT DISTINCT FROM $2::uuid
                               AND d.verdict = 'validated')
        RETURNING x.id`,
        [eventId, governor]
      )) as { id: string }[];
      reopened.push(...rows.map((r) => r.id));
    });
  }
  if (reopened.length > 0) {
    logger.log(
      `[EVENT_SLICE] ${short(eventId)}: ${reopened.length} applied move(s) back to pending for a slice that validates the event again`
    );
  }
  return reopened;
}

/**
 * Settles the PENDING moved session `exceptionId` of event `eventId` from its slice decisions
 * ({@link moveStatusOf}), writing \`move_status\` and the refusal's reason. Returns the new status.
 */
export async function settleMove(
  db: DecisionDb,
  eventId: string,
  exceptionId: string
): Promise<SummaryStatus> {
  // A slice that REJECTED THE EVENT shows it to nobody, so it is left out of the move's governors (it
  // could otherwise leave the move waiting for ever). When none is left the event shows nowhere and
  // the move is moot: refused, the session keeps its original time.
  const rejectedEvent = new Set(
    (await eventSlices(db, eventId))
      .filter((sl) => sl.verdict === 'rejected')
      .map((sl) => sl.governorId)
  );
  const governors = (await eventGovernors(db, eventId)).filter((g) => !rejectedEvent.has(g));
  if (governors.length === 0) {
    await withSessionsRearmed(db, eventId, () =>
      db.query(
        `UPDATE association_calendar_event_exceptions SET move_status = 'rejected'
          WHERE id = $1::uuid AND move_status = 'pending'`,
        [exceptionId]
      )
    );
    logger.debug(
      `[EVENT_SLICE] move ${short(exceptionId)} of ${short(eventId)} settled rejected (no slice shows the event)`
    );
    return 'rejected';
  }
  const rows = (await db.query(
    `SELECT governor_id, verdict, reason FROM association_calendar_exception_decisions
      WHERE exception_id = $1::uuid ORDER BY decided_at`,
    [exceptionId]
  )) as { governor_id: Governor; verdict: 'validated' | 'rejected'; reason: string | null }[];
  const { status, reason } = moveStatusOf(governors, rows);
  if (status !== 'pending') {
    await withSessionsRearmed(db, eventId, () =>
      db.query(
        `UPDATE association_calendar_event_exceptions SET move_status = $2, move_rejection_reason = $3
          WHERE id = $1::uuid AND move_status = 'pending'`,
        [exceptionId, status, reason]
      )
    );
  }
  logger.debug(`[EVENT_SLICE] move ${short(exceptionId)} of ${short(eventId)} settled ${status}`);
  return status;
}
