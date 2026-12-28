import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RedisService } from '../common/redis/redis.service';
import { bdeModeratesCommentSql, reportInBdeScopeSql } from '../spaces/bde-moderation';
import { eventHasManagerSql, holdsBdeAgendaRightOverSql } from '../spaces/bde';
import {
  eventHasUnmanagedPendingSliceSql,
  holdsAgendaRightOverEventSql,
} from '../spaces/event-slices';
import { bdeHasNoAssoManagerSql } from '../associations/association-request-decision-sql';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import {
  communityModeratesNicknameReportSql,
  nicknameReportMemberSql,
} from '../channels/community-nicknames';

/**
 * The frame every admin badge refetches on (`frontend/src/lib/admin/adminQueueCounts.svelte.ts`).
 * It carries NOTHING: the counts are read afterwards from `GET /api/moderation/admin-queues`, which
 * answers only what the reader may act on, so the frame names no queue, no item and no person.
 */
export const ADMIN_QUEUES_CHANGED_EVENT = 'admin.queues.changed';

/** What changed in which queue - enough to name who may act on it, nothing the frame carries. */
export type AdminQueueChange =
  | { queue: 'profile-corrections' }
  | { queue: 'alumni-duplicates' }
  | { queue: 'moderation'; reportIds: readonly string[] }
  /** `eventId`: the event whose slices moved, so the governors of ITS spaces (a partner's included) recount. */
  | { queue: 'agenda'; associationId: string; eventId?: string }
  /** An association creation request entered or left the pending queue of BDE `bdeId`. */
  | { queue: 'association-requests'; bdeId: string }
  /** A membership gained, lost or changed VALIDATE_EVENTS: every admin and that account recount. */
  | { queue: 'agenda-managers'; userId: string };

/** The members holding any permission bit: the only accounts a scoped door can open for. */
const STAFF_SQL = `(SELECT DISTINCT aqs_m."userId" AS uid FROM association_members aqs_m
    WHERE aqs_m.permissions <> 0) aqs_c`;

/**
 * The reported comments, each with the post it sits under - resolved ONCE per signal. The queue's
 * own comment branch is a set computed per moderator, which is a hash probe when the moderator is a
 * parameter and a scan of every post PER CANDIDATE here, where the moderator is a column; so the
 * signal resolves the posts first and tests each candidate against that one row.
 */
const REPORTED_COMMENTS_SQL = `aqs_cm AS MATERIALIZED (SELECT aqs_r0.id AS "reportId", rp.id AS "postId",
    rc AS comment
  FROM content_reports aqs_r0
  JOIN posts rp ON aqs_r0."contentType" = 'comment'
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(rp.comments, '[]'::jsonb)) rc
  WHERE aqs_r0.id = ANY($1::uuid[]) AND rc->>'id' = aqs_r0."contentId")`;

/** The comment branch of the queue's scope, over {@link REPORTED_COMMENTS_SQL}'s rows. */
const COMMENT_IN_SCOPE_SQL = `EXISTS (SELECT 1 FROM aqs_cm JOIN posts rp ON rp.id = aqs_cm."postId"
  WHERE aqs_cm."reportId" = aqs_r.id AND ${bdeModeratesCommentSql('aqs_c.uid', 'rp', 'aqs_cm.comment')})`;

/** Why an account regulates a report: the platform, a BDE's (or an institution's) scope, a community. */
export type ReportRegulatorRole = 'admin' | 'scope' | 'community';

/**
 * WHO REGULATES REPORTS `$1` (uuid[]), and as what - ONE statement, read by the badge's frame (below)
 * and by the report's notice (`AdminQueuesService.announceReport`), so who recounts and who is told
 * cannot disagree (owner, 2026-12-01):
 * - `admin`: every global admin, for every report;
 * - `scope`: every staff member the queue's own scope primitive (`reportInBdeScopeSql`) admits for
 *   one of them - the moderators of the BDE, or of the institution, whose scope covers the content;
 * - `community`: for a reported community NICKNAME, the moderators of that community who may judge it
 *   (`communityModeratesNicknameReportSql`: never their own case).
 * Answers `uid`, `role`; an account may come once per role.
 */
export const REPORT_REGULATORS_SQL = `WITH ${REPORTED_COMMENTS_SQL}
    SELECT id AS uid, 'admin' AS role FROM users WHERE admin = true
    UNION SELECT aqs_c.uid, 'scope' AS role FROM ${STAFF_SQL}
    WHERE EXISTS (SELECT 1 FROM content_reports aqs_r
      WHERE aqs_r.id = ANY($1::uuid[])
        AND ${reportInBdeScopeSql('aqs_r', 'aqs_c.uid', COMMENT_IN_SCOPE_SQL)})
    UNION SELECT aqs_cm_mod."userId" AS uid, 'community' AS role
      FROM content_reports aqs_r
      JOIN channel_members aqs_named ON ${nicknameReportMemberSql('aqs_r', 'aqs_named')}
      JOIN channel_members aqs_cm_mod ON aqs_cm_mod."workspaceId" = aqs_named."workspaceId"
      WHERE aqs_r.id = ANY($1::uuid[])
        AND ${communityModeratesNicknameReportSql('aqs_r', 'aqs_cm_mod."userId"')}`;

/**
 * Who may act on the change - the global admins and, for a scoped queue, every account the queue's
 * own scope primitive admits for it (the predicate the counts and the queue page apply), so a BDE
 * moderator is pinged only about reports in their spaces, an event validator only about the events
 * of the associations their BDE governs.
 */
