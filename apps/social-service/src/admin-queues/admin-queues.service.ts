import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { ContentReport } from '../moderation/entities/content-report.entity';
import { AssociationsService } from '../associations/associations.service';
import {
  NotificationPushFailedError,
  PostNotificationsService,
  SYSTEM_ACTOR_ID,
  SYSTEM_ACTOR_NAME,
} from '../posts/post-notifications.service';
import { reportInBdeScopeSql } from '../spaces/bde-moderation';
import { holdsBdeAgendaRightOverSql } from '../spaces/bde';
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
  REPORT_ALREADY_ANNOUNCED_SQL,
  alumniDuplicatePendingSql,
  calendarEventPendingSql,
  profileCorrectionPendingSql,
  reportPendingSql,
} from './admin-queue-sql';

/**
 * The admin queues a pending count is kept for, named by the key of their entry in the client's
 * admin registry (`frontend/src/lib/admin/adminSections.ts`), so a count lands on its row by name.
 */
export const ADMIN_QUEUE_KEYS = [
  'agenda',
  'moderation',
  'profile-corrections',
  'alumni-duplicates',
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
 * The queues whose new items are told to every global admin (owner, 2026-11-18; 2026-11-26) - and,
 * for a report, to its regulators - its scope's moderators, a nickname's community (owner, 2026-12-01).
 */
type AnnouncedQueue = 'profile-corrections' | 'moderation' | 'alumni-duplicates';

const ANNOUNCED: Readonly<
  Record<
    AnnouncedQueue,
    { type: 'admin_profile_correction' | 'admin_report' | 'admin_alumni_duplicate'; target: string }
  >
> = {
  'alumni-duplicates': { type: 'admin_alumni_duplicate', target: ADMIN_ALUMNI_DUPLICATES_TARGET },
  'profile-corrections': {
    type: 'admin_profile_correction',
    target: ADMIN_PROFILE_CORRECTIONS_TARGET,
  },
  moderation: { type: 'admin_report', target: ADMIN_MODERATION_TARGET },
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
 * THE NOTICE CLEARS BY ITSELF: its bell row is shown only while its reader may still act on the item
 * (a global admin; for a report, also its scope's moderator or, for a nickname, its community's) and
 * the item still waits
 * (`BELL_ROW_GATE`), so one handler's answer takes it off every handler's bell. A push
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
   * door) - each counted within the reach their page applies.
   */
  async pendingCounts(userId: string, isGlobalAdmin: boolean): Promise<AdminQueueCounts> {
    const [moderates, validates] = isGlobalAdmin
      ? [true, true]
      : await Promise.all([
          this.associations.isContentModerator(userId, { isGlobalAdmin: false }),
          this.associations.isUserBdeAdmin(userId),
        ]);
    const columns: string[] = [];
    if (isGlobalAdmin) {
      columns.push(`(SELECT count(*)::int FROM profile_correction_requests pcr
          WHERE ${profileCorrectionPendingSql('pcr')}) AS "profile-corrections"`);
      columns.push(`(SELECT count(*)::int FROM alumni_duplicate_flags adf
          WHERE ${alumniDuplicatePendingSql('adf')}) AS "alumni-duplicates"`);
    }
    if (moderates) {
      columns.push(`(SELECT count(*)::int FROM content_reports r WHERE ${reportPendingSql('r')}
          AND ($2::boolean OR ${reportInBdeScopeSql('r', '$1::varchar')})) AS moderation`);
    }
    if (validates) {
      columns.push(`(SELECT count(*)::int FROM association_calendar_events e
          WHERE ${calendarEventPendingSql('e')}
          AND ($2::boolean OR ${holdsBdeAgendaRightOverSql('$1::varchar', 'e."associationId"')})) AS agenda`);
    }
    if (columns.length === 0) {
      this.logger.debug(`[ADMIN_QUEUES] ${userId.slice(0, 8)} opens no admin queue: no counts`);
      return {};
    }
    const rows: Record<string, unknown>[] = await this.reports.manager.query(
      `SELECT ${columns.join(',\n  ')}`,
      [userId, isGlobalAdmin]
    );
    const counts: AdminQueueCounts = {};
    for (const key of ADMIN_QUEUE_KEYS) {
      const value = rows[0]?.[key];
      if (typeof value === 'number') counts[key] = value;
    }
    this.logger.debug(
      `[ADMIN_QUEUES] counts for ${userId.slice(0, 8)} admin=${isGlobalAdmin}: ${JSON.stringify(counts)}`
    );
    return counts;
  }

  /**
   * A profile correction was filed (core-service, `ProfileCorrectionService.create`): every global
   * admin but the person who asked is told. Throws on a failed write: the internal caller logs it.
   */
  async announceProfileCorrection(requestId: string, requesterId: string): Promise<number> {
    try {
      return await this.announce(
        'profile-corrections',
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
    const { type, target } = ANNOUNCED['alumni-duplicates'];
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
   * A report was filed: its regulators but its reporter are told ({@link reportRecipients}) - UNLESS a notice about its
   * subject is still on their bells (`REPORT_ALREADY_ANNOUNCED_SQL`), so five reports on one post are
   * one notice, while a subject that waited before the notices existed, or whose announcement
   * failed, is announced by its next report. The read and the write run under the subject's advisory
   * lock, so two reports filed at once write one notice. Never throws: the report is saved and
   * answered whatever this does; a failure is logged at ERROR, because a moderator who is not told is
   * the very defect this notice exists to end.
   */
  async announceReport(report: Pick<ContentReport, 'id' | 'reporterId'>): Promise<void> {
    try {
      await this.reports.manager.transaction(async (tx) => {
        await tx.query(LOCK_REPORT_SUBJECT_SQL, [report.id]);
        const rows: { covered: boolean }[] = await tx.query(REPORT_ALREADY_ANNOUNCED_SQL, [
          report.id,
        ]);
        if (rows[0]?.covered === true) {
          this.logger.log(
            `[ADMIN_QUEUES] report ${report.id.slice(0, 8)}: its subject's notice is still owed, no new one`
          );
          return;
        }
        const { recipients, nickname } = await this.reportRecipients(report.id, report.reporterId);
        if (nickname && recipients.length === 0) {
          // Its reporter is the one moderator of the community who may judge it: they can act, so
          // nobody else is told - not the admins, whose recourse is for a community with no one.
          this.logger.log(
            `[ADMIN_QUEUES] report ${report.id.slice(0, 8)}: its reporter is its community's only moderator, nobody else to tell`
          );
          return;
        }
        // A community's moderator does not open the moderation queue: the notice is theirs to read in
        // the list, its tap opens the list, and the row says where to act ("Modifier les pseudos").
        await this.announce('moderation', report.id, recipients, {
          meta: nickname ? { nickname: true } : undefined,
          target: nickname ? NOTIFICATIONS_TARGET : undefined,
        });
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
   * The notice of a new item in `queue`, to `recipients` - chosen by the caller, never the person who
   * filed the item. The PLATFORM is the actor and the row
   * carries no text: who asked and what they wrote are the queue's to show (the content-free push,
   * `adminProfileCorrectionContent`). Answers how many handlers have the bell row; none is said at
   * WARN, since an item nobody is told about waits unseen. Rows written and only the push failed is
   * caught by its TYPE and said at ERROR as exactly that - the handlers are told, on their bells.
   */
  private async announce(
    queue: AnnouncedQueue,
    itemId: string,
    recipients: readonly string[],
    opts: { meta?: Record<string, unknown>; target?: string } = {}
  ): Promise<number> {
    const { type } = ANNOUNCED[queue];
    const target = opts.target ?? ANNOUNCED[queue].target;
    const meta = opts.meta;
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
        meta,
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
   * WHO A REPORT IS TOLD TO (owner, 2026-12-01), read from {@link REPORT_REGULATORS_SQL}, never its
   * reporter:
   * - a reported community NICKNAME: that community's moderators who may judge it ("Moderateurs, admins
   *   en recours"); the global admins only when no moderator of the community can act - a reporter who
   *   moderates there still can, so they are not told and neither are the admins;
   * - anything else: every global admin ("Oui, toujours") and the moderators whose scope covers it
   *   ("Oui, ceux du perimetre").
   */
  private async reportRecipients(
    reportId: string,
    reporterId: string
  ): Promise<{ recipients: string[]; nickname: boolean }> {
    const rows: { uid: string; role: ReportRegulatorRole }[] = await this.reports.manager.query(
      REPORT_REGULATORS_SQL,
      [[reportId]]
    );
    const community = rows.filter((r) => r.role === 'community').map((r) => r.uid);
    const chosen =
      community.length > 0
        ? community
        : rows.filter((r) => r.role !== 'community').map((r) => r.uid);
    const recipients = [...new Set(chosen)].filter((id) => id !== reporterId);
    this.logger.debug(
      `[ADMIN_QUEUES] report ${reportId.slice(0, 8)}: ${recipients.length} regulator(s) to tell` +
        (community.length > 0 ? ' (its community moderators)' : '')
    );
    return { recipients, nickname: community.length > 0 };
  }
}
