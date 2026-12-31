import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { bdeStandingInSpaceSql } from './bde';
import { institutionReachHoldsSpaceSql, ruleReachesSpaceSql } from './rule-sql';

/**
 * EVENTS ARE VALIDATED PER SPACE SLICE (WP-E, docs/wiki/spaces-and-audiences-reform.md section 4;
 * migration 261). One statement of each question, spliced by every reader and every writer.
 *
 * - An event's SPACES are its ceiling: the spaces its ORGANISER's audience rules reach, narrowed to
 *   the ticked pairs when an institution gave it a reach, UNION the spaces each ACCEPTED
 *   co-organiser's rules reach ({@link eventSpaceSql}).
 * - A SLICE is the set of those spaces under one governor (`spaces."bdeAssociationId"`, NULL = the
 *   platform admin's slice). Slices are DERIVED at read time and never stored; only the DECISIONS are
 *   (`association_calendar_event_decisions`). A governor with no decision row is PENDING, so a
 *   partner accepting, an audience edit or a space changing governor yields a pending slice by
 *   construction, with no copy to keep in sync.
 * - A reader reaches the event through a space of it only once THAT space's governor validated
 *   ({@link eventSliceValidatedSql}); a member of the organiser or of an accepted co-organiser reads
 *   it through D21 whatever the slices say (that door is the membership, not a space).
 *
 * Every argument is a SQL expression (an alias, a placeholder or a column), and every fragment uses
 * its own distinct inner aliases, so nesting never shadows a name. Imports only `bde.ts` and
 * `rule-sql.ts`, neither of which reaches back here.
 */

/**
 * Space row `space` is one of the spaces of event row `event`: reached by its organiser's rules (and,
 * for an institution's event, ticked) or by an ACCEPTED co-organiser's rules. No public and no
 * staff-only gate: those decide WHO reads, never WHICH spaces the event is in.
 */
export function eventSpaceSql(event: string, space: string): string {
  return `(EXISTS (SELECT 1 FROM association_audiences es_rule
      WHERE es_rule."associationId" = ${event}."associationId"
        AND ${ruleReachesSpaceSql('es_rule', space)}
        AND ${institutionReachHoldsSpaceSql(event, space)})
    OR EXISTS (SELECT 1 FROM association_calendar_event_co_owners es_co
      JOIN association_audiences es_crule ON es_crule."associationId" = es_co.association_id
      WHERE es_co.event_id = ${event}.id AND ${ruleReachesSpaceSql('es_crule', space)}))`;
}

/**
 * The governor of space row `space` has a decision on event row `event` - `verdict` when given, any
 * verdict otherwise. A NULL governor (an ungoverned space) is the platform admin's slice and matches
 * the NULL decision row.
 */
export function eventSliceDecidedSql(
  event: string,
  space: string,
  verdict?: 'validated' | 'rejected'
): string {
  const only = verdict ? ` AND sl_d.verdict = '${verdict}'` : '';
  return `EXISTS (SELECT 1 FROM association_calendar_event_decisions sl_d
      WHERE sl_d.event_id = ${event}.id${only}
        AND (sl_d.governor_id = ${space}."bdeAssociationId"
          OR (sl_d.governor_id IS NULL AND ${space}."bdeAssociationId" IS NULL)))`;
}

/** The slice of event row `event` that space row `space` falls in has been VALIDATED by its governor. */
export function eventSliceValidatedSql(event: string, space: string): string {
  return eventSliceDecidedSql(event, space, 'validated');
}

/**
 * A reader's door to an event THROUGH a space: the slice of that space is validated - or, for a
 * viewer allowed to see pending proposals (`pending`: the agenda's `includePending`), still pending
 * (no decision at all, never a rejected one). Used as the `SpaceFilter` of the rules door, the
 * co-organiser's door, the read grant's and the staff campus door.
 */
export function eventSliceDoorSql(event: string, space: string, pending: boolean): string {
  const validated = eventSliceValidatedSql(event, space);
  return pending ? `(${validated} OR NOT ${eventSliceDecidedSql(event, space)})` : validated;
}

/**
 * User row `user` holds `VALIDATE_EVENTS` in the governor of at least one space of event row `event`
 * (`bdeStandingInSpaceSql`, the per-space standing every BDE power reads) - and, with
 * `pendingOnly`, only of a slice that has NO decision yet. The event-level agenda right: who may
 * decide a slice of this event, and who is told of one waiting. A platform admin is the caller's
 * own check (it decides every slice).
 */
