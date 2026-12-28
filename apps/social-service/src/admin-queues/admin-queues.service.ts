import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository } from 'typeorm';
import { ContentReport } from '../moderation/entities/content-report.entity';
import { AssociationsService } from '../associations/associations.service';
import {
  NotificationPushFailedError,
  PostNotificationsService,
  SYSTEM_ACTOR_ID,
  SYSTEM_ACTOR_NAME,
} from '../posts/post-notifications.service';
import { reportInBdeScopeSql } from '../spaces/bde-moderation';
import {
  eventHasUnmanagedPendingSliceSql,
  holdsAgendaRightOverEventSql,
} from '../spaces/event-slices';
import {
  AdminQueueSignal,
  REPORT_REGULATORS_SQL,
  type ReportRegulatorRole,
  type AdminQueueChange,
} from './admin-queue-signal.service';
import {
  ADMIN_ALUMNI_DUPLICATES_TARGET,
  ADMIN_MODERATION_TARGET,
  ADMIN_PROFILE_CORRECTIONS_TARGET,
  NOTIFICATIONS_TARGET,
} from '../push/push-target';
import {
  LOCK_REPORT_SUBJECT_SQL,
  type ReportNoticeType,
  alumniQueueCountSql,
  reportAlreadyToldSql,
  calendarEventPendingSql,
  profileCorrectionPendingSql,
  reportPendingSql,
} from './admin-queue-sql';
import { REQUEST_MAY_DECIDE_SQL } from '../associations/association-request-decision-sql';
import { adminQueueRefusal } from '../common/admin-queue-refusal-codes';

/**
 * The admin queues a pending count is kept for, named by the key of their entry in the client's
 * admin registry (`frontend/src/lib/admin/adminSections.ts`), so a count lands on its row by name.
 */
export const ADMIN_QUEUE_KEYS = [
  'agenda',
  'moderation',
  'profile-corrections',
  'alumni-duplicates',
  'association-requests',
] as const;

/** One of {@link ADMIN_QUEUE_KEYS}. */
export type AdminQueueKey = (typeof ADMIN_QUEUE_KEYS)[number];

/**
 * The pending items of each queue the caller may ACT on. A queue the caller cannot open is ABSENT,
 * never zero: the client draws a badge only for a row it lists, and an absent key says nothing about
 * a queue the caller has no right to know the size of.
 */
export type AdminQueueCounts = Partial<Record<AdminQueueKey, number>>;

/**
 * The queues whose items a person READS on a page, so that "seen" means something for them: the
 * agenda to validate and the reported posts. The navigation bar's dot counts only what was never
 * seen in these two (owner, 2026-12-01); the other queues keep the dot on while anything waits.
 */
export const SEEN_QUEUE_KEYS = ['agenda', 'moderation'] as const;

/** One of {@link SEEN_QUEUE_KEYS}. */
export type SeenQueueKey = (typeof SEEN_QUEUE_KEYS)[number];

/** The pending items of each seen queue that the caller has NOT seen; absent as the counts are. */
export type AdminQueueUnseen = Partial<Record<SeenQueueKey, number>>;

/** The most item ids one marking takes: the queue pages list far fewer. */
export const MAX_SEEN_IDS = 500;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Per seen queue: the item table and alias, the item's pending predicate and the caller's scope over
 * it (`$1` the caller, `$2` whether a global admin). The SAME fragments feed the counts, the unseen
 * counts and the marking, so a seen item is exactly an item the caller could have been shown.
 */
const SEEN_QUEUES: Record<
  SeenQueueKey,
  { from: string; alias: string; pending: string; scope: string }
