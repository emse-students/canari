import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DELETED_ACCOUNT } from '../internal/account-erasure';
import { seatHoldingSql } from '../forms/seat-hold';
import { eventLostToSlicesSql } from '../spaces/reader-spaces';
import { PostNotificationsService } from '../posts/post-notifications.service';
import { SYSTEM_ACTOR_ID, SYSTEM_ACTOR_NAME } from '../posts/system-actor';
import type { SeriesException } from '../associations/calendar-recurrence';
import { EVENT_ZONE, eventReminderLine } from './event-participation';
import { liveSessionsOf } from './event-sessions';

const TAG = '[EVENT_REMINDER]';

/** How many reminders one claim takes; a run loops until nothing is due. */
const BATCH = 200;

/** One claimed reminder: who, which event and session, and what the line says. */
interface ClaimedEventReminder {
  recipientId: string;
  eventId: string;
  occurrenceKey: string;
  title: string;
  startsAt: Date | string;
  reminderMinutes: number;
  /** The owning association, null when the event is presented as the campus' (neutral). */
  associationId: string | null;
  associationName: string | null;
  associationLogoUrl: string | null;
}

/** What one run did, for the test and the log line. */
export interface EventReminderReport {
  claimed: number;
  sent: number;
  failed: number;
}

/**
 * THE COLUMNS EVERY BRANCH OF THE DUE SCAN RETURNS, and the one predicate they share: a delay
 * chosen, a validated event that has NOT started, its instant (start minus the delay) reached and
 * still ahead when the delay was chosen ("reminderSetAt" before it - joined inside the delay means
 * none, as for a booking, Q-R6), and a person who is not the erased tombstone.
 */
const DUE_WHERE = (delay: string, setAt: string) => `
  e.status = 'validated' AND e.kind = 'event'
  AND e."startsAt" > $1::timestamptz
  AND e."startsAt" - make_interval(mins => ${delay}) <= $1::timestamptz
  AND ${setAt} < e."startsAt" - make_interval(mins => ${delay})`;

/**
 * The participant LOST the event to its slices (WP-E): they would see it were every slice validated and do not,
 * because theirs was re-opened (a date move, a space gained). The slice cause ONLY: a seat holder from a form shared
 * by link, a platform admin who joined, keep their reminder. Such a row is NOT claimed while it is lost, and NOT
 * consumed: it stays due, and goes out once the slice validates, if that is before the start (as before WP-E, it was
 * then sent late). The test is the LAST qualifier of the scan (the planner runs the cheap ones first), so it is made
 * only on rows already due in time - inside their delay, the event not started - which bounds a lost row's cost to
 * the hours between its instant and the start, never a standing rescan of the table.
 */
const LOST_TO_SLICES = (user: string) => eventLostToSlicesSql('e', user);

const SELECT_COLUMNS = `e.id AS "eventId", e.title, e."startsAt",
         CASE WHEN e.presentation = 'neutral' THEN NULL ELSE e."associationId" END AS "associationId",
         CASE WHEN e.presentation = 'neutral' THEN NULL ELSE a.name END AS "associationName",
         CASE WHEN e.presentation = 'neutral' THEN NULL ELSE a."logoUrl" END AS "associationLogoUrl"`;

/**
 * Claims the due rows that EXIST (a "simple" participant, or a "form" registrant who chose a delay)
 * in ONE statement: the rows are selected `FOR UPDATE SKIP LOCKED` and stamped `reminderSentAt` by the
 * same `UPDATE ... RETURNING`, so two replicas never both claim a row. A "form" row also needs the
 * person's seat-holding answer on the event's form NOW (a refund, a cancellation or a waiting-list
 * state takes the reminder away with the seat).
 */