const RECIPIENTS_SQL: Record<AdminQueueChange['queue'], string> = {
  'profile-corrections': `SELECT id AS uid FROM users WHERE admin = true`,
  'alumni-duplicates': `SELECT id AS uid FROM users WHERE admin = true`,
  // The badge counts what `/admin/moderation` lists, which a community's moderators do not open:
  // they are told of a nickname by its notice, never pinged to recount a queue they have no count in.
  moderation: `SELECT uid FROM (${REPORT_REGULATORS_SQL}) aqs_reg WHERE role <> 'community'`,
  // A global admin only when no event manager holds the event (owner, 2026-12-16).
  agenda: `SELECT id AS uid FROM users WHERE admin = true AND $2::uuid IS NULL AND NOT ${eventHasManagerSql('$1::uuid')}
    UNION SELECT aqs_c.uid FROM ${STAFF_SQL}
    WHERE ${holdsBdeAgendaRightOverSql('aqs_c.uid', '$1::uuid')}
  -- WP-E: the event's own slices - the governors of ITS spaces (a co-organiser's included), and the
  -- admins ONLY when one of its slices has no active manager (the only case an admin's count moves).
  UNION SELECT aqs_c.uid FROM ${STAFF_SQL}, association_calendar_events aqs_ev
    WHERE aqs_ev.id = $2::uuid AND ${holdsAgendaRightOverEventSql('aqs_c.uid', 'aqs_ev')}
  UNION SELECT id AS uid FROM users WHERE admin = true AND EXISTS (SELECT 1 FROM association_calendar_events aqs_ev2
    WHERE aqs_ev2.id = $2::uuid AND ${eventHasUnmanagedPendingSliceSql('aqs_ev2', false)})`,
  // The deciders of a request addressed to BDE `$1`: its MANAGE_ASSO holders, and the platform admins
  // only while it has none (the rescue) - the same two arms as `REQUEST_MAY_DECIDE_SQL`.
  'association-requests': `SELECT ar_m."userId" AS uid FROM association_members ar_m
    WHERE ar_m."associationId" = $1::uuid AND (ar_m.permissions & ${AssociationPermissionFlag.MANAGE_ASSO}) <> 0
    UNION SELECT id AS uid FROM users WHERE admin = true
      AND ${bdeHasNoAssoManagerSql('$1::uuid')}`,
  // Who may be told of a manager change: every admin, and the account whose right moved.
  'agenda-managers': `SELECT id AS uid FROM users WHERE admin = true UNION SELECT $1::varchar AS uid`,
};

/**
 * THE ADMIN BADGES ARE TOLD, NOT POLLED (lead, 2026-11-18): when an item arrives in an admin queue
 * or leaves it, the accounts that may act on it get one content-free `admin.queues.changed` frame
 * over the socket the app already holds (`RedisService.publishChannelEvent`, the gateway's
 * `chat:channel_events` fan-out), and refetch their counts. Called AFTER the write committed, from
 * every path that moves an item in or out of a queue (docs/wiki/frontend/modules/admin.md, "The
 * badges"). Never throws: the write it follows is done whatever this does, and a frame that is not
 * sent is said at ERROR - a badge that does not move is the defect this exists to end.
 */
@Injectable()
export class AdminQueueSignal {
  private readonly logger = new Logger(AdminQueueSignal.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly redis: RedisService
  ) {}

  /**
   * One account's own counts changed without any item moving (it marked a queue as seen): ITS
   * sessions recount, and nobody else is told. Never throws.
   */
  async changedFor(userId: string): Promise<void> {
    try {
      await this.redis.publishChannelEvent(ADMIN_QUEUES_CHANGED_EVENT, {}, [userId]);
    } catch (err) {
      this.logger.error(
        `[ADMIN_QUEUES] ${userId.slice(0, 8)} saw a queue but its other sessions were NOT told: ${String(err)}`
      );
    }
  }

  /** Tells the accounts that may act on `change` that their counts moved. */
  async changed(change: AdminQueueChange): Promise<void> {
    try {
      const params =
        change.queue === 'moderation'
          ? [change.reportIds]
          : change.queue === 'agenda'
            ? [change.associationId, change.eventId ?? null]
            : change.queue === 'association-requests'
              ? [change.bdeId]
              : change.queue === 'agenda-managers'
                ? [change.userId]
                : [];
      if (change.queue === 'moderation' && change.reportIds.length === 0) return;
      const rows: { uid: string }[] = await this.db.query(RECIPIENTS_SQL[change.queue], params);
      const userIds = [...new Set(rows.map((r) => r.uid))];
      if (userIds.length === 0) {
        this.logger.debug(`[ADMIN_QUEUES] ${change.queue} changed: nobody may act on it`);
        return;
      }
      await this.redis.publishChannelEvent(ADMIN_QUEUES_CHANGED_EVENT, {}, userIds);
      // The publish logs its own failure (`RedisService.publish`); this line says what was ASKED.
      this.logger.debug(
        `[ADMIN_QUEUES] ${change.queue} changed: ${userIds.length} account(s) to recount`
      );
    } catch (err) {
      this.logger.error(
        `[ADMIN_QUEUES] ${change.queue} changed but the badges were NOT told: ${String(err)}`
      );
    }
  }
}

/** Global, so every service that moves a queue item reaches it without a module edge (or a cycle). */
@Global()
@Module({ providers: [AdminQueueSignal], exports: [AdminQueueSignal] })
export class AdminQueueSignalModule {}