> = {
  moderation: {
    from: 'content_reports',
    alias: 'r',
    pending: reportPendingSql('r'),
    scope: `($2::boolean OR ${reportInBdeScopeSql('r', '$1::varchar')})`,
  },
  agenda: {
    from: 'association_calendar_events',
    alias: 'e',
    pending: calendarEventPendingSql('e'),
    // A global admin is counted only for an event with a pending slice NO manager holds (owner,
    // 2026-12-16, per slice since WP-E): the page still lists everything, the badge counts what is the
    // admin's work. A validator is counted for the events with a PENDING slice of their governor.
    scope: `(($2::boolean AND ${eventHasUnmanagedPendingSliceSql('e')}) OR ${holdsAgendaRightOverEventSql('$1::varchar', 'e', true)})`,
  },
};

/** The caller `$1` has a seen row for item `item` (an SQL expression) of `queue`. */
function seenRowSql(queue: SeenQueueKey, item: string): string {
  return `EXISTS (SELECT 1 FROM admin_queue_seen aqs
      WHERE aqs."userId" = $1::varchar AND aqs.queue = '${queue}' AND aqs."itemId" = ${item})`;
}

/**
 * The notices of a new item in an admin queue (owner, 2026-11-18; 2026-11-26), and where each one's
 * push opens: the queue's page - or, for a reported community NICKNAME told to that community's
 * moderators (owner, 2026-12-01), their notifications list, since no page opens a community's
 * "Modifier les pseudos" and they do not open the admin queue.
 */
type AnnouncedNotice = 'admin_profile_correction' | 'admin_alumni_duplicate' | ReportNoticeType;

const NOTICE_TARGET: Readonly<Record<AnnouncedNotice, string>> = {
  admin_profile_correction: ADMIN_PROFILE_CORRECTIONS_TARGET,
  admin_alumni_duplicate: ADMIN_ALUMNI_DUPLICATES_TARGET,
  admin_report: ADMIN_MODERATION_TARGET,
  community_nickname_report: NOTIFICATIONS_TARGET,
};

/**
 * THE ADMIN QUEUES' ONE MECHANISM (owner, 2026-11-18): how many items wait in each queue the caller
 * may act on, and the notice every global admin is given when a new one arrives.
 *
 * COUNTS COME FROM THE QUEUES' OWN ROWS, at every read: no counter is kept, so a badge is right after
 * a reload, on another device, and the moment another admin handles an item. The scope of a queue is
 * the scope its page and its actions already apply - `reportInBdeScopeSql` for a BDE or institution
 * moderator, `holdsBdeAgendaRightOverSql` for an event validator (each event's `canValidate`), the
 * platform administrator alone for the profile corrections and the Alumni duplicates - so a count never exceeds what the same
 * caller is shown and allowed to handle.
 *
 * THE NOTICE CLEARS BY ITSELF: its bell row is shown only while its reader may still act on it (a
 * global admin; for a report, anyone still holding `MODERATE` somewhere - the scope chose them, the
 * queue applies it; for a nickname's community notice, that community's moderator) and the item
 * still waits (`BELL_ROW_GATE`), so one handler's answer takes it off every handler's bell. A push
 * already delivered to a device cannot be recalled; it opens the queue, which no longer lists it.
 * docs/wiki/frontend/modules/admin.md, "Pending counts and the admin notices".
 */
@Injectable()
export class AdminQueuesService {
  private readonly logger = new Logger(AdminQueuesService.name);

  constructor(
    @InjectRepository(ContentReport) private readonly reports: Repository<ContentReport>,
    private readonly associations: AssociationsService,
    private readonly notifications: PostNotificationsService,
    private readonly signal: AdminQueueSignal
  ) {}

  /**
   * An item entered or left a queue: the accounts that may act on it refetch their counts
   * (`AdminQueueSignal`). For the routes that hold this service; a service that moves an item
   * itself injects the signal. Never throws.
   */
  async queueChanged(change: AdminQueueChange): Promise<void> {
    await this.signal.changed(change);
  }

