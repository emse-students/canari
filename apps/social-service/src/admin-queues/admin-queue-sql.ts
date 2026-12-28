import { eventHasPendingSliceSql, eventLiveSql } from '../spaces/event-slices';

/**
 * WHAT "PENDING" MEANS FOR EACH ADMIN QUEUE, AND WHO IS A GLOBAL ADMIN - one SQL fragment each.
 *
 * Three readers share them, so the badge, the bell and the queue page cannot disagree about whether
 * an item still waits: the counts (`AdminQueuesService.pendingCounts`), the bell gates of the two
 * admin notices (`BELL_ROW_GATE` in `posts/bell-row-gates.ts`) and the announcement that writes those
 * notices (`AdminQueuesService.announce`). Each queue page lists exactly what its predicate admits
 * (`ProfileCorrectionService.listPending`, `ModerationService.listAllReports`,
 * `AssociationsService.listPendingCalendarEvents`). docs/wiki/frontend/modules/admin.md, "Pending
 * counts".
 *
 * The tables are read straight out of the shared database, as this service already reads `users`:
 * `profile_correction_requests` (core migration 010) and `alumni_duplicate_flags` (core migration
 * 031, with `alumni_merges`, 028-029) are core-service's, the two others are this service's.
 */

/**
 * Account `user` (a SQL expression) is a platform administrator NOW - `users.admin`, the column the
 * access token's `admin` claim is read from. A scalar on the primary key, never an `EXISTS` (the
 * reason `holdsFlagSql` in `bell-row-gates.ts` gives).
 */
export function isGlobalAdminSql(user: string): string {
  return `COALESCE((SELECT bool_or(aq_admin.admin) FROM users aq_admin WHERE aq_admin.id = ${user}), false)`;
}

/** Profile correction request row `r` still waits for an admin: `pending` (an `applying` claim is in hand). */
export function profileCorrectionPendingSql(r: string): string {
  return `${r}.status = 'pending'`;
}

/**
 * Alumni duplicate flag `f` (core's `alumni_duplicate_flags`) still waits for an admin: no later
 * reading found it gone or no longer matching (`resolvedAt`), and no merge of it stands - one MARKED
 * (the admin has answered, MiConnect carries it out at the next sign-in) or COMPLETED. A merely
 * REQUESTED row (a "Rattacher" interrupted before its mark was written) answers nothing yet, so the
 * item stays; a CANCELLED merge does not count either, so a duplicate whose mark was withdrawn waits
 * again, exactly as the page lists it again. ONE definition: the count, the bell gate and the
 * announcement read it, and `AlumniDuplicateQueue.reconcile` converges the table on what the page
 * lists, so the two cannot disagree for longer than one reading.
 */
export function alumniDuplicatePendingSql(f: string): string {
  return `(${f}."resolvedAt" IS NULL AND NOT EXISTS (SELECT 1 FROM alumni_merges aq_m
      WHERE aq_m."duplicateUuid" = ${f}."duplicateUuid"::text AND aq_m."cancelledAt" IS NULL
        AND (aq_m."markedAt" IS NOT NULL OR aq_m."completedAt" IS NOT NULL)))`;
}

/**
 * WHAT THE ALUMNI DUPLICATES BADGE COUNTS (owner, 2026-12-09): every item an admin still owns, as ONE
 * scalar - the flags that wait ({@link alumniDuplicatePendingSql}) with NO open merge of their
 * duplicate, plus EVERY open merge (`alumni_merges` with no `completedAt`: a cancel and a completion
 * both set it), requested or marked. A marked merge used to leave the count and wait, unseen, for the
 * duplicate's next Alumni sign-in (two sat 1-2 weeks); it now counts until it closes, and is listed on
 * the page under "Rattachements en cours". NO clock: an old row counts like a new one. A flag and its
 * open merge are ONE item (the flag is excluded while the merge is open), so nothing counts twice; a
 * manual merge of an account that was never flagged counts too.
 */
export function alumniQueueCountSql(): string {
  return `((SELECT count(*) FROM alumni_duplicate_flags aq_f
      WHERE ${alumniDuplicatePendingSql('aq_f')}
        AND NOT EXISTS (SELECT 1 FROM alumni_merges aq_o
          WHERE aq_o."duplicateUuid" = aq_f."duplicateUuid"::text AND aq_o."completedAt" IS NULL))
    + (SELECT count(*) FROM alumni_merges aq_om WHERE aq_om."completedAt" IS NULL))::int`;
}

/** Report row `r` still waits for a moderator: neither reviewed nor dismissed. */
export function reportPendingSql(r: string): string {
  return `${r}.status = 'pending'`;
}

/**
 * Calendar event row `e` still waits for a validator: it is pending itself (no slice validated), it
 * has a PENDING SLICE - a space of it whose governor has not decided, which is how a PARTLY validated
 * event stays in the other governors' queue (WP-E) -, or it is a validated series with a MOVED session
 * waiting (owner, 2026-12-24: only that session asks again). Whose queue is the caller's scope.
 */