export function holdsAgendaRightOverEventSql(
  user: string,
  event: string,
  pendingOnly = false
): string {
  const flag = String(AssociationPermissionFlag.VALIDATE_EVENTS);
  const pending = pendingOnly ? ` AND NOT ${eventSliceDecidedSql(event, 'ev_space')}` : '';
  return `EXISTS (SELECT 1 FROM association_members ev_member
    JOIN spaces ev_space ON ${bdeStandingInSpaceSql('ev_member', 'ev_space', user, flag)}
    WHERE ${eventSpaceSql(event, 'ev_space')}${pending})`;
}

/**
 * Event row `event` has at least one slice that no governor has decided: a space of it whose
 * governor has no decision row. What puts a PARTLY validated event in the other governors' queue.
 * (An event whose ceiling reaches no space has no governor to ask: its one slice is the platform
 * admin's, and it is pending while its summary status is.)
 */
export function eventHasPendingSliceSql(event: string): string {
  return `EXISTS (SELECT 1 FROM spaces ps_space
    WHERE ${eventSpaceSql(event, 'ps_space')} AND NOT ${eventSliceDecidedSql(event, 'ps_space')})`;
}

/**
 * The governors of the slices of event `$1`, one row each (`governor`, NULL for the platform admin's
 * slice): the distinct governors of its spaces, or the single NULL slice when its ceiling reaches no
 * space at all. The SAME statement the migration's backfill spells.
 */
export const EVENT_SLICE_GOVERNORS_SQL = `SELECT DISTINCT sg_space."bdeAssociationId" AS governor
  FROM spaces sg_space JOIN association_calendar_events sg_ev ON sg_ev.id = $1::uuid
  WHERE ${eventSpaceSql('sg_ev', 'sg_space')}
  UNION ALL
  SELECT NULL::uuid AS governor FROM association_calendar_events sg_ev2
  WHERE sg_ev2.id = $1::uuid AND NOT EXISTS (SELECT 1 FROM spaces sg_space2
    WHERE ${eventSpaceSql('sg_ev2', 'sg_space2')})`;

/**
 * The spaces of event `$1` grouped by governor (`governor`, `spaces` as `formation/campus` strings,
 * sorted): the snapshot D4 compares before and after a write that may change the event's spaces, to
 * re-ask only the governors whose set CHANGED.
 */
export const EVENT_SPACES_BY_GOVERNOR_SQL = `SELECT sg_space."bdeAssociationId" AS governor,
    array_agg(sg_space.formation || '/' || sg_space.campus ORDER BY sg_space.formation, sg_space.campus) AS spaces
  FROM spaces sg_space JOIN association_calendar_events sg_ev ON sg_ev.id = $1::uuid
  WHERE ${eventSpaceSql('sg_ev', 'sg_space')}
  GROUP BY sg_space."bdeAssociationId"`;

/** Event row `event` is LIVE: not ended yet, or a series that still has sessions to come. */
export function eventLiveSql(event: string): string {
  return `(COALESCE(${event}."endsAt", ${event}."startsAt") >= now() OR COALESCE(${event}."recurrenceUntil" >= (now() AT TIME ZONE 'Europe/Paris')::date, false))`;
}

/**
 * The LIVE events of association `$1` - as organiser or accepted co-organiser - that have not ended
 * yet: the events a change of that association's AUDIENCE can move between slices. Ended events are
 * left alone: nobody is asked to validate the past. LOCKED `FOR NO KEY UPDATE` in id order (the lock a
 * validation or an edit takes, `withEventLock`), so the comparison before and after the edit sees no
 * decision slip in between. Answers `id`.
 */
export const ASSOCIATION_LIVE_EVENT_IDS_SQL = `SELECT sg_ev.id FROM association_calendar_events sg_ev
  WHERE (sg_ev."associationId" = $1::uuid OR EXISTS (SELECT 1 FROM association_calendar_event_co_owners sg_co
      WHERE sg_co.event_id = sg_ev.id AND sg_co.association_id = $1::uuid))
    AND ${eventLiveSql('sg_ev')}
  ORDER BY sg_ev.id FOR NO KEY UPDATE`;