  /**
   * The caller's pending counts, ONE statement over the queues their tiers open: a global admin all
   * four; otherwise the reports if they moderate somewhere (`isContentModerator`, the queue's own
   * door) and the agenda if they validate events somewhere (`isUserBdeAdmin`, the agenda queue's
   * door) - each counted within the reach their page applies. See {@link queueStatus} for the unseen.
   */
  async pendingCounts(userId: string, isGlobalAdmin: boolean): Promise<AdminQueueCounts> {
    return (await this.queueStatus(userId, isGlobalAdmin)).counts;
  }

  /** Which of the two seen queues the caller may act on. */
  private async seenQueueDoors(
    userId: string,
    isGlobalAdmin: boolean
  ): Promise<Record<SeenQueueKey, boolean>> {
    const [moderation, agenda] = isGlobalAdmin
      ? [true, true]
      : await Promise.all([
          this.associations.isContentModerator(userId, { isGlobalAdmin: false }),
          this.associations.isUserBdeAdmin(userId),
        ]);
    return { moderation, agenda };
  }

  /**
   * THE COUNTS AND THE NEWS (owner, 2026-12-01): `counts` is the queue - every pending item, what
   * the row on the dashboard draws - and `unseen`, for the agenda and the reports only, is the part
   * of it the caller has never had listed (`admin_queue_seen`, written by {@link markSeen}), what
   * the navigation bar's dot draws. Both from the same statement, so they cannot disagree.
   */
  async queueStatus(
    userId: string,
    isGlobalAdmin: boolean
  ): Promise<{ counts: AdminQueueCounts; unseen: AdminQueueUnseen }> {
    const doors = await this.seenQueueDoors(userId, isGlobalAdmin);
    const columns: string[] = [];
    const scans: string[] = [];
    // The creation requests the caller may DECIDE (the queue page's own predicate): a BDE's
    // MANAGE_ASSO holder, or a platform admin for a BDE nobody manages. The door is "may decide
    // somewhere"; a student who filed one holds no door, so the queue is absent for them, never zero.
    const decidesSomewhere = await this.associations.isAssociationSuperAdmin(userId);
    if (isGlobalAdmin || decidesSomewhere) {
      columns.push(`(SELECT count(*)::int FROM association_creation_requests r
          WHERE r.status = 'pending' AND ${REQUEST_MAY_DECIDE_SQL}) AS "association-requests"`);
    }
    if (isGlobalAdmin) {
      columns.push(`(SELECT count(*)::int FROM profile_correction_requests pcr
          WHERE ${profileCorrectionPendingSql('pcr')}) AS "profile-corrections"`);
      columns.push(`${alumniQueueCountSql()} AS "alumni-duplicates"`);
    }
    for (const queue of SEEN_QUEUE_KEYS) {
      if (!doors[queue]) continue;
      const q = SEEN_QUEUES[queue];
      // ONE scan per queue: the pending items in scope, counted whole and counted unseen together.
      scans.push(`(SELECT count(*)::int AS total,
            (count(*) FILTER (WHERE NOT ${seenRowSql(queue, `${q.alias}.id`)}))::int AS unseen
          FROM ${q.from} ${q.alias} WHERE ${q.pending} AND ${q.scope}) AS "scan_${queue}"`);
      columns.push(
        `"scan_${queue}".total AS "${queue}"`,
        `"scan_${queue}".unseen AS "${queue}_unseen"`
      );
    }
    if (columns.length === 0) {
      this.logger.debug(`[ADMIN_QUEUES] ${userId.slice(0, 8)} opens no admin queue: no counts`);
      return { counts: {}, unseen: {} };
    }
    const rows: Record<string, unknown>[] = await this.reports.manager.query(
      `SELECT ${columns.join(',\n  ')}${scans.length > 0 ? `\n  FROM ${scans.join(', ')}` : ''}`,
      [userId, isGlobalAdmin]
    );
    const counts: AdminQueueCounts = {};
    for (const key of ADMIN_QUEUE_KEYS) {
      const value = rows[0]?.[key];
      if (typeof value === 'number') counts[key] = value;
    }
    // A platform admin who holds no seat and has no rescue request to decide has no queue: absent.
    if (!decidesSomewhere && counts['association-requests'] === 0)
      delete counts['association-requests'];
    const unseen: AdminQueueUnseen = {};
    for (const key of SEEN_QUEUE_KEYS) {
      const value = rows[0]?.[`${key}_unseen`];
      if (typeof value === 'number') unseen[key] = value;
    }
    this.logger.debug(
      `[ADMIN_QUEUES] counts for ${userId.slice(0, 8)} admin=${isGlobalAdmin}: ${JSON.stringify(counts)} unseen: ${JSON.stringify(unseen)}`
    );
    return { counts, unseen };
  }