const CLAIM_ROWS = `
  WITH due AS (
    SELECT p.id
      FROM event_participants p
      JOIN association_calendar_events e ON e.id = p."eventId"
     WHERE p."reminderSentAt" IS NULL AND p."reminderMinutes" IS NOT NULL AND p."userId" <> $2
       AND p."occurrenceKey" = ''
       AND ((e."participationMode" = 'simple' AND e.recurrence IS NULL)
            OR (e."participationMode" = 'form' AND EXISTS (
                  SELECT 1 FROM submissions s
                   WHERE s."formId" = e."linkedFormId" AND s."userId" = p."userId" AND ${seatHoldingSql('s')})))
       AND ${DUE_WHERE('p."reminderMinutes"', 'p."reminderSetAt"')}
       AND NOT ${LOST_TO_SLICES('p."userId"')}
     ORDER BY e."startsAt" ASC
     LIMIT $3
     FOR UPDATE OF p SKIP LOCKED
  ), claimed AS (
    UPDATE event_participants p SET "reminderSentAt" = $1::timestamptz
      FROM due WHERE p.id = due.id AND p."reminderSentAt" IS NULL
    RETURNING p.id, p."eventId", p."occurrenceKey", p."userId", p."reminderMinutes"
  )
  SELECT c."userId" AS "recipientId", c."occurrenceKey", c."reminderMinutes", ${SELECT_COLUMNS}
    FROM claimed c
    JOIN association_calendar_events e ON e.id = c."eventId"
    LEFT JOIN associations a ON a.id = e."associationId"`;

/**
 * THE CANDIDATES OF THE SESSION BRANCH: unsent reminders of a session of a validated "simple" series. A
 * session's shown instant is COMPUTED (the rule and its exceptions, `event-sessions.ts`), never stored,
 * so SQL cannot judge "due": it narrows to the rows whose session key (the ORIGINAL instant) is near
 * now - a move is at most a week either way (`MAX_SHIFT_MINUTES`) and a delay at most 1500 minutes -
 * and the due test is made in TypeScript from the same expansion the agenda reads.
 * `$2` and `$3` are the window in epoch milliseconds; `reminderSetAt` comes back as TEXT, the
 * microsecond-exact value the claim compares against.
 */
const SESSION_CANDIDATES = `
  SELECT p.id, p."eventId", p."occurrenceKey", p."userId", p."reminderMinutes",
         p."reminderSetAt"::text AS "setAtText", p."reminderSetAt" AS "setAt",
         e.title, e."startsAt" AS "seriesStartsAt", e."endsAt" AS "seriesEndsAt", e.recurrence,
         CASE WHEN e.presentation = 'neutral' THEN NULL ELSE e."associationId" END AS "associationId",
         CASE WHEN e.presentation = 'neutral' THEN NULL ELSE a.name END AS "associationName",
         CASE WHEN e.presentation = 'neutral' THEN NULL ELSE a."logoUrl" END AS "associationLogoUrl"
    FROM event_participants p
    JOIN association_calendar_events e ON e.id = p."eventId"
    LEFT JOIN associations a ON a.id = e."associationId"
   WHERE p."occurrenceKey" <> '' AND p."reminderSentAt" IS NULL AND p."reminderMinutes" IS NOT NULL
     AND p."userId" <> $1
     AND e.status = 'validated' AND e.kind = 'event' AND e."participationMode" = 'simple'
     AND e.recurrence IS NOT NULL
     AND NOT ${LOST_TO_SLICES('p."userId"')}
     AND CASE WHEN p."occurrenceKey" ~ '^t[0-9]{1,15}$' THEN substr(p."occurrenceKey", 2)::bigint END
         BETWEEN $2::bigint AND $3::bigint`;

/**
 * Claims the session rows this run found due, in ONE statement, and ONLY while each row is exactly as it
 * was read: the row is matched on its `reminderSetAt` too, so a move that re-planned it in between
 * (`rearmMovedSessions` stamps a new `reminderSetAt`) is not claimed on the old instant. The same
 * `FOR UPDATE SKIP LOCKED` claim as the single-event branch: two replicas never both claim a row.
 */
const CLAIM_SESSIONS = `
  WITH due AS (
    SELECT p.id
      FROM event_participants p
      JOIN unnest($2::uuid[], $3::text[]) AS t(id, set_at) ON t.id = p.id
     WHERE p."reminderSentAt" IS NULL AND p."reminderSetAt"::text = t.set_at
       FOR UPDATE OF p SKIP LOCKED
  ), claimed AS (
    UPDATE event_participants p SET "reminderSentAt" = $1::timestamptz
      FROM due WHERE p.id = due.id AND p."reminderSentAt" IS NULL
    RETURNING p.id
  )
  SELECT id FROM claimed`;

