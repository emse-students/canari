import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { NOT_A_COMMUNITY_MEMBER, communityRefusal } from './community-refusals';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { RedisService } from '../common/redis';
import { isBlockedBetween } from '../common/user-blocks';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { memberCanModerate } from './moderation-grant';
import {
  mayWriteCommunityNickname,
  mutedActorRefused,
  nicknameReportIsCurrentSql,
  nicknameReportMemberSql,
  nicknameReportVersionShownSql,
  notOwnNicknameCaseSql,
  NICKNAME_ACTOR_MUTED,
  NICKNAME_REQUIRES_MODERATION,
  NICKNAME_TARGET_NOT_MEMBER,
  nicknameReportSubject,
  normalizeNickname,
  nicknameStandsSql,
} from './community-nicknames';
import { journalModerationAct, type JournalEntry } from '../moderation/moderation-journal';

/**
 * One member's nickname state in a community, as a client merges it: `nickname` null is a reset,
 * dated like a set (`at`, epoch ms on this server's clock) so a late event cannot resurrect it.
 * `reportSubject` is what a report of this exact version names (`nicknameReportSubject`).
 */
export interface CommunityNicknameEntry {
  userId: string;
  nickname: string | null;
  setBy: string;
  at: number;
  /**
   * The clear revision of the member's nickname (`channel_members."nicknameRev"`, migration 259),
   * bumped by every write: what a sealed nickname record is written against. Absent from a server
   * that predates it, so a client reads a missing value as unknown, never as 0.
   */
  rev: number;
  /**
   * The membership row's id (`channel_members.id`): the member a sealed nickname record is about,
   * which a device cannot derive from the user id. Additive; an older server omits it.
   */
  memberId: string;
  reportSubject: string;
}

/**
 * What a community's moderators read of a reported nickname: the person it names, the version's text
 * while it is still shown (`null` once changed or cleared), and the reason. Never the reporter.
 */
export interface ReportedNickname {
  reportId: string;
  userId: string;
  /** The reported version's text, only while that version is the one shown. */
  nickname: string | null;
  /**
   * WHOSE WORD the text is: `server` (its own plaintext of the version), `reporter` (the text the
   * reporter's device carried, migration 259: not checked by the server), null when there is no text.
   */
  textSource: 'server' | 'reporter' | null;
  setBy: string | null;
  reason: string;
  details: string | null;
  createdAt: string;
}

interface NicknameRow {
  id: string;
  userId: string;
  nickname: string | null;
  nicknameSetBy: string | null;
  nicknameSetAt: Date | string | null;
  nicknameRev: string | number | null;
}

/**
 * NICKNAMES IN A COMMUNITY ("Modifier les pseudos", owner 2026-10-14): a moderator names a member, in
 * the membership row's own columns (migration 149), and the server re-checks the moderation grant on
 * every write - the client is handed only the DECISION (`viewerCanModerate`), never a role name.
 *
 * An MLS group's nicknames are NOT here: they ride an MLS frame the server never reads
 * (frontend `conversationNicknames.svelte.ts`). The two mechanisms share one register shape, so the
 * client merges both the same way.
 */
@Injectable()
export class CommunityNicknamesService {
  private readonly logger = new Logger(CommunityNicknamesService.name);

  constructor(
    @InjectRepository(ChannelMember) private readonly memberRepo: Repository<ChannelMember>,
    @InjectRepository(ChannelRole) private readonly roleRepo: Repository<ChannelRole>,
    private readonly redis: RedisService
  ) {}

  /**
   * Every nickname state of a community - set ones and resets alike - for a member of it. A reset is
   * returned too, with its date, for the reason {@link CommunityNicknameEntry} gives.
   */
  async list(workspaceId: string, viewerId: string): Promise<CommunityNicknameEntry[]> {
    await this.memberOrRefuse(workspaceId, viewerId);
    const rows: NicknameRow[] = await this.memberRepo.query(
      `SELECT id::text, "userId", nickname, "nicknameSetBy", "nicknameSetAt", "nicknameRev"
         FROM channel_members
        WHERE "workspaceId" = $1 AND "nicknameSetAt" IS NOT NULL`,
      [workspaceId]
    );
    return rows.map(toEntry);
  }