  /**
   * THE PAGE OF A QUEUE WAS OPENED (owner, 2026-12-01): the caller has now had these items listed,
   * so they stop lighting the navigation bar's dot. `itemIds` are the ids the page DREW - never
   * "everything pending now", which would swallow an item that arrived between the page's read and
   * this call. Only ids that are pending AND within the caller's scope are recorded, so a forged id
   * records nothing. The item rows are read `FOR SHARE`: a handling that is running at the same time
   * (its UPDATE holds the row) makes the marking WAIT, then re-checks `pending` on the committed row,
   * so an item handled a moment ago is never marked after its triggers already ran - the marker would
   * outlive the wait. (`FOR KEY SHARE` would not: a status UPDATE takes a lock it does not conflict
   * with.) A marker never outlives its item's wait: the triggers of migration 193 delete it
   * in the transaction of whatever handles, reopens or deletes the item. The caller's sessions are
   * told to recount ONLY when something was newly marked (a page re-marking what it already marked
   * changes nothing and tells nobody). Answers the number newly marked and the caller's status AFTER
   * the write, so the asking session needs no second request.
   */
  async markSeen(
    userId: string,
    isGlobalAdmin: boolean,
    queue: SeenQueueKey,
    itemIds: readonly string[]
  ): Promise<{ marked: number; counts: AdminQueueCounts; unseen: AdminQueueUnseen }> {
    const doors = await this.seenQueueDoors(userId, isGlobalAdmin);
    if (!doors[queue]) {
      throw new ForbiddenException(
        adminQueueRefusal('ADMIN_QUEUE_NOT_OPEN', `The ${queue} queue is not open to this account`)
      );
    }
    const ids = [...new Set(itemIds.filter((id) => UUID_RE.test(id)))].slice(0, MAX_SEEN_IDS);
    const q = SEEN_QUEUES[queue];
    let marked = 0;
    if (ids.length > 0) {
      const inserted: unknown[] = await this.reports.manager.query(
        `INSERT INTO admin_queue_seen ("userId", queue, "itemId")
         SELECT $1::varchar, '${queue}', ${q.alias}.id FROM ${q.from} ${q.alias}
         WHERE ${q.alias}.id = ANY($3::uuid[]) AND ${q.pending} AND ${q.scope}
         FOR SHARE OF ${q.alias}
         ON CONFLICT DO NOTHING RETURNING "itemId"`,
        [userId, isGlobalAdmin, ids]
      );
      marked = inserted.length;
    }
    this.logger.debug(
      `[ADMIN_QUEUES] ${userId.slice(0, 8)} saw ${queue}: ${ids.length} listed, ${marked} newly seen`
    );
    if (marked > 0) await this.signal.changedFor(userId);
    return { marked, ...(await this.queueStatus(userId, isGlobalAdmin)) };
  }

  /**
   * A profile correction was filed (core-service, `ProfileCorrectionService.create`): every global
   * admin but the person who asked is told. Throws on a failed write: the internal caller logs it.
   */
  async announceProfileCorrection(requestId: string, requesterId: string): Promise<number> {
    try {
      return await this.announce(
        'admin_profile_correction',
        requestId,
        await this.globalAdminsBut(requesterId)
      );
    } finally {
      await this.signal.changed({ queue: 'profile-corrections' });
    }
  }