/** A session row as read, before it is judged due. */
interface SessionCandidate {
  id: string;
  eventId: string;
  occurrenceKey: string;
  userId: string;
  reminderMinutes: number;
  setAtText: string;
  setAt: Date | string;
  title: string;
  seriesStartsAt: Date | string;
  seriesEndsAt: Date | string | null;
  recurrence: unknown;
  associationId: string | null;
  associationName: string | null;
  associationLogoUrl: string | null;
}

/** The farthest a session may be shown from its original instant, in ms (one week, and a margin). */
const SESSION_WINDOW_MS = 8 * 86_400_000;
/** The longest delay, in ms (1 day and 1 h). */
const LONGEST_DELAY_MS = 1500 * 60_000;

/**
 * Claims the registrants of a "form" event who chose NO row but have a DEFAULT delay in their
 * settings: the claim INSERTS their row, already stamped sent. The unique key is the claim - a
 * second replica waits on it and inserts nothing. Their answer's creation stands for "when the delay
 * was chosen" (a registration inside the delay gets none).
 */
const CLAIM_FORM_DEFAULTS = `
  WITH due AS (
    SELECT DISTINCT ON (e.id, s."userId") e.id AS "eventId", s."userId", d."reminderMinutes",
           s."createdAt"::timestamptz AS "setAt"
      FROM association_calendar_events e
      JOIN submissions s ON s."formId" = e."linkedFormId" AND s."userId" IS NOT NULL
      JOIN user_event_reminder_default d ON d."userId" = s."userId"
     WHERE e."participationMode" = 'form' AND s."userId" <> $2 AND ${seatHoldingSql('s')}
       AND NOT EXISTS (SELECT 1 FROM event_participants p
                        WHERE p."eventId" = e.id AND p."occurrenceKey" = '' AND p."userId" = s."userId")
       AND ${DUE_WHERE('d."reminderMinutes"', 's."createdAt"::timestamptz')}
       AND NOT ${LOST_TO_SLICES('s."userId"')}
     ORDER BY e.id, s."userId", s."createdAt"
     LIMIT $3
  ), claimed AS (
    INSERT INTO event_participants ("eventId", "occurrenceKey", "userId", "reminderMinutes", "reminderSetAt", "reminderSentAt")
    SELECT "eventId", '', "userId", "reminderMinutes", "setAt", $1::timestamptz FROM due
    ON CONFLICT ("eventId", "occurrenceKey", "userId") DO NOTHING
    RETURNING "eventId", "occurrenceKey", "userId", "reminderMinutes"
  )
  SELECT c."userId" AS "recipientId", c."occurrenceKey", c."reminderMinutes", ${SELECT_COLUMNS}
    FROM claimed c
    JOIN association_calendar_events e ON e.id = c."eventId"
    LEFT JOIN associations a ON a.id = e."associationId"`;

/**
 * THE EVENT REMINDER (owner, 2026-12-24, docs/wiki/event-participation.md): every minute, each person
 * owed a reminder before an event they joined is sent ONE. The bookings' reminder's mechanism
 * (`booking-reminder.scheduler.ts`), the same guarantees:
 *
 * THE CLAIM IS THE ROW, NOT A CLOCK: the claim statement stamps `reminderSentAt` and commits BEFORE
 * anything is sent, so a restart, a second replica or an overlapping run cannot send it twice; a crash
 * between the commit and the send loses that reminder (at most once, never twice). It is DERIVED from
 * durable state at every tick, so it survives a restart, is cancelled by a leave, an event deleted
 * (the row cascades), refused or pending again (not validated), and is re-planned by a move
 * (`rearmReminders`).
 */