  /**
   * Sets (or, with a value empty once normalized, clears) `targetId`'s nickname in a community.
   *
   * Refusals, each typed: `400 nickname_too_long`; `403` not a member; `404 NICKNAME_TARGET_NOT_MEMBER`;
   * `403 NICKNAME_REQUIRES_MODERATION` unless the actor moderates here or clears their own;
   * `403 USER_BLOCKED` when a block stands between actor and target (a blocked person cannot rename
   * the blocker, nor the reverse - the block is symmetric everywhere it is read).
   *
   * Written as a COLUMN UPDATE keyed by the row, never a `save` of a membership read earlier (the
   * rule of every membership write), and announced on `workspace.updated` - a type every client
   * already handles, whose absent fields mean "unchanged", so a build older than this one hears
   * nothing it would mistake for something else.
   */
  async set(
    workspaceId: string,
    actorId: string,
    targetId: string,
    raw: unknown
  ): Promise<CommunityNicknameEntry> {
    const actor = actorId.trim().toLowerCase();
    const target = targetId.trim().toLowerCase();
    const normalized = normalizeNickname(raw);
    // `=== false`, not `!`: this package compiles without strictNullChecks, where a truthiness test
    // does not narrow the union.
    if (normalized.ok === false) {
      throw new BadRequestException({
        statusCode: 400,
        code: normalized.code,
        message: 'Nickname too long',
      });
    }
    const actorMember = await this.memberOrRefuse(workspaceId, actor);
    const targetMember = await this.memberRepo.findOne({ where: { workspaceId, userId: target } });
    if (!targetMember) {
      throw new NotFoundException({
        statusCode: 404,
        code: NICKNAME_TARGET_NOT_MEMBER,
        message: 'Not a member of this community',
      });
    }
    const moderating = await memberCanModerate(this.roleRepo, actorMember);
    const allowed = mayWriteCommunityNickname({
      actorIsTarget: actor === target,
      isReset: normalized.value === null,
      actorCanModerate: moderating,
    });
    if (!allowed) {
      this.logger.warn(
        `[NICKNAME] refused workspace=${workspaceId} actor=${actor.slice(0, 8)} target=${target.slice(0, 8)}: no moderation grant`
      );
      throw new ForbiddenException({
        statusCode: 403,
        code: NICKNAME_REQUIRES_MODERATION,
        message: 'Only a moderator may name a member',
      });
    }
    if (
      mutedActorRefused({
        actorMuted: await this.isMuted(actor),
        actorIsTarget: actor === target,
        isReset: normalized.value === null,
      })
    ) {
      this.logger.warn(
        `[NICKNAME] refused workspace=${workspaceId} actor=${actor.slice(0, 8)}: muted`
      );
      throw new ForbiddenException({
        statusCode: 403,
        code: NICKNAME_ACTOR_MUTED,
        message: 'Your account has been restricted. You cannot name members.',
      });
    }
    if (actor !== target && (await isBlockedBetween(this.memberRepo.manager, actor, target))) {
      this.logger.log(
        `[NICKNAME] refused workspace=${workspaceId} actor=${actor.slice(0, 8)}: a block stands with the target`
      );
      throw new ForbiddenException({
        statusCode: 403,
        code: 'USER_BLOCKED',
        message: 'This person cannot be named by you',
      });
    }

    const rows = await this.writeNickname(workspaceId, actor, target, normalized.value, {
      // A moderator's write replaces the version a report may name: those reports are handled.
      reviewReportsOnReplaced: moderating,
      // A moderator's CLEAR of another member's name is an act its co-moderators read (owner,
      // 2026-12-06); a member clearing their own name, and a set, are not moderation acts.
      journal:
        moderating && actor !== target && normalized.value === null
          ? {
              act: 'nickname_cleared',
              capacity: 'community',
              communityId: workspaceId,
              actorId: actor,
              target: { kind: 'user', id: target },
            }
          : undefined,
    });
    if (!rows?.[0]) {
      // The target left between the read above and this write: the membership is gone, and the
      // nickname with it.
      throw new NotFoundException({
        statusCode: 404,
        code: NICKNAME_TARGET_NOT_MEMBER,
        message: 'Not a member of this community',
      });
    }
    const entry = toEntry(rows[0]);
    this.logger.log(
      `[NICKNAME] workspace=${workspaceId} target=${target.slice(0, 8)} ${entry.nickname === null ? 'cleared' : 'set'} by=${actor.slice(0, 8)}`
    );

    await this.announce(workspaceId, entry);
    return entry;
  }