  /**
   * Core-service found Alumni duplicates that wait for an attachment (`AlumniDuplicateQueue`, a
   * sign-in's flush or a reading's backlog - ONCE per duplicate, never again): EVERY global admin is
   * told - no one asked for it, so no one is excluded - by ONE push and ONE bell row for the batch,
   * however many it holds (a backlog found at once is not a flood in every admin's bell). The row is
   * keyed on the batch's first duplicate, lists the batch in its `meta` and stays while ANY of them
   * still waits (`BELL_ROW_GATE`); the live count carries the rest.
   *
   * ONCE PER DUPLICATE, whatever the caller does, and NEVER LOST: the CLAIM and the BELL ROWS are ONE
   * transaction (`alumni_duplicate_announcements`, one row per duplicate and per flag incarnation).
   * The duplicates are claimed - one INSERT ... ON CONFLICT DO NOTHING/UPDATE RETURNING - and ONLY the
   * newly claimed get rows; a failure while the rows are written rolls the claim back with them, so a
   * crash or an error leaves nothing claimed and the retry tells. The PUSH follows the commit (a push
   * sent from inside a transaction would announce rows that may still roll back); a push that fails
   * leaves the rows and the claim - the bell has it - and is logged at error. A lost answer replayed,
   * a set that grew and two flushes at once never tell a duplicate twice. The ledger is swept of the
   * duplicates whose flag is gone, in the same transaction as the claim. Throws on a failed write:
   * the internal caller keeps the notice owed. Answers how many admins have the bell row, and how
   * many duplicates were claimed here or already told.
   */
  async announceAlumniDuplicates(
    duplicateUuids: readonly string[]
  ): Promise<{ told: number; claimed: number; skipped: number; noAdmin: boolean }> {
    const type = 'admin_alumni_duplicate';
    const target = NOTICE_TARGET[type];
    const distinct = [...new Set(duplicateUuids)];
    this.logger.log(`[ADMIN_QUEUES] ${distinct.length} Alumni duplicate(s) to announce`);
    try {
      const admins: { id: string }[] = await this.reports.manager.query(
        `SELECT id FROM users WHERE admin = true`
      );
      if (admins.length === 0) {
        this.logger.warn(`[ADMIN_QUEUES] ${type}: no global admin to tell`);
        // The typed answer "nobody to tell": nothing was claimed, so the caller must NOT record the
        // duplicates as told - an admin added later is told by the next flush.
        return { told: 0, claimed: 0, skipped: distinct.length, noAdmin: true };
      }
      const { claimed, told } = await this.reports.manager.transaction(async (tx) => {
        await tx.query(
          `DELETE FROM alumni_duplicate_announcements a
            WHERE NOT EXISTS (SELECT 1 FROM alumni_duplicate_flags f WHERE f."duplicateUuid" = a."duplicateUuid")`
        );
        // A uuid is claimed once per INCARNATION of its flag (its `flaggedAt`): the same flag never
        // twice, a duplicate erased and flagged again is told anew. ORDER BY keeps two flushes that
        // overlap from taking the rows in opposite orders.
        const rows = (await tx.query(
          `INSERT INTO alumni_duplicate_announcements ("duplicateUuid", "flaggedAt")
           SELECT f."duplicateUuid", f."flaggedAt" FROM alumni_duplicate_flags f
            WHERE f."duplicateUuid" = ANY($1::uuid[]) ORDER BY 1
           ON CONFLICT ("duplicateUuid") DO UPDATE
             SET "flaggedAt" = EXCLUDED."flaggedAt", "announcedAt" = clock_timestamp()
             WHERE alumni_duplicate_announcements."flaggedAt" IS DISTINCT FROM EXCLUDED."flaggedAt"
           RETURNING "duplicateUuid"::text AS uuid`,
          [distinct]
        )) as { uuid: string }[];
        const uuids = rows.map((r) => r.uuid);
        if (uuids.length === 0) return { claimed: uuids, told: 0 };
        const written = await this.notifications.createNotificationRows({
          manager: tx,
          type,
          postId: uuids[0],
          actorId: SYSTEM_ACTOR_ID,
          actorName: SYSTEM_ACTOR_NAME,
          text: '',
          rows: admins.map((a) => ({ recipientId: a.id, meta: { duplicateUuids: uuids } })),
        });
        return { claimed: uuids, told: written };
      });
      const skipped = distinct.length - claimed.length;
      if (skipped > 0) {
        this.logger.debug(
          `[ADMIN_QUEUES] ${skipped} Alumni duplicate(s) were already told, or have no flag: not told again`
        );
      }
      if (claimed.length > 0 && told > 0) {
        try {
          await this.notifications.pushNotice({
            recipientIds: admins.map((a) => a.id),
            type,
            actorId: SYSTEM_ACTOR_ID,
            actorName: SYSTEM_ACTOR_NAME,
            text: '',
            pushData: { target },
          });
        } catch (err) {
          this.logger.error(
            `[ADMIN_QUEUES] ${type}: bell rows written for ${told} admin(s), their PUSH failed: ${String(err)}`
          );
        }
        this.logger.log(
          `[ADMIN_QUEUES] ${type} ${claimed.length} duplicate(s) told to ${told} of ${admins.length} admin(s)`
        );
      }
      return { told, claimed: claimed.length, skipped, noAdmin: false };
    } finally {
      await this.signal.changed({ queue: 'alumni-duplicates' });
    }
  }