export function calendarEventPendingSql(e: string): string {
  // A slice or a moved session waits only on a LIVE event (nobody is asked to validate the past: ended events
  // keep their visibility when a space changes governor, `carryPastDecisions`), which also bounds the scan.
  return `(${e}.status = 'pending' OR (${eventLiveSql(e)} AND (${eventHasPendingSliceSql(e)}
    OR EXISTS (SELECT 1 FROM association_calendar_event_exceptions aq_x
      WHERE aq_x.event_id = ${e}.id AND aq_x.move_status = 'pending'
        AND ${e}.status = 'validated'))))`;
}

/** Report row `r` names the same SUBJECT as report row `s`: one content type, one content id. */
function sameSubjectSql(r: string, s: string): string {
  return `${r}."contentType" = ${s}."contentType" AND ${r}."contentId" = ${s}."contentId"`;
}

/**
 * The two notices a report is announced by (owner, 2026-12-01): `admin_report` to the admins and the
 * moderators of its scope, `community_nickname_report` to the moderators of a reported nickname's
 * community. Each is owed, and covers, for ITS OWN readers only: a notice one kind of regulator holds
 * never stands for the other's.
 */
export type ReportNoticeType = 'admin_report' | 'community_nickname_report';

/** Report row `r` was ANNOUNCED by a `type` notice: a bell row of that type names it (`AdminQueuesService`). */
function reportAnnouncedSql(r: string, type: ReportNoticeType): string {
  return `EXISTS (SELECT 1 FROM post_notifications aq_n
      WHERE aq_n.type = '${type}' AND aq_n."postId" = ${r}.id::text)`;
}

/**
 * The `type` notice that announced report `report` (a SQL expression naming a report id, a uuid) is
 * still owed: a report about the same subject waits - the announced one itself, an older one nothing
 * had announced, or a newer one filed before the subject's NEXT `type` announcement. A report filed
 * after a later announcement belongs to that one, so an old notice whose own reports were all handled
 * never comes back when its subject is reported again: each notice answers for its own stretch of
 * reports, read from the reports and the notices themselves. `except` (a uuid expression) is left out
 * of the waiting reports - the report being filed, asking whether a notice already covers it.
 */
export function reportNoticeOwedSql(
  report: string,
  type: ReportNoticeType,
  except = 'NULL::uuid'
): string {
  return `EXISTS (SELECT 1 FROM content_reports aq_rep
      JOIN content_reports aq_open ON ${sameSubjectSql('aq_open', 'aq_rep')}
      WHERE aq_rep.id = ${report} AND ${reportPendingSql('aq_open')}
        AND aq_open.id IS DISTINCT FROM ${except}
        AND NOT EXISTS (SELECT 1 FROM content_reports aq_next
          WHERE ${sameSubjectSql('aq_next', 'aq_rep')}
            AND (aq_next."createdAt", aq_next.id) > (aq_rep."createdAt", aq_rep.id)
            AND (aq_next."createdAt", aq_next.id) <= (aq_open."createdAt", aq_open.id)
            AND ${reportAnnouncedSql('aq_next', type)}))`;
}

/**
 * Which of the candidates `$2` (varchar[]) ALREADY HOLD a `type` notice about report `$1`'s (uuid)
 * subject that is still owed for a report other than `$1` ({@link reportNoticeOwedSql}) - so five
 * reports on one post are one notice on each regulator's bell, while a regulator who holds none (one
 * named since, one whose notice failed, the admins once a community has nobody left to judge) is told.
 * Asked per reader and per type, from what was written, never from the age of other reports: a notice
 * only stands for the readers whose bells hold it. Run under the subject's advisory lock
 * (`AdminQueuesService.announceReport`), so two reports filed at once write one notice. Answers
 * `uid`.
 */
export function reportAlreadyToldSql(type: ReportNoticeType): string {
  return `SELECT DISTINCT n."recipientId" AS uid FROM content_reports me
    JOIN content_reports ann ON ${sameSubjectSql('ann', 'me')} AND ann.id <> me.id
    JOIN post_notifications n ON n.type = '${type}' AND n."postId" = ann.id::text
    WHERE me.id = $1::uuid AND n."recipientId" = ANY($2::varchar[])
      AND ${reportNoticeOwedSql('ann.id', type, '$1::uuid')}`;
}

/**
 * The transaction-scoped advisory lock of report `$1`'s subject: announcing a report reads whether
 * its subject is covered and then writes the notice, and two reports on one subject filed at once
 * take this lock in turn, so the second reads the first one's notice. A no-op for an unknown id.
 */
export const LOCK_REPORT_SUBJECT_SQL = `SELECT pg_advisory_xact_lock(
    hashtext('admin_report:' || "contentType" || ':' || "contentId"))
  FROM content_reports WHERE id = $1::uuid`;