  /**
   * The nickname UPDATE of one member row, alone or with the review of the reports naming the version
   * it replaces: ONE transaction, the row locked first, so a report filed on the version while the
   * write waits is judged against the version the write really replaced. Written as a COLUMN UPDATE
   * keyed by the row (the rule of every membership write). Returns the written rows (none: the
   * target left).
   */
  private async writeNickname(
    workspaceId: string,
    actor: string,
    target: string,
    value: string | null,
    opts: {
      reviewReportsOnReplaced: boolean;
      onlyIfReported?: string;
      /**
       * The clear is an act its peers read, journaled in this write: the platform admin's (decision 13)
       * or a community moderator's (`community` capacity, read only by that community's moderators).
       */
      journal?: JournalEntry;
    }
  ): Promise<NicknameRow[] | null> {
    return this.memberRepo.manager.transaction(async (tx) => {
      const locked: { stands: boolean }[] = await tx.query(
        `SELECT ${nicknameStandsSql('m')} AS stands FROM channel_members m
          WHERE m."workspaceId" = $1 AND m."userId" = $2 FOR UPDATE OF m`,
        [workspaceId, target]
      );
      // The nickname shown when the write took the lock: a clear of nothing is no act to journal.
      const hadNickname = locked[0]?.stands === true;
      if (opts.onlyIfReported) {
        // THE CLEAR OF A REPORTED VERSION IS CONDITIONAL, decided UNDER THE ROW LOCK: the version the
        // report names must still be the one shown, and the report still pending. A replace that
        // committed while this waited has already reviewed it - the clear then does nothing, and
        // never empties the NEW nickname the report never named.
        const current: unknown[] = await tx.query(
          `SELECT 1 FROM content_reports r JOIN channel_members m ON ${nicknameReportMemberSql('r', 'm')}
            WHERE m."workspaceId" = $1 AND m."userId" = $2 AND r.id = $3::uuid AND r.status = 'pending'
              AND ${nicknameReportIsCurrentSql('r', 'm')}`,
          [workspaceId, target, opts.onlyIfReported]
        );
        if (current.length === 0) {
          await tx.query(
            `UPDATE content_reports
                SET status = 'reviewed', "reviewedBy" = $2, "reviewedAt" = now(), "carriedText" = NULL
              WHERE id = $1::uuid AND status = 'pending'`,
            [opts.onlyIfReported, actor]
          );
          return null;
        }
      }
      if (opts.reviewReportsOnReplaced) {
        await tx.query(
          `UPDATE content_reports r
              SET status = 'reviewed', "reviewedBy" = $3, "reviewedAt" = now(), "carriedText" = NULL
             FROM channel_members m
            WHERE m."workspaceId" = $1 AND m."userId" = $2
              AND r."contentType" = 'nickname' AND r.status = 'pending'
              AND ${nicknameReportVersionShownSql('r', 'm')}`,
          [workspaceId, target, actor]
        );
      }
      // THE TEXT A REPORT CARRIED LEAVES WITH THE VERSION IT DESCRIBES (migration 259): whatever
      // this write is - a replacement, or a member clearing their own name, which leaves the report
      // pending - the version about to be replaced is gone, and the reporter's copy of its text must
      // not outlive it in the row. Same lock, same transaction, before the version moves.
      await tx.query(
        `UPDATE content_reports r SET "carriedText" = NULL
           FROM channel_members m
          WHERE m."workspaceId" = $1 AND m."userId" = $2
            AND r."contentType" = 'nickname' AND r."carriedText" IS NOT NULL
            AND ${nicknameReportVersionShownSql('r', 'm')}`,
        [workspaceId, target]
      );
      const updated: NicknameRow[][] | NicknameRow[] = await tx.query(
        `UPDATE channel_members
            SET nickname = $3, "nicknameSetBy" = $4, "nicknameSetAt" = now(),
                "nicknameRev" = "nicknameRev" + 1
          WHERE "workspaceId" = $1 AND "userId" = $2
          RETURNING id::text, "userId", nickname, "nicknameSetBy", "nicknameSetAt", "nicknameRev"`,
        [workspaceId, target, value, actor]
      );
      // node-postgres answers an UPDATE ... RETURNING through TypeORM as [rows, count].
      const written = (Array.isArray(updated[0]) ? updated[0] : updated) as NicknameRow[];
      // Journaled only when the write really cleared a name: the target may have left between the
      // caller's read and this lock (no row updated), or have no nickname left to clear.
      if (opts.journal && written.length > 0 && hadNickname) {
        await journalModerationAct(tx, opts.journal);
      } else if (opts.journal) {
        this.logger.log(
          `[NICKNAME] workspace=${workspaceId} target=${target.slice(0, 8)}: nothing cleared (rows=${written.length} hadNickname=${hadNickname}) - not journaled`
        );
      }
      return written;
    });
  }