  /**
   * A report was filed: its regulators but its reporter are told ({@link reportRecipients}), each by
   * the notice of their kind - except a regulator whose bell still holds a notice of that kind about
   * the same subject (`reportAlreadyToldSql`, per reader and per type), so five reports on one post
   * are one notice on each bell, while a regulator holding none - named since, whose notice failed,
   * or the admins once the community has nobody left to judge a nickname - is told. The read and the
   * write run under the subject's advisory lock, so two reports filed at once write one notice. Never
   * throws: the report is saved and answered whatever this does; a failure is logged at ERROR, because
   * a moderator who is not told is the very defect this notice exists to end.
   */
  async announceReport(report: Pick<ContentReport, 'id' | 'reporterId'>): Promise<void> {
    try {
      await this.reports.manager.transaction(async (tx) => {
        await tx.query(LOCK_REPORT_SUBJECT_SQL, [report.id]);
        const { recipients, type, reporterJudges } = await this.reportRecipients(
          tx,
          report.id,
          report.reporterId
        );
        if (reporterJudges) {
          // Its reporter is the one moderator of the community who may judge it: they can act, so
          // nobody else is told - not the admins, whose recourse is for a community with no one.
          this.logger.log(
            `[ADMIN_QUEUES] report ${report.id.slice(0, 8)}: its reporter is its community's only moderator, nobody else to tell`
          );
          return;
        }
        const held: { uid: string }[] =
          recipients.length === 0
            ? []
            : await tx.query(reportAlreadyToldSql(type), [report.id, recipients]);
        const holding = new Set(held.map((r) => r.uid));
        const fresh = recipients.filter((id) => !holding.has(id));
        if (recipients.length > 0 && fresh.length === 0) {
          this.logger.log(
            `[ADMIN_QUEUES] report ${report.id.slice(0, 8)}: each of its ${recipients.length} regulator(s) still holds a ${type} about its subject, no new one`
          );
          return;
        }
        await this.announce(type, report.id, fresh);
      });
    } catch (err) {
      this.logger.error(
        `[ADMIN_QUEUES] report ${report.id.slice(0, 8)} was NOT announced to its moderators: ${String(err)}`
      );
    }
    // Announced or not, the moderation queue grew: whoever may act on it recounts. Not awaited: the
    // reporter's answer does not wait on who else is told (`changed` never throws; it logs).
    void this.signal.changed({ queue: 'moderation', reportIds: [report.id] });
  }