/**
 * Event row `event` has a slice that NO active event manager holds - restricted to the PENDING
 * slices (the default) or over every slice (`pendingOnly = false`, a moved session of a validated
 * series, which every governor may answer): a space of it whose governor is nobody's (the platform
 * admin's slice) or has no active holder of `VALIDATE_EVENTS` (the account still exists and still holds
 * its membership), or - for an event whose ceiling reaches no space - the platform admin's own slice.
 *
 * What lets a PLATFORM ADMIN be counted and told (owner, 2026-12-16: "where a manager exists the event
 * is theirs"), now asked per slice instead of per association. The queue's scope, its badge, the
 * proposal's notice and the bell's gate all read this ONE statement.
 */
export function eventHasUnmanagedPendingSliceSql(event: string, pendingOnly = true): string {
  const flag = String(AssociationPermissionFlag.VALIDATE_EVENTS);
  const undecided = pendingOnly ? ` AND NOT ${eventSliceDecidedSql(event, 'um_space')}` : '';
  const adminUndecided = pendingOnly
    ? `
      AND NOT EXISTS (SELECT 1 FROM association_calendar_event_decisions um_d
        WHERE um_d.event_id = ${event}.id AND um_d.governor_id IS NULL)`
    : '';
  return `(EXISTS (SELECT 1 FROM spaces um_space
      WHERE ${eventSpaceSql(event, 'um_space')}${undecided}
        AND (um_space."bdeAssociationId" IS NULL OR NOT EXISTS (SELECT 1 FROM association_members um_m
          JOIN users um_u ON um_u.id = um_m."userId"
          WHERE um_m."associationId" = um_space."bdeAssociationId" AND (um_m.permissions & ${flag}) <> 0)))
    OR (NOT EXISTS (SELECT 1 FROM spaces um_any WHERE ${eventSpaceSql(event, 'um_any')})${adminUndecided}))`;
}

/**
 * Every ACTIVE holder of `VALIDATE_EVENTS` in the governor of a slice of event `$1` - the PENDING
 * slices only (who is told an event waits for them; the governors that already decided are not asked
 * again) or, with `pendingOnly = false`, every slice. Answers `userId`.
 */
export function eventSliceHoldersSql(pendingOnly: boolean): string {
  const undecided = pendingOnly ? ` AND NOT ${eventSliceDecidedSql('ph_ev', 'ph_space')}` : '';
  return `SELECT DISTINCT ph_m."userId"
  FROM association_calendar_events ph_ev
  JOIN spaces ph_space ON ph_space."bdeAssociationId" IS NOT NULL
  JOIN association_members ph_m ON ph_m."associationId" = ph_space."bdeAssociationId"
  JOIN users ph_u ON ph_u.id = ph_m."userId"
  WHERE ph_ev.id = $1::uuid AND (ph_m.permissions & ${AssociationPermissionFlag.VALIDATE_EVENTS}) <> 0
    AND ${eventSpaceSql('ph_ev', 'ph_space')}${undecided}
  ORDER BY ph_m."userId"`;
}

/** Does event `$1` have a slice no active manager holds ({@link eventHasUnmanagedPendingSliceSql})? Answers `unmanaged`. */
export function eventHasUnmanagedSliceQuery(pendingOnly: boolean): string {
  return `SELECT ${eventHasUnmanagedPendingSliceSql('ph_u_ev', pendingOnly)} AS "unmanaged"
  FROM association_calendar_events ph_u_ev WHERE ph_u_ev.id = $1::uuid`;
}

/**
 * The LIVE events (not ended) that have one of the spaces `$1` (a `spaces.id` array) among their
 * spaces, locked `FOR NO KEY UPDATE` in ONE global id order across all the spaces (two writers over
 * overlapping spaces then never take two events in opposite orders): the events a change of those
 * spaces' GOVERNOR moves between slices. Answers `id`.
 */
export const LIVE_EVENTS_OF_SPACES_SQL = `SELECT sg_ev.id FROM association_calendar_events sg_ev
  WHERE ${eventLiveSql('sg_ev')}
    AND EXISTS (SELECT 1 FROM spaces sg_space WHERE sg_space.id = ANY($1::uuid[])
      AND ${eventSpaceSql('sg_ev', 'sg_space')})
  ORDER BY sg_ev.id FOR NO KEY UPDATE OF sg_ev`;