  /** Whether the platform has muted `userId` (`user_moderation`, the one store of the sanction). */
  private async isMuted(userId: string): Promise<boolean> {
    const rows: { isMuted: boolean }[] = await this.memberRepo.query(
      `SELECT "isMuted" FROM user_moderation WHERE "userId" = $1 LIMIT 1`,
      [userId]
    );
    return rows[0]?.isMuted === true;
  }

  /**
   * The PENDING nickname reports of this community, for its moderators (owner, 2026-11-15, decision 6):
   * the reports whose member row belongs to this workspace, with the reported version's text while it
   * is still the one shown. A member who does not moderate here is refused; the reporter is never
   * served. Oldest first.
   */
  async listReports(workspaceId: string, viewerId: string): Promise<ReportedNickname[]> {
    await this.moderatorOrRefuse(workspaceId, viewerId);
    const rows: {
      reportId: string;
      userId: string;
      nickname: string | null;
      textSource: 'server' | 'reporter' | null;
      setBy: string | null;
      reason: string;
      details: string | null;
      createdAt: Date | string;
    }[] = await this.memberRepo.query(
      `SELECT r.id::text AS "reportId", m."userId",
              CASE WHEN ${nicknameReportIsCurrentSql('r', 'm')}
                   THEN COALESCE(m.nickname, r."carriedText") END AS nickname,
              CASE WHEN ${nicknameReportIsCurrentSql('r', 'm')}
                   THEN CASE WHEN m.nickname IS NOT NULL THEN 'server'
                             WHEN r."carriedText" IS NOT NULL THEN 'reporter' END END AS "textSource",
              m."nicknameSetBy" AS "setBy", r.reason, r.details, r."createdAt"
         FROM content_reports r
         JOIN channel_members m ON ${nicknameReportMemberSql('r', 'm')}
        WHERE r."contentType" = 'nickname' AND r.status = 'pending' AND m."workspaceId" = $1
          AND ${notOwnNicknameCaseSql('m', '$2')}
        ORDER BY r."createdAt" ASC
        LIMIT 100`,
      [workspaceId, viewerId.trim().toLowerCase()]
    );
    return rows.map((r) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() }));
  }

  /**
   * A community moderator dismisses a pending nickname report of THIS community: it was no insult.
   * 404 `NICKNAME_REPORT_NOT_FOUND` for a report of another community, handled already, or absent -
   * one answer, so the route is no probe of another community's queue.
   */
  async dismissReport(workspaceId: string, viewerId: string, reportId: string): Promise<void> {
    const actor = viewerId.trim().toLowerCase();
    await this.moderatorOrRefuse(workspaceId, actor);
    const done: [unknown[], number] | unknown[] = await this.memberRepo.query(
      `UPDATE content_reports r
          SET status = 'dismissed', "reviewedBy" = $3, "reviewedAt" = now(), "carriedText" = NULL
         FROM channel_members m
        WHERE r.id = $2::uuid AND r."contentType" = 'nickname' AND r.status = 'pending'
          AND ${nicknameReportMemberSql('r', 'm')} AND m."workspaceId" = $1
          AND ${notOwnNicknameCaseSql('m', '$3')}
        RETURNING r.id`,
      [workspaceId, reportId.toLowerCase(), actor]
    );
    const rows = (Array.isArray(done[0]) ? done[0] : done) as unknown[];
    if (rows.length === 0) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'NICKNAME_REPORT_NOT_FOUND',
        message: 'No such pending nickname report in this community',
      });
    }
    this.logger.log(
      `[NICKNAME] report=${reportId.slice(0, 8)} dismissed workspace=${workspaceId} by=${actor.slice(0, 8)}`
    );
  }

  /**
   * The PLATFORM ADMIN clears a reported nickname from the reports queue (recourse, owner 2026-11-15,
   * decision 6): the version the report names is emptied if it is still the one shown, and the pending
   * reports on it are reviewed - one act, the same write a community moderator's clear makes. A
   * version already changed or cleared leaves nothing to clear: the report is simply reviewed.
   * 404 `NICKNAME_REPORT_NOT_FOUND` for a report that is no pending nickname report.
   */
  async clearReported(reportId: string, adminId: string): Promise<{ cleared: boolean }> {
    const admin = adminId.trim().toLowerCase();
    const found: { workspaceId: string; userId: string }[] = await this.memberRepo.query(
      `SELECT m."workspaceId"::text AS "workspaceId", m."userId"
         FROM content_reports r
         JOIN channel_members m ON ${nicknameReportMemberSql('r', 'm')}
        WHERE r.id = $1::uuid AND r."contentType" = 'nickname' AND r.status = 'pending'`,
      [reportId.toLowerCase()]
    );
    if (!found[0]) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'NICKNAME_REPORT_NOT_FOUND',
        message: 'No such pending nickname report',
      });
    }
    const { workspaceId, userId } = found[0];
    // The clear is conditional on the version still being the reported one and the report still
    // pending, decided under the member row's lock (`writeNickname`): `null` is "nothing to clear",
    // the report reviewed in the same transaction.
    const rows = await this.writeNickname(workspaceId, admin, userId, null, {
      reviewReportsOnReplaced: true,
      onlyIfReported: reportId.toLowerCase(),
      journal: {
        act: 'nickname_cleared',
        capacity: 'platform',
        actorId: admin,
        target: { kind: 'user', id: userId },
      },
    });
    if (!rows) {
      this.logger.log(
        `[NICKNAME] report=${reportId.slice(0, 8)} reviewed by admin=${admin.slice(0, 8)}: its version was already gone`
      );
      return { cleared: false };
    }
    if (rows[0]) await this.announce(workspaceId, toEntry(rows[0]));
    this.logger.log(
      `[NICKNAME] workspace=${workspaceId} target=${userId.slice(0, 8)} cleared from the queue by admin=${admin.slice(0, 8)}`
    );
    return { cleared: true };
  }

  /** `workspace.updated` to the community's members, carrying one nickname state (see `set`). */
  private async announce(workspaceId: string, entry: CommunityNicknameEntry): Promise<void> {
    const audience = (
      await this.memberRepo.find({ where: { workspaceId }, select: { userId: true } })
    ).map((m) => m.userId);
    await this.redis.publishChannelEvent(
      'workspace.updated',
      { workspaceId, nickname: entry },
      audience
    );
  }

  /** Refuses (403) unless `userId` is a member of the community holding its moderation grant. */
  private async moderatorOrRefuse(workspaceId: string, userId: string): Promise<ChannelMember> {
    const member = await this.memberOrRefuse(workspaceId, userId);
    if (!(await memberCanModerate(this.roleRepo, member))) {
      this.logger.warn(
        `[NICKNAME] reports refused workspace=${workspaceId} user=${userId.slice(0, 8)}: no moderation grant`
      );
      throw new ForbiddenException({
        statusCode: 403,
        code: NICKNAME_REQUIRES_MODERATION,
        message: 'Only a moderator reads the reported nicknames',
      });
    }
    return member;
  }

  private async memberOrRefuse(workspaceId: string, userId: string): Promise<ChannelMember> {
    const member = await this.memberRepo.findOne({
      where: { workspaceId, userId: userId.trim().toLowerCase() },
    });
    if (!member) {
      this.logger.warn(
        `[NICKNAME] refused workspace=${workspaceId} user=${userId.slice(0, 8)}: not a member`
      );
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );
    }
    return member;
  }
}

function toEntry(row: NicknameRow): CommunityNicknameEntry {
  const at = row.nicknameSetAt ? new Date(row.nicknameSetAt).getTime() : 0;
  return {
    userId: row.userId,
    nickname: row.nickname,
    setBy: row.nicknameSetBy ?? '',
    at,
    rev: Number(row.nicknameRev ?? 0),
    memberId: row.id,
    reportSubject: nicknameReportSubject(row.id, at),
  };
}