  /**
   * The `type` notice of a new item, to `recipients` - chosen by the caller, never the person who
   * filed the item. The PLATFORM is the actor and the row carries no text: who asked and what they
   * wrote are the queue's to show (the content-free push, `adminProfileCorrectionContent`). Answers
   * how many handlers have the bell row; none is said at WARN, since an item nobody is told about
   * waits unseen. Rows written and only the push failed is caught by its TYPE and said at ERROR as
   * exactly that - the handlers are told, on their bells.
   */
  private async announce(
    type: AnnouncedNotice,
    itemId: string,
    recipients: readonly string[]
  ): Promise<number> {
    const target = NOTICE_TARGET[type];
    const handlers = [...recipients];
    if (handlers.length === 0) {
      this.logger.warn(
        `[ADMIN_QUEUES] ${type} ${itemId.slice(0, 8)}: nobody who handles it to tell`
      );
      return 0;
    }
    let told: number;
    try {
      told = await this.notifications.createNotifications({
        recipientIds: handlers,
        type,
        postId: itemId,
        actorId: SYSTEM_ACTOR_ID,
        actorName: SYSTEM_ACTOR_NAME,
        text: '',
        pushData: { target },
      });
    } catch (err) {
      if (!(err instanceof NotificationPushFailedError)) throw err;
      this.logger.error(
        `[ADMIN_QUEUES] ${type} ${itemId.slice(0, 8)}: bell rows written for ${err.recipientIds.length} handler(s), their PUSH failed: ${String(err.cause)}`
      );
      return err.recipientIds.length;
    }
    this.logger.log(
      `[ADMIN_QUEUES] ${type} ${itemId.slice(0, 8)} told to ${told} of ${handlers.length} handler(s)`
    );
    return told;
  }

  /** Every global admin but `excludeId` (the person who filed the item; null: all are told). */
  private async globalAdminsBut(excludeId: string | null): Promise<string[]> {
    const rows: { id: string }[] = await this.reports.manager.query(
      `SELECT id FROM users WHERE admin = true AND id IS DISTINCT FROM $1`,
      [excludeId]
    );
    return rows.map((r) => r.id);
  }

  /**
   * WHO A REPORT IS TOLD TO, AND BY WHICH NOTICE (owner, 2026-12-01), read from
   * {@link REPORT_REGULATORS_SQL} inside the announcing transaction `tx`, never its reporter:
   * - a reported community NICKNAME: that community's moderators who may judge it, by a
   *   `community_nickname_report` ("Moderateurs, admins en recours"); the global admins, by their
   *   `admin_report`, only when no moderator of the community can act. A reporter who moderates there
   *   still can (`reporterJudges`): then nobody else is told, the admins included;
   * - anything else: every global admin ("Oui, toujours") and the moderators whose scope covers it
   *   ("Oui, ceux du perimetre"), by an `admin_report`.
   */
  private async reportRecipients(
    tx: Pick<EntityManager, 'query'>,
    reportId: string,
    reporterId: string
  ): Promise<{ recipients: string[]; type: ReportNoticeType; reporterJudges: boolean }> {
    const rows: { uid: string; role: ReportRegulatorRole }[] = await tx.query(
      REPORT_REGULATORS_SQL,
      [[reportId]]
    );
    const community = rows.filter((r) => r.role === 'community').map((r) => r.uid);
    const type: ReportNoticeType =
      community.length > 0 ? 'community_nickname_report' : 'admin_report';
    const chosen =
      community.length > 0
        ? community
        : rows.filter((r) => r.role !== 'community').map((r) => r.uid);
    // An account may come once per role (an admin who also moderates the scope): one notice each.
    const recipients = [...new Set(chosen)].filter((id) => id !== reporterId);
    this.logger.debug(
      `[ADMIN_QUEUES] report ${reportId.slice(0, 8)}: ${recipients.length} regulator(s) to tell by ${type}`
    );
    return { recipients, type, reporterJudges: community.length > 0 && recipients.length === 0 };
  }
}