@Injectable()
export class EventReminderScheduler {
  private readonly logger = new Logger(EventReminderScheduler.name);
  private running = false;

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly notifications: PostNotificationsService
  ) {}

  /** Every minute: the finest delay is an hour, and a minute late is inside it. */
  @Cron('* * * * *')
  async remindDue(): Promise<void> {
    if (this.running) {
      this.logger.warn(`${TAG} the previous run is still going - this tick is skipped`);
      return;
    }
    this.running = true;
    try {
      await this.remindOnce();
    } catch (e) {
      this.logger.warn(`${TAG} run failed before it could finish - retried next minute`, e);
    } finally {
      this.running = false;
    }
  }

  /**
   * One run, separated so a test can call it without a scheduler.
   *
   * @param at The instant to judge at; omitted, the database's `NOW()`.
   */
  async remindOnce(at?: Date): Promise<EventReminderReport> {
    const now = at ?? (await this.databaseNow());
    const report: EventReminderReport = { claimed: 0, sent: 0, failed: 0 };
    try {
      await this.remindSessions(now, report);
    } catch (e) {
      // The session branch failing must not silence the single-event branches of the same run.
      this.logger.error(
        `${TAG} the session branch failed: ${e instanceof Error ? e.message : String(e)}`
      );
    }
    for (const sql of [CLAIM_ROWS, CLAIM_FORM_DEFAULTS]) {
      for (;;) {
        const batch = (await this.db.query(sql, [
          now,
          DELETED_ACCOUNT,
          BATCH,
        ])) as ClaimedEventReminder[];
        report.claimed += batch.length;
        for (const row of batch) {
          // Each in its own `try`: one recipient that fails does not silence the batch.
          try {
            await this.send(row, now);
            report.sent += 1;
          } catch (e) {
            report.failed += 1;
            this.logger.error(
              `${TAG} event=${row.eventId.slice(0, 8)} to=${row.recipientId.slice(0, 8)} claimed and NOT sent: ${e instanceof Error ? e.message : String(e)}`
            );
          }
        }
        if (batch.length < BATCH) break;
      }
    }
    if (report.claimed > 0) {
      this.logger.log(
        `${TAG} claimed=${report.claimed} sent=${report.sent} failed=${report.failed}`
      );
    }
    return report;
  }

  /**
   * The SESSION branch (a series in "simple" mode): reads the candidates near now, judges each against
   * the session's SHOWN instant (the agenda's own expansion: a cancelled session, or one whose move the
   * BDE has not accepted, is judged where the agenda shows it), claims the due ones, sends.
   */
  private async remindSessions(now: Date, report: EventReminderReport): Promise<void> {
    const candidates = (await this.db.query(SESSION_CANDIDATES, [
      DELETED_ACCOUNT,
      now.getTime() - SESSION_WINDOW_MS,
      now.getTime() + SESSION_WINDOW_MS + LONGEST_DELAY_MS,
    ])) as SessionCandidate[];
    this.logger.debug(`${TAG} session candidates: ${candidates.length}`);
    if (candidates.length === 0) return;
    const exceptions = await this.loadExceptions([...new Set(candidates.map((c) => c.eventId))]);
    const shown = new Map<string, Map<string, Date>>();
    const due: Array<{ row: SessionCandidate; startsAt: Date }> = [];
    for (const c of candidates) {
      let sessions = shown.get(c.eventId);
      if (!sessions) {
        sessions = new Map(
          liveSessionsOf(
            {
              startsAt: new Date(c.seriesStartsAt),
              endsAt: c.seriesEndsAt ? new Date(c.seriesEndsAt) : null,
              recurrence: c.recurrence,
            },
            exceptions.get(c.eventId) ?? []
          ).map((s) => [s.key, s.startsAt])
        );
        shown.set(c.eventId, sessions);
      }
      const startsAt = sessions.get(c.occurrenceKey);
      if (!startsAt) {
        this.logger.debug(
          `${TAG} session "${c.occurrenceKey}" of ${c.eventId.slice(0, 8)} is not live: skipped`
        );
        continue;
      }
      const dueAt = startsAt.getTime() - c.reminderMinutes * 60_000;
      // The same predicate as DUE_WHERE: not started, the instant reached, and the delay chosen BEFORE it.
      if (
        startsAt.getTime() > now.getTime() &&
        dueAt <= now.getTime() &&
        new Date(c.setAt).getTime() < dueAt
      ) {
        due.push({ row: c, startsAt });
      }
    }
    if (due.length === 0) return;
    const claimed = (await this.db.query(CLAIM_SESSIONS, [
      now,
      due.map((d) => d.row.id),
      due.map((d) => d.row.setAtText),
    ])) as Array<{ id: string }>;
    const won = new Set(claimed.map((r) => r.id));
    this.logger.debug(`${TAG} session reminders due=${due.length} claimed=${won.size}`);
    report.claimed += won.size;
    for (const { row, startsAt } of due) {
      if (!won.has(row.id)) continue;
      try {
        await this.send(
          {
            recipientId: row.userId,
            eventId: row.eventId,
            occurrenceKey: row.occurrenceKey,
            title: row.title,
            startsAt,
            reminderMinutes: row.reminderMinutes,
            associationId: row.associationId,
            associationName: row.associationName,
            associationLogoUrl: row.associationLogoUrl,
          },
          now
        );
        report.sent += 1;
      } catch (e) {
        report.failed += 1;
        this.logger.error(
          `${TAG} event=${row.eventId.slice(0, 8)} occ="${row.occurrenceKey}" to=${row.userId.slice(0, 8)} claimed and NOT sent: ${e instanceof Error ? e.message : String(e)}`
        );
      }
    }
  }

  /** The stored exceptions of these series, grouped by event. */
  private async loadExceptions(eventIds: string[]): Promise<Map<string, SeriesException[]>> {
    const rows = (await this.db.query(
      `SELECT event_id AS "eventId", original_start AS "originalStart", scope, cancelled, title, description,
              shift_minutes AS "shiftMinutes", duration_minutes AS "durationMinutes",
              move_status AS "moveStatus", move_rejection_reason AS "moveRejectionReason"
         FROM association_calendar_event_exceptions WHERE event_id = ANY($1::uuid[])`,
      [eventIds]
    )) as Array<SeriesException & { eventId: string; originalStart: Date | string }>;
    const byEvent = new Map<string, SeriesException[]>();
    for (const { eventId, ...r } of rows) {
      const list = byEvent.get(eventId) ?? [];
      list.push({ ...r, originalStart: new Date(r.originalStart) });
      byEvent.set(eventId, list);
    }
    return byEvent;
  }

  /** Writes the bell row and the push of one claimed reminder. */
  private async send(row: ClaimedEventReminder, now: Date): Promise<void> {
    const startsAt = new Date(row.startsAt);
    const line = eventReminderLine(row.title, startsAt.getTime(), now.getTime(), EVENT_ZONE);
    await this.notifications.createNotification({
      recipientId: row.recipientId,
      type: 'event_reminder',
      postId: row.eventId,
      actorId: SYSTEM_ACTOR_ID,
      actorName: row.associationName || SYSTEM_ACTOR_NAME,
      ...(row.associationId && {
        associationId: row.associationId,
        associationLogoUrl: row.associationLogoUrl,
      }),
      text: line,
      // The facts the client words WHEN from, in the reader's language; `text` stays the line.
      meta: {
        eventId: row.eventId,
        occurrenceKey: row.occurrenceKey,
        title: row.title,
        startsAt: startsAt.toISOString(),
        reminderMinutes: row.reminderMinutes,
      },
      // The agenda's own deep link opens THAT event (`socialDeepLink`: `action` + `eventId`).
      pushData: { action: 'reminder', eventId: row.eventId },
    });
    this.logger.log(
      `${TAG} sent event=${row.eventId.slice(0, 8)} occ="${row.occurrenceKey}" to=${row.recipientId.slice(0, 8)}`
    );
  }

  /** PostgreSQL's clock - the one the predicates are written against. */
  private async databaseNow(): Promise<Date> {
    const [{ now }] = (await this.db.query(`SELECT NOW() AS now`)) as Array<{ now: Date | string }>;
    return new Date(now);
  }
}
