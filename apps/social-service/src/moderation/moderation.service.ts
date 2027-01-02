import { refusalBody } from '../common/refusal-body';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { isBlockedBetween } from '../common/user-blocks';
import { liveChatWithheldFromViewerSql, liveVisibleToViewerSql } from '../spaces/reader-spaces';
import {
  bdeModerationReadsPostSql,
  bdeModeratesUserSql,
  reportInBdeScopeSql,
} from '../spaces/bde-moderation';
import type { StoredComment as RemovableComment } from '../posts/comment-identity';
import { idsOfRows, planCommentRemoval, rowsReleasedBy } from '../posts/comment-removal';
import { forgetCommentNotices, writeComments } from '../posts/comment-write';
import { hideAfterReports } from '../posts/comment-auto-hide';
import { commentMediaIds } from '../posts/post-media-retention.service';
import { applyMediaRetentionClass } from '../internal/media-retention-class';
import { HttpService } from '@nestjs/axios';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Not, QueryFailedError, Repository } from 'typeorm';
import { DELETED_ACCOUNT } from '../internal/account-erasure';
import type { LiveChatReportedLine } from '../lives/entities/live-chat-reported-line.entity';
import { openLiveChatLine } from '../lives/live-chat-seal';
import {
  openLiveKeyOr503,
  storedLiveKeyColumns,
  type StoredLiveKey,
} from '../lives/live-key-at-rest';
import {
  type ReportedLineIntegrity,
  signReportedLine,
  signingKey,
  verifyReportedLine,
} from '../lives/live-report-signature';
import { standingsOf, type LiveStanding } from '../lives/live-strikes';
import { short } from '../lives/live-log';
import {
  LIVE_CHAT_REPORT_MAX_KEEP_MS,
  LIVE_CHAT_REPORT_TEXT_MAX_BYTES,
} from '../lives/live.constants';
import { ContentReport, type ReportContentType } from './entities/content-report.entity';
import {
  nicknameStandsSql,
  normalizeNickname,
  parseNicknameReportSubject,
} from '../channels/community-nicknames';
import { UserModeration } from './entities/user-moderation.entity';
import { sanitizeLog } from '../common/log.utils';
import {
  commentNotFoundBody,
  moderationRecordNotFoundBody,
  reportNotFoundBody,
} from '../common/refusal-codes';
import { dropRepublicationsOf, lockPostRow } from '../posts/republication-sql';
import { readPostOpenVerdict, type OpenablePost } from '../posts/post-openable';
import { commentShownDespiteBlocks, type StoredComment } from '../posts/comment-page';
import {
  journalModerationAct,
  readJournal,
  staffCapacity,
  type JournalRow,
} from './moderation-journal';
import { composeActReason } from './moderation-notice';

/** The `posts` columns `readPostOpenVerdict` reads, from a row aliased `p`. */
const OPENABLE_POST_COLUMNS = `p.id, p."authorId", p."associationId", p.anonymous,
  p."hiddenByModeration", p."scheduledAt", p.kind, p."expiresAt"`;

/**
 * Who is reading a moderation list. REQUIRED, never defaulted: a missing scope used to read as the
 * platform admin's, which fails open (review of #2953) - every caller now says who asks.
 */
export interface ModerationScope {
  userId: string;
  isGlobalAdmin: boolean;
}

/** Number of distinct pending reports on the same content that triggers automatic hiding. */
export const AUTO_HIDE_THRESHOLD = 5;

export interface CreateReportData {
  reporterId: string;
  contentType: ReportContentType;
  contentId: string;
  reason: string;
  details?: string;
  /** `live_chat` only: the live the line was read on, checked against the message's own. */
  liveId?: string;
  /** `live_chat` only: the line's plaintext as the reporter's client opened it. */
  message?: string;
  /** `nickname` only: the nickname text as the reporter's device read it (the reporter's word). */
  carriedText?: string;
}

/**
 * A report as it is stored: what the reporter said, plus WHO IT IS ABOUT, which is never theirs to
 * say. `reportedUserId` is the account a moderator's mute acts on from the queue, so it is read from
 * the content by the server, for every type: a comment's writer, a personal post's author (an
 * anonymous one included - the queue is the moderators'), a live's broadcaster, a chat line's
 * author, a nickname's setter, and the reported account itself for `user`. Null where the content
 * names no person: an association's post, whose writer is not the moderators' to read here.
 */
type FiledReport = CreateReportData & { reportedUserId: string | null };

/**
 * What the REPORTER is answered: that the report exists. Never the stored row - it carries
 * `reportedUserId`, the real account behind content the reporter may have been shown anonymously.
 */
export type ReportReceipt = Pick<
  ContentReport,
  'id' | 'contentType' | 'contentId' | 'status' | 'createdAt'
>;

/** The receipt of a stored report ({@link ReportReceipt}). */
export function receiptOf(report: ContentReport): ReportReceipt {
  return {
    id: report.id,
    contentType: report.contentType,
    contentId: report.contentId,
    status: report.status,
    createdAt: report.createdAt,
  };
}

/** The unique index that holds one report per reporter per thing (migration 099). */
const REPORT_UNIQUE_INDEX = 'content_reports_reporter_content_uniq';

/** A save refused by {@link REPORT_UNIQUE_INDEX}: a concurrent duplicate, classified at the throw. */
function isDuplicateReport(e: unknown): boolean {
  if (!(e instanceof QueryFailedError)) return false;
  const err = e.driverError as { code?: string; constraint?: string };
  return err.code === '23505' && err.constraint === REPORT_UNIQUE_INDEX;
}

/** A uuid, any case. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A reported live as the moderation queue shows it ({@link ModerationService.listAllReports}). */
export interface LiveReportState {
  state: 'open' | 'ended' | 'cut' | 'gone';
  broadcasterId: string | null;
  broadcasterName: string | null;
  associationId: string | null;
  startedAt: Date | null;
  endedAt: Date | null;
  endReason: string | null;
  /** The cut's reason code, when staff cut it. */
  cutReason: string | null;
  /** How many of the broadcaster's lives staff cut ON RECORD (the rolling 90 days), this one included. */
  broadcasterCuts: number;
  /**
   * The broadcaster's place on the strike ladder (WP-L8b): the suspension running, a withdrawal
   * staff made, or one now due (`withdrawalDue`: the decision is the moderator's).
   */
  broadcasterStanding: LiveStanding | null;
}

/** A moment cut to its day (UTC midnight): the precision a bureau reads of a reported line. */
function toDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/** A reported live chat LINE as the moderation queue shows it (WP-L8b), while it is kept. */
export interface LiveChatLineState {
  liveId: string;
  messageId: string;
  seq: number;
  /** The author; the erased tombstone once their account was erased (the line stays, owner 2026-10-20). */
  authorId: string;
  authorName: string | null;
  /** The plaintext AS REPORTED by the report's reporter, checked by the server against the sealed line. */
  text: string;
  messageCreatedAt: Date;
  keptAt: Date;
  /** When the 90-day bound erases it, handled or not. */
  keptUntil: Date;
  integrity: ReportedLineIntegrity;
}

/** Bound of the once-per-(reporter, message) mismatch log set. */
const MISMATCH_LOG_CAP = 1000;

/** Handles content reports and user mute/unmute moderation actions. */
/**
 * Serialises every change of one person's mute (a mute AND an unmute) on a lock that always exists:
 * a user with no `user_moderation` row has no row to `FOR UPDATE`. Held to the end of the
 * transaction.
 */
async function lockMuteState(m: EntityManager, userId: string): Promise<void> {
  await m.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`mute:${userId}`]);
}

@Injectable()
export class ModerationService {
  private readonly logger = new Logger(ModerationService.name);

  /**
   * (reporter, message) pairs whose chat-line mismatch was already logged at warn. The refusal rolls
   * its transaction back, so no durable row can say "already told"; this process-local set is
   * bounded by clearing at MISMATCH_LOG_CAP, never by a timer. After a restart or a clear the next
   * attempt warns once more, which costs one line.
   */
  private readonly loggedMismatches = new Set<string>();

  constructor(
    @InjectRepository(ContentReport)
    private readonly reportRepo: Repository<ContentReport>,
    @InjectRepository(UserModeration)
    private readonly muteRepo: Repository<UserModeration>,
    /** For the media service: a moderated comment's media are released (`deleteCommentById`). */
    private readonly http: HttpService
  ) {}

  // ── Content reports ───────────────────────────────────────────────────────

  /**
   * Creates a new content report. A user reports a given piece of content ONCE, whatever becomes of
   * that report: the duplicate check deliberately ignores `status`. It used to look at `pending`
   * only, which meant a dismissal re-opened the door - and a dismissal is an answer, not an
   * invitation to file the same accusation again.
   *
   * If the number of pending reports for a post reaches AUTO_HIDE_THRESHOLD, the post is
   * automatically hidden from public feeds until a moderator reviews it.
   *
   * The refusal is a 409 carrying a `code`, never a sentence: the client has to tell "already
   * reported" from a real failure, and a distinction carried in prose is a distinction exactly one
   * call site will make. It read `message.includes('already')` until 2026-08-27.
   */
  async createReport(data: CreateReportData): Promise<ContentReport> {
    if (data.carriedText !== undefined && data.contentType !== 'nickname') {
      // Only a nickname report carries a text: any other type naming one (a live chat line included,
      // which has its own checked `message`) is a client that does not know the contract, refused
      // BEFORE any type's own path so none can store it.
      this.logger.warn(
        `[REPORT] REFUSED reporter=${data.reporterId.slice(0, 8)}: carriedText on a ${data.contentType} report (400 REPORT_CARRIED_TEXT_NOT_ALLOWED)`
      );
      throw new BadRequestException(
        refusalBody(
          400,
          'REPORT_CARRIED_TEXT_NOT_ALLOWED',
          'Only a nickname report carries the reported text.'
        )
      );
    }
    if (data.contentType === 'live_chat') return this.createChatLineReport(data);
    // Who the report is about ({@link FiledReport}): set by the branch of its type, from the content.
    let reportedUserId: string | null = null;
    if (data.contentType === 'live') {
      // The broadcaster is read from the live, never taken from the client: it is who a moderator's
      // cut and mute act on.
      // The id in lower case, as the cut matches it, so one live is one subject for the dedup.
      const live = await this.reportableLive(
        this.reportRepo.manager,
        data.reporterId,
        data.contentId
      );
      data = { ...data, contentId: data.contentId.toLowerCase() };
      reportedUserId = live.broadcasterId;
    }
    if (data.contentType === 'post') {
      // Stored in the form the post's own id is compared in (`posts.id::text`, lowercase), as a
      // live's and a nickname's are: a report is matched to its post by text.
      data = { ...data, contentId: data.contentId.toLowerCase() };
      // The author is read from the post, never taken from the client.
      reportedUserId = await this.assertReportablePost(data.reporterId, data.contentId);
    }
    if (data.contentType === 'user') {
      // ONE'S OWN ACCOUNT IS NOT A SUBJECT. The one conversation where the only other person is the
      // reporter is "Mes notes" (a conversation with oneself, 2026-11-22), and no screen offers a report
      // there; a report naming its own reporter would only put a self-mute in a moderator's queue.
      if (data.contentId.trim().toLowerCase() === data.reporterId.trim().toLowerCase()) {
        this.logger.warn(
          `[REPORT] REFUSED reporter=${data.reporterId.slice(0, 8)} reported their own account (400 REPORT_SELF)`
        );
        throw new BadRequestException(
          refusalBody(400, 'REPORT_SELF', 'You cannot report your own account.')
        );
      }
      // A report on a person is about that person: the subject, not a second id a client names.
      reportedUserId = data.contentId;
    }
    if (data.contentType === 'nickname') {
      // ONE TRANSACTION, the member row locked FOR SHARE first: the version check and the insert
      // cannot straddle a nickname write (which holds the row FOR UPDATE and clears the carried text
      // of the version it replaces), so a carried text never outlives its version in the row. The
      // lock order is the write's: the member row, then the reports.
      const carriedText = this.normalizedCarriedText(data);
      const filed = await this.reportRepo.manager.transaction(async (tx) => {
        // The setter is read from the membership row, never taken from the client: it is who a mute
        // that follows the report acts on.
        const setBy = await this.assertReportableNickname(tx, data.reporterId, data.contentId);
        return this.insertReport(tx.getRepository(ContentReport), {
          ...data,
          contentId: data.contentId.toLowerCase(),
          carriedText,
          reportedUserId: setBy,
        });
      });
      return filed;
    }
    if (data.contentType === 'comment') {
      // The writer is read from the stored comment, never taken from the client: an anonymous
      // comment is served WITHOUT its account, so the reporter cannot name it - and the mute that
      // follows a report needs it. It is held for moderators and never served to anyone else.
      const reportable = await this.assertReportableComment(data.reporterId, data.contentId);
      reportedUserId = reportable.writerId;
      return this.fileCommentReport(data, reportedUserId, reportable.postId);
    }
    const saved = await this.insertReport(this.reportRepo, { ...data, reportedUserId });

    // Auto-hide posts that accumulate too many pending reports.
    if (data.contentType === 'post') {
      const pendingCount = await this.reportRepo.count({
        where: { contentId: data.contentId, status: 'pending' },
      });
      if (pendingCount >= AUTO_HIDE_THRESHOLD) {
        const dropped = await this.reportRepo.manager.transaction(async (manager) => {
          // THE POST'S LOCK FIRST (`FOR UPDATE`): a republication holds only `FOR KEY SHARE`, which a
          // plain UPDATE never waits for. Waiting here makes the delete below see its row.
          await lockPostRow(manager, data.contentId);
          await manager.query(`UPDATE posts SET "hiddenByModeration" = true WHERE id = $1`, [
            data.contentId,
          ]);
          // D38: a hidden post loses every republication and pending repost proposal.
          return dropRepublicationsOf(manager, data.contentId);
        });
        this.logger.log(
          `Post ${sanitizeLog(data.contentId)} auto-hidden after ${pendingCount} pending reports ` +
            `(${dropped.republications} republication(s), ${dropped.proposals} pending proposal(s) removed)`
        );
      }
    }

    return saved;
  }

  /**
   * Files a comment's report and, when it is the one that reaches `AUTO_HIDE_THRESHOLD` pending
   * reports, hides the comment in the SAME transaction (owner, 2026-11-15, decision 17): the count and
   * the mark are one commit, taken under the post's lock, so no reader sees five reports and a shown comment. The mark is written by
   * `writeComments` under the post's lock, so it cannot lose or resurrect a concurrent reply, and
   * `hideAfterReports` never overwrites a hide already there. Nothing is told to anyone: no one acted.
   */
  private async fileCommentReport(
    data: CreateReportData,
    reportedUserId: string | null,
    postId: string
  ): Promise<ContentReport> {
    return this.reportRepo.manager.transaction(async (tx) => {
      const repo = tx.getRepository(ContentReport);
      // THE POST'S LOCK FIRST, then the report and the count: reports of one comment are serialised
      // on it, so the report that makes the fifth always counts the four before it - two reports at
      // four pending cannot each count four and leave the comment shown (lead's review of #4300).
      await tx.query(`SELECT 1 FROM posts WHERE id = $1 FOR UPDATE`, [postId]);
      const saved = await this.insertReport(repo, { ...data, reportedUserId });
      const pendingCount = await repo.count({
        where: { contentType: 'comment', contentId: data.contentId, status: 'pending' },
      });
      if (pendingCount >= AUTO_HIDE_THRESHOLD) {
        const hid = await writeComments(tx, postId, (comments) => {
          const next = hideAfterReports(comments, data.contentId, new Date().toISOString());
          return { next, result: next !== undefined };
        });
        this.logger.log(
          `[AUTOHIDE] comment ${sanitizeLog(data.contentId).slice(0, 12)} of post ${postId.slice(0, 8)}: ${pendingCount} pending reports, ${hid ? 'hidden' : 'already hidden or gone'}`
        );
      }
      return saved;
    });
  }

  /**
   * A POST IS REPORTED BY THOSE WHO MAY OPEN IT - the read's own gate (`readPostOpenVerdict`, which
   * `PostsService.getById` goes through): its audience, no block with a personal post's author, not
   * hidden, not scheduled later, not an expired reel. Five reports hide a post (AUTO_HIDE_THRESHOLD),
   * so a report by someone who was never shown it would be a way to hide what one cannot read.
   * Every refusal is the same 404 `CONTENT_NOT_FOUND`, a hidden post's included: the route is no
   * oracle for a post the reporter could not open. A lives' twin is `reportableLive`.
   *
   * @returns the author of a personal post, read in the same row, for the report's
   *   `reportedUserId`; `null` for a post in an association's name ({@link FiledReport}).
   */
  private async assertReportablePost(reporterId: string, postId: string): Promise<string | null> {
    if (!UUID_RE.test(postId)) throw this.unreportable('post', postId, reporterId, 'not a post id');
    const rows: OpenablePost[] = await this.reportRepo.manager.query(
      `SELECT ${OPENABLE_POST_COLUMNS} FROM posts p WHERE p.id = $1`,
      [postId]
    );
    if (!rows[0]) throw this.unreportable('post', postId, reporterId, 'no such post');
    await this.assertOpenableBy(rows[0], reporterId, 'post', postId);
    return rows[0].associationId ? null : rows[0].authorId || null;
  }

  /**
   * A COMMENT IS REPORTED BY THOSE WHO ARE SHOWN IT: its post opens to them (`assertReportablePost`'s
   * gate) and the read does not drop it for a block with its writer (`commentShownDespiteBlocks`,
   * the rule every comment read applies). Same 404 `CONTENT_NOT_FOUND` otherwise.
   *
   * @returns the real account that wrote it, or `null` when it has none (erased) - read in the same
   *   scan, for the report's `reportedUserId` - and the post it sits under, for the auto-hide.
   */
  private async assertReportableComment(
    reporterId: string,
    commentId: string
  ): Promise<{ writerId: string | null; postId: string }> {
    const rows: (OpenablePost & { comment: StoredComment })[] = await this.reportRepo.manager.query(
      `SELECT ${OPENABLE_POST_COLUMNS}, elem AS comment
           FROM posts p, jsonb_array_elements(COALESCE(p.comments, '[]'::jsonb)) elem
          WHERE elem->>'id' = $1
          LIMIT 1`,
      [commentId]
    );
    const row = rows[0];
    if (!row) throw this.unreportable('comment', commentId, reporterId, 'no such comment');
    const blockedIds = await this.assertOpenableBy(row, reporterId, 'comment', commentId);
    if (!commentShownDespiteBlocks(row.comment, new Set(blockedIds))) {
      throw this.unreportable('comment', commentId, reporterId, 'a block with its writer');
    }
    return { writerId: row.comment.userId || null, postId: row.id };
  }

  /**
   * A COMMUNITY NICKNAME IS REPORTED BY A MEMBER OF THAT COMMUNITY, and only the version that is still
   * shown: the subject names the member row AND the instant it was set (`nicknameReportSubject`), so
   * a nickname changed or cleared since the reporter read it is not reportable - the insult the
   * report would describe is gone - and the next one set on the same person is a new subject. Every
   * refusal is the 404 `CONTENT_NOT_FOUND` of a post, so the route is no oracle for a community the
   * reporter is not in.
   *
   * @returns the account that set it, the report's `reportedUserId`.
   */
  private async assertReportableNickname(
    manager: { query(sql: string, params?: unknown[]): Promise<any> },
    reporterId: string,
    subject: string
  ): Promise<string> {
    const parsed = parseNicknameReportSubject(subject);
    if (!parsed) throw this.unreportable('nickname', subject, reporterId, 'not a nickname subject');
    // FOR SHARE OF m: held to the end of the caller's transaction, against a nickname write's FOR UPDATE.
    const rows: { setBy: string | null }[] = await manager.query(
      `SELECT m."nicknameSetBy" AS "setBy"
         FROM channel_members m
        WHERE m.id = $1
          AND ${nicknameStandsSql('m')}
          AND floor(extract(epoch FROM m."nicknameSetAt") * 1000) = $2
          AND EXISTS (SELECT 1 FROM channel_members r
                       WHERE r."workspaceId" = m."workspaceId" AND r."userId" = $3)
        FOR SHARE OF m`,
      [parsed.memberRowId, parsed.setAtMs, reporterId.trim().toLowerCase()]
    );
    if (!rows[0]?.setBy) {
      throw this.unreportable('nickname', subject, reporterId, 'not shown to this reporter');
    }
    return rows[0].setBy;
  }

  /**
   * The text a nickname report carries, in the form the server's rule keeps a nickname in (NFKC,
   * control and format characters dropped, trimmed), or null when none was sent or it is empty once
   * normalized. A text the rule refuses (too long) is a 400: the device sends what it shows, which
   * is already normalized, so this is a client that did not run the rule.
   */
  private normalizedCarriedText(data: CreateReportData): string | null {
    if (data.carriedText === undefined) return null;
    const normalized = normalizeNickname(data.carriedText);
    if (normalized.ok === false) {
      this.logger.warn(
        `[REPORT] REFUSED reporter=${data.reporterId.slice(0, 8)}: carried nickname text refused (${normalized.code})`
      );
      throw new BadRequestException(
        refusalBody(400, normalized.code, 'The carried nickname text is not a valid nickname.')
      );
    }
    this.logger.debug(
      `[REPORT] reporter=${data.reporterId.slice(0, 8)} carries a nickname text (${normalized.value === null ? 'empty' : 'kept'})`
    );
    return normalized.value;
  }

  /** `readPostOpenVerdict` for a reporter, refused as {@link unreportable}. Returns their blocks. */
  private async assertOpenableBy(
    post: OpenablePost,
    reporterId: string,
    contentType: 'post' | 'comment',
    contentId: string
  ): Promise<string[]> {
    const verdict = await readPostOpenVerdict(
      this.reportRepo.manager,
      post,
      // A post opened by its link is reported like one opened from the feed (linkDoor).
      { viewerId: reporterId, linkDoor: true },
      // A comment is reported by who may READ it.
      contentType === 'comment' ? 'COMMENT' : 'READ_OR_REACT'
    );
    if (verdict.refusal !== null)
      throw this.unreportable(contentType, contentId, reporterId, verdict.why);
    return verdict.blockedIds;
  }

  /** The one refusal a post or comment report meets, logged with its reason, answered without it. */
  private unreportable(
    contentType: 'post' | 'comment' | 'nickname',
    contentId: string,
    reporterId: string,
    why: string
  ): NotFoundException {
    this.logger.debug(
      `[REPORT] ${contentType} ${sanitizeLog(contentId)} not reportable by ${short(reporterId)}: ${why}`
    );
    return new NotFoundException(refusalBody(404, 'CONTENT_NOT_FOUND', 'Content not found'));
  }

  /**
   * Files one report, ONCE per reporter per subject whatever became of an earlier one (409
   * `ALREADY_REPORTED`, the dedup every content type shares). `repo` is the report store, or its
   * view inside the caller's transaction (a chat line's report and its kept line commit together).
   * The read answers the ordinary repeat; the unique index `content_reports_reporter_content_uniq`
   * (migration 099) answers two requests that both passed it, mapped to the same 409.
   */
  private async insertReport(
    repo: Repository<ContentReport>,
    data: FiledReport
  ): Promise<ContentReport> {
    const existing = await repo.findOne({
      where: {
        reporterId: data.reporterId,
        contentId: data.contentId,
      },
    });
    if (existing) {
      this.logger.log(
        `Duplicate report refused: reporter=${short(data.reporterId)} content=${sanitizeLog(data.contentId)} existingStatus=${existing.status}`
      );
      throw new ConflictException(
        refusalBody(409, 'ALREADY_REPORTED', 'You have already reported this content')
      );
    }
    const report = repo.create({
      reporterId: data.reporterId,
      contentType: data.contentType,
      contentId: data.contentId,
      reason: data.reason,
      details: data.details ?? null,
      reportedUserId: data.reportedUserId,
      carriedText: data.carriedText ?? null,
    });
    try {
      return await repo.save(report);
    } catch (e) {
      if (isDuplicateReport(e)) {
        this.logger.log(
          `Duplicate report refused by the index: reporter=${short(data.reporterId)} content=${sanitizeLog(data.contentId)}`
        );
        throw new ConflictException(
          refusalBody(409, 'ALREADY_REPORTED', 'You have already reported this content')
        );
      }
      throw e;
    }
  }

  /**
   * A LIVE IS REPORTED BY THOSE WHO CAN SEE IT (WP-L8, D6): the live's row must exist (open, or ended
   * and not yet purged) and be visible to the reporter by the rule of a post
   * (`liveVisibleToViewerSql`), with no block between them - otherwise 404 `LIVE_NOT_FOUND`, the
   * live API's own answer, so the report route is no oracle for a live the reporter could not watch.
   * A viewer the broadcaster removed from that live (`live_removed_viewers`) may still report THE
   * LIVE itself - what they watched before the removal is theirs to report - so this does not refuse
   * them; the chat-line path refuses only a line written AFTER their `removedAt`.
   * A live ended and purged has nothing left to review (no replay, L3): report the person instead.
   * Returns the broadcaster (stored as the report's `reportedUserId`) and the live key AS STORED
   * (sealed, migration 110), which a chat line's report opens through `openLiveKey` alone to check the
   * reporter's plaintext. `FOR SHARE` when `lock`: the live's row then cannot be purged, nor a chat
   * line of it hidden, before the caller's transaction commits.
   */
  private async reportableLive(
    manager: EntityManager,
    reporterId: string,
    liveId: string,
    lock = false
  ): Promise<{
    broadcasterId: string;
    associationId: string | null;
    storedKey: StoredLiveKey;
    chatWithheld: boolean;
  }> {
    const refuse = (why: string): NotFoundException => {
      this.logger.debug(
        `[REPORT] live ${sanitizeLog(liveId)} not reportable by ${sanitizeLog(reporterId)}: ${why}`
      );
      return new NotFoundException(refusalBody(404, 'LIVE_NOT_FOUND'));
    };
    if (!UUID_RE.test(liveId)) throw refuse('not a live id');
    const rows: (StoredLiveKey & {
      broadcasterId: string;
      associationId: string | null;
      visible: boolean;
      chatWithheld: boolean;
    })[] = await manager.query(
      `SELECT "broadcasterId", "associationId"::text, ${storedLiveKeyColumns()},
              ${liveVisibleToViewerSql('lives', '$2')} AS visible,
              ${liveChatWithheldFromViewerSql('lives', '$2')} AS "chatWithheld"
         FROM lives WHERE id = $1${lock ? ' FOR SHARE' : ''}`,
      [liveId.toLowerCase(), reporterId]
    );
    const live = rows[0];
    if (!live) throw refuse('no such live');
    if (live.visible !== true) throw refuse('not visible to the reporter');
    if (await isBlockedBetween(manager, reporterId, live.broadcasterId)) {
      throw refuse('a block with the broadcaster');
    }
    return {
      broadcasterId: live.broadcasterId,
      associationId: live.associationId ?? null,
      chatWithheld: live.chatWithheld === true,
      storedKey: {
        liveKeyCiphertext: live.liveKeyCiphertext,
        liveKeyVersion: live.liveKeyVersion,
        liveKey: live.liveKey,
      },
    };
  }

  /** Warns the FIRST time a reporter's text mismatches a line, then drops repeats to debug. */
  private logMismatchOnce(reporterId: string, messageId: string, line: string): void {
    const key = `${reporterId}|${messageId}`;
    if (this.loggedMismatches.has(key)) {
      this.logger.debug(`${line} (repeat)`);
      return;
    }
    if (this.loggedMismatches.size >= MISMATCH_LOG_CAP) this.loggedMismatches.clear();
    this.loggedMismatches.add(key);
    this.logger.warn(line);
  }

  /**
   * REPORTS ONE LINE OF A LIVE'S CHAT (WP-L8b; owner, 2026-10-20: the line is KEPT for staff until
   * the report is handled, 90 days at most). `contentId` is the message's id, `message` its
   * PLAINTEXT as the reporter's client opened it, `liveId` optional (checked when given).
   *
   * ONE TRANSACTION: the live's row `FOR SHARE` (it can be neither purged nor have this line hidden
   * meanwhile - both take it `FOR UPDATE`), then the message `FOR SHARE` (an erasure deleting it waits
   * for this commit, then anonymises the kept line it then sees), then:
   *
   * 1. who may report it: who may report the live (visible, no block with the broadcaster), no
   *    block with the AUTHOR either way (a line they were never shown), and, for a viewer the
   *    broadcaster removed, a line written no later than that removal - else 404 `LIVE_NOT_FOUND`,
   *    as for a hidden line, a purged live or a message that never existed: no oracle;
   * 2. THE PLAINTEXT IS CHECKED, not trusted: the sealed line is opened with the live key the row
   *    still holds, and must equal `message` exactly - else 400 `LIVE_CHAT_REPORT_MISMATCH`, so a
   *    reporter cannot put words in an author's mouth. The key is NOT copied anywhere;
   * 3. the report row (the shared dedup: once per reporter per line), `reportedUserId` the author;
   * 4. the KEPT LINE (`live_chat_reported_lines`): the text, the SHA-256 of the sealed bytes, the
   *    message's place, and the server's two signatures (`live-report-signature.ts`).
   *
   * No auto-hide and no count acts on it: a person answers it. Refused 503
   * `LIVE_REPORT_SIGNING_UNAVAILABLE` before anything is read when the estate has no signing key.
   */
  private async createChatLineReport(data: CreateReportData): Promise<ContentReport> {
    const key = signingKey();
    if (!key) {
      this.logger.error(
        '[REPORT] a live chat line cannot be kept: LIVE_REPORT_SIGNING_KEY is unset or too short'
      );
      throw new ServiceUnavailableException(refusalBody(503, 'LIVE_REPORT_SIGNING_UNAVAILABLE'));
    }
    const text = data.message;
    if (
      typeof text !== 'string' ||
      text.length === 0 ||
      Buffer.byteLength(text, 'utf8') > LIVE_CHAT_REPORT_TEXT_MAX_BYTES
    ) {
      throw new BadRequestException(refusalBody(400, 'LIVE_CHAT_REPORT_MESSAGE_INVALID'));
    }
    const messageId = data.contentId.toLowerCase();
    const notFound = (why: string) => {
      this.logger.debug(
        `[REPORT] chat line ${sanitizeLog(messageId)} not reportable by ${sanitizeLog(data.reporterId)}: ${why}`
      );
      return new NotFoundException(refusalBody(404, 'LIVE_NOT_FOUND'));
    };
    if (!UUID_RE.test(messageId)) throw notFound('not a message id');

    const saved = await this.reportRepo.manager.transaction(async (tx) => {
      const owner: { liveId: string }[] = await tx.query(
        `SELECT "liveId"::text FROM live_chat_messages WHERE id = $1`,
        [messageId]
      );
      if (!owner[0]) throw notFound('no such message');
      const liveId = owner[0].liveId;
      if (data.liveId !== undefined && data.liveId.toLowerCase() !== liveId) {
        throw notFound('another live named');
      }
      const live = await this.reportableLive(tx, data.reporterId, liveId, true);
      // A named reader the chat is withheld from (owner, 2026-11-04) is served no line, so has none
      // to report: the same 404 as a hidden line.
      if (live.chatWithheld) throw notFound('the chat is withheld from the reporter');
      const rows: {
        seq: number;
        authorId: string;
        clientId: string;
        sealed: Buffer | null;
        createdAt: Date;
        afterRemoval: boolean;
      }[] = await tx.query(
        `SELECT m.seq, m."authorId", m."clientId"::text, m.sealed, m."createdAt",
                EXISTS (SELECT 1 FROM live_removed_viewers r
                         WHERE r."liveId" = m."liveId" AND r."viewerId" = $2
                           AND m."createdAt" > r."removedAt") AS "afterRemoval"
           FROM live_chat_messages m
          WHERE m.id = $1 FOR SHARE OF m`,
        [messageId, data.reporterId]
      );
      const line = rows[0];
      if (!line || line.sealed === null) throw notFound('gone or hidden');
      // A removed viewer saw every line written before their removal legitimately; one written
      // after it was never shown to them (the server refuses them the key from then on). Compared
      // in SQL, at the database's microsecond precision.
      if (line.afterRemoval === true) {
        throw notFound('written after the reporter was removed from the live');
      }
      if (await isBlockedBetween(tx, data.reporterId, line.authorId)) {
        throw notFound('a block with the author');
      }
      // An unreadable stored key is a 503 (logged at ERROR by `openLiveKey`), never a mismatch: the
      // reporter's text was not found false, it could not be checked.
      const opened = openLiveChatLine(
        openLiveKeyOr503(liveId, live.storedKey),
        liveId,
        line.clientId,
        line.authorId,
        line.sealed
      );
      if (opened !== text) {
        this.logMismatchOnce(
          data.reporterId,
          messageId,
          `[REPORT] chat line ${messageId} on ${liveId}: the reporter's text does not match the ` +
            `sealed line (${opened === null ? 'the line does not open' : 'another text'}) - refused`
        );
        throw new BadRequestException(refusalBody(400, 'LIVE_CHAT_REPORT_MISMATCH'));
      }
      const report = await this.insertReport(tx.getRepository(ContentReport), {
        ...data,
        contentId: messageId,
        reportedUserId: line.authorId,
      });
      // `keptAt` is SIGNED, so it is read before the insert rather than defaulted by it: the
      // database clock, to the millisecond a JavaScript Date carries, so what is signed is what is
      // stored and read back.
      const [{ keptAt }]: { keptAt: Date }[] = await tx.query(
        `SELECT date_trunc('milliseconds', now()) AS "keptAt"`
      );
      const content = {
        reportId: report.id,
        liveId,
        messageId,
        seq: line.seq,
        clientId: line.clientId,
        sealedSha256: createHash('sha256').update(line.sealed).digest('hex'),
        messageCreatedAt: line.createdAt,
        keptAt,
        text,
      };
      const signed = signReportedLine(key, content, {
        reportId: report.id,
        authorId: line.authorId,
        reporterId: data.reporterId,
      });
      await tx.query(
        `INSERT INTO live_chat_reported_lines ("reportId", "liveId", "messageId", seq, "authorId",
           "clientId", "sealedSha256", text, "messageCreatedAt", "keptAt", "keyId", signature,
           "authorSignature", "reporterSignature", "liveAssociationId", "liveBroadcasterId")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [
          report.id,
          liveId,
          messageId,
          line.seq,
          line.authorId,
          line.clientId,
          content.sealedSha256,
          Buffer.from(text, 'utf8'),
          line.createdAt,
          keptAt,
          signed.keyId,
          signed.signature,
          signed.authorSignature,
          signed.reporterSignature,
          // The live's owners, so the line names its regulator after the live's purge (194).
          live.associationId,
          live.broadcasterId,
        ]
      );
      return report;
    });
    this.logger.log(
      `[REPORT] chat line ${short(messageId)} reported by ${short(data.reporterId)} ` +
        `reason=${sanitizeLog(data.reason)}: kept for staff (report ${short(saved.id)})`
    );
    return saved;
  }

  /**
   * Returns all content reports regardless of status, newest first.
   * Each report is enriched with `contentPreview` (a short text excerpt of the
   * reported content, or the display name when the report targets a person) and
   * `postId` (the parent post ID for comment reports).
   *
   * Retention is NOT this method's business. A lazy purge ran here on every call until 2026-08-27,
   * which made a moderator's GET delete rows as a side effect and gave `content_reports` a second,
   * contradictory lifetime. The one policy left is the weekly cron in `forms-reminder.scheduler`.
   *
   * NARROWED TO THE CALLER'S SCOPE (owner, 2026-11-02): a platform admin reads every report; a BDE
   * `MODERATE` holder reads those about something in the spaces its BDE governs
   * (`reportInBdeScopeSql`), in SQL so the page bounds stay true.
   *
   * A POST'S PREVIEW IS A READ OF THE POST, so a BDE moderator's follows their moderation read
   * (`bdeModerationReadsPostSql`; owner, 2026-11-15: "Exclure les posts programmes"): the queue
   * lists reports of every status, and the text of a post scheduled later is shown only while an
   * OPEN report targets it, or once it is published - `contentPreview` is null otherwise, the row
   * itself stays. A reported COMMENT's preview follows the read of the post it sits under, as the
   * comments read does (its `postId` is kept: it names the thread, not its text). A platform admin's
   * preview is unchanged. A preview served of a post still scheduled later is a moderation read of
   * something unpublished, so it is logged `[MODERATION_READ]`, post ids only - when a TEXT was
   * served (a comment with media only has none) and the report it sits under is still OPEN.
   */
  async listAllReports(
    scope: ModerationScope,
    limit = 50,
    offset = 0
  ): Promise<
    Array<
      ContentReport & {
        contentPreview: string | null;
        postId: string | null;
        live: LiveReportState | null;
        liveChat: LiveChatLineState | null;
        previewTextSource: 'server' | 'reporter' | null;
        previewTextsDiffer: boolean | null;
      }
    >
  > {
    // PENDING FIRST, then newest (owner, 2026-12-01): the page draws the pending reports, and the
    // "seen" marker is written for the ones it drew, so a pending report must never be crowded out
    // of the page by 50 newer handled ones.
    const qb = this.reportRepo
      .createQueryBuilder('r')
      .orderBy(`CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END`, 'ASC')
      .addOrderBy('r.createdAt', 'DESC')
      .take(Math.min(limit, 200))
      .skip(offset);
    if (!scope.isGlobalAdmin) {
      qb.where(reportInBdeScopeSql('r', ':scopeModerator'), { scopeModerator: scope.userId });
    }
    const reports = await qb.getMany();
    this.logger.debug(
      `[REPORT] queue read by ${short(scope.userId)} admin=${scope.isGlobalAdmin}: ${reports.length} row(s)`
    );

    const postIds = reports.filter((r) => r.contentType === 'post').map((r) => r.contentId);
    const commentIds = reports.filter((r) => r.contentType === 'comment').map((r) => r.contentId);
    const reportedUserIds = reports.filter((r) => r.contentType === 'user').map((r) => r.contentId);

    // The caller's read of post row `p`: every post for a platform admin, the moderation read for a
    // BDE moderator. `$2` is the admin flag, `$3` the caller.
    const readsPost = `($2::boolean OR ${bdeModerationReadsPostSql('$3', 'p')})`;
    const scheduledLater = `(p."scheduledAt" IS NOT NULL AND p."scheduledAt" > now())`;
    const reader = [scope.isGlobalAdmin, scope.userId];
    /**
     * Posts still scheduled later whose text this page served UNDER AN OPEN REPORT: a moderation
     * read, logged below. A report already handled stays listed for as long as it is kept, and a
     * platform admin's page still shows its text: that is the same read repeated at every load,
     * about nothing left to decide, so it is not logged a second time and a third.
     */
    const unpublishedServed = new Set<string>();
    const openSubjects = new Set(
      reports.filter((r) => r.status === 'pending').map((r) => r.contentId)
    );

    const postPreviews = new Map<string, string>();
    if (postIds.length > 0) {
      const rows: { id: string; markdown: string; unpublished: boolean }[] =
        await this.reportRepo.manager.query(
          `SELECT p.id::text, LEFT(p.markdown, 250) AS markdown, ${scheduledLater} AS unpublished
             FROM posts p
            WHERE p.id = ANY($1) AND ${readsPost}`,
          [postIds, ...reader]
        );
      for (const row of rows) {
        postPreviews.set(row.id, row.markdown);
        if (row.unpublished && openSubjects.has(row.id)) unpublishedServed.add(row.id);
      }
    }

    const commentPreviews = new Map<string, { text: string | null; postId: string }>();
    if (commentIds.length > 0) {
      const rows: {
        post_id: string;
        comment_id: string;
        text: string | null;
        unpublished: boolean;
      }[] = await this.reportRepo.manager.query(
        `SELECT p.id::text AS post_id, elem->>'id' AS comment_id,
                  CASE WHEN ${readsPost} THEN elem->>'text' END AS text,
                  (${readsPost} AND ${scheduledLater} AND elem->>'text' IS NOT NULL) AS unpublished
           FROM posts p, jsonb_array_elements(COALESCE(p.comments, '[]'::jsonb)) elem
           WHERE elem->>'id' = ANY($1)`,
        [commentIds, ...reader]
      );
      for (const row of rows) {
        commentPreviews.set(row.comment_id, { text: row.text, postId: row.post_id });
        if (row.unpublished && openSubjects.has(row.comment_id)) unpublishedServed.add(row.post_id);
      }
    }
    if (unpublishedServed.size > 0) {
      this.logger.log(
        `[MODERATION_READ] queue preview by ${short(scope.userId)}` +
          `${scope.isGlobalAdmin ? ' (platform admin)' : ' (BDE moderator in scope, open report)'}` +
          ` of post(s) scheduled later: ${[...unpublishedServed].map(short).join(', ')}`
      );
      // Journaled before the page is served (once per moderator and post, decision 13).
      for (const postId of unpublishedServed) {
        await journalModerationAct(this.reportRepo.manager, {
          act: 'moderation_read',
          capacity: staffCapacity(scope.isGlobalAdmin),
          actorId: scope.userId,
          target: { kind: 'post', id: postId },
        });
      }
    }

    // A report on a person carries no text, so the preview is who they are. Without it a moderator
    // reads a bare uuid and has to go look the account up by hand before deciding anything.
    const userPreviews = new Map<string, string>();
    if (reportedUserIds.length > 0) {
      const rows: { id: string; displayName: string | null }[] =
        await this.reportRepo.manager.query(
          `SELECT id, "displayName" FROM users WHERE id = ANY($1)`,
          [reportedUserIds]
        );
      for (const row of rows) userPreviews.set(row.id, row.displayName ?? row.id);
    }

    // A reported nickname's preview is its text while that VERSION is still shown, and null once it
    // was changed or cleared - a moderator then reads that the report describes something gone.
    const nicknamePreviews = await this.nicknamePreviews(
      reports.filter((r) => r.contentType === 'nickname')
    );

    const lives = await this.liveReportStates(reports.filter((r) => r.contentType === 'live'));
    const chatLines = await this.chatLineStates(
      reports.filter((r) => r.contentType === 'live_chat')
    );

    return reports.map((r) => ({
      ...r,
      contentPreview:
        r.contentType === 'post'
          ? (postPreviews.get(r.contentId) ?? null)
          : r.contentType === 'comment'
            ? (commentPreviews.get(r.contentId)?.text ?? null)
            : r.contentType === 'user'
              ? (userPreviews.get(r.contentId) ?? null)
              : r.contentType === 'live'
                ? (lives.get(r.contentId)?.broadcasterName ?? null)
                : r.contentType === 'live_chat'
                  ? chatLines.get(r.id)?.integrity.content === 'verified'
                    ? chatLines.get(r.id)!.text
                    : null
                  : r.contentType === 'nickname'
                    ? (nicknamePreviews.get(r.contentId)?.text ?? null)
                    : null,
      // Whose word a nickname's preview is, and whether its reporters disagree (null for every other type).
      previewTextSource:
        r.contentType === 'nickname' ? (nicknamePreviews.get(r.contentId)?.source ?? null) : null,
      previewTextsDiffer:
        r.contentType === 'nickname' ? (nicknamePreviews.get(r.contentId)?.differ ?? false) : null,
      postId:
        r.contentType === 'comment' ? (commentPreviews.get(r.contentId)?.postId ?? null) : null,
      live: r.contentType === 'live' ? (lives.get(r.contentId) ?? null) : null,
      liveChat: r.contentType === 'live_chat' ? (chatLines.get(r.id) ?? null) : null,
    }));
  }

  /**
   * The associations that own a live with at least one reported chat line kept: the candidates the
   * controller asks `mayActOnAny(POST_AS_ASSO)` about, so the paged read below filters by what the
   * caller actually holds. A set of association ids only, nothing about the reports.
   */
  async associationsWithReportedLiveChat(): Promise<string[]> {
    const rows: { associationId: string }[] = await this.reportRepo.manager.query(
      `SELECT DISTINCT l."associationId"::text AS "associationId"
         FROM live_chat_reported_lines k JOIN lives l ON l.id = k."liveId"
        WHERE l."associationId" IS NOT NULL`
    );
    return rows.map((r) => r.associationId);
  }

  /**
   * THE BUREAU'S QUEUE of reported live chat lines: the lines, reported and STILL VISIBLE, of lives
   * spoken in the name of one of `associationIds` (the caller's, as the controller proved with
   * `POST_AS_ASSO`). A bureau holder may hide such a line after the end (decision 18), and that hide
   * closes NO report (the report stays open for the moderators), so "waiting" is read from the line:
   * a line hidden (`live_chat_messages.hiddenAt`) leaves the queue, and so the dashboard's badge.
   *
   * ONE ROW PER LINE, not per report: several reporters of one line must not be countable by a bureau.
   * It carries NO reporter, no report time and no exact line time (a day at most): the reporter's id,
   * their words, the review columns and the clock stay with the moderators' queue. The kept line, its
   * author and its integrity verdict are the ones a moderator reads.
   */
  async listLiveChatReportsOfAssociations(
    associationIds: string[],
    limit = 50,
    offset = 0
  ): Promise<
    Array<{
      id: string;
      reason: string;
      associationId: string;
      liveChat: LiveChatLineState | null;
    }>
  > {
    if (associationIds.length === 0) return [];
    const take = Math.min(Math.max(1, Math.trunc(limit) || 50), 200);
    const skip = Math.max(0, Math.trunc(offset) || 0);
    this.logger.debug(
      `[REPORT] bureau queue read for ${associationIds.length} association(s), limit=${take} offset=${skip}`
    );
    const rows: { id: string; associationId: string }[] = await this.reportRepo.manager.query(
      `SELECT q.id, q."associationId"
         FROM (
           SELECT DISTINCT ON (k."messageId") r.id::text AS id,
                  l."associationId"::text AS "associationId", r."createdAt" AS "createdAt"
             FROM content_reports r
             JOIN live_chat_reported_lines k ON k."reportId" = r.id
             JOIN lives l ON l.id = k."liveId"
             JOIN live_chat_messages m ON m.id = k."messageId" AND m."liveId" = k."liveId"
            WHERE r."contentType" = 'live_chat' AND r.status = 'pending'
              AND m."hiddenAt" IS NULL
              AND l."associationId"::text = ANY($1::text[])
            ORDER BY k."messageId", r."createdAt" ASC
         ) q
        ORDER BY q."createdAt" DESC, q.id
        LIMIT $2 OFFSET $3`,
      [associationIds, take, skip]
    );
    if (rows.length === 0) return [];
    const reports = await this.reportRepo.find({ where: { id: In(rows.map((r) => r.id)) } });
    const byId = new Map(reports.map((r) => [r.id, r]));
    const lines = await this.chatLineStates(reports);
    return rows.flatMap((row) => {
      const report = byId.get(row.id);
      if (!report) return [];
      const line = lines.get(report.id) ?? null;
      return [
        {
          id: report.id,
          reason: report.reason,
          associationId: row.associationId,
          liveChat: line && {
            ...line,
            messageCreatedAt: toDay(line.messageCreatedAt),
            keptAt: toDay(line.keptAt),
            keptUntil: toDay(line.keptUntil),
          },
        },
      ];
    });
  }

  /**
   * The text of each reported nickname version still shown, by report subject, and WHOSE WORD it is:
   * the server's own plaintext while it holds one (`server`), else the text the reporters' devices
   * CARRIED (`reporter`, migration 259, never checked by the server). A version changed or cleared
   * since is shown as nothing, as ever: the instant the subject names must still be the member row's.
   * When several reporters of one version carried DIFFERENT texts, none is silently preferred: the
   * first is shown and `differ` says so, for the queue to display.
   */
  private async nicknamePreviews(
    reports: ContentReport[]
  ): Promise<Map<string, { text: string; source: 'server' | 'reporter'; differ: boolean }>> {
    const previews = new Map<
      string,
      { text: string; source: 'server' | 'reporter'; differ: boolean }
    >();
    const parsed = reports.flatMap((report) => {
      const p = parseNicknameReportSubject(report.contentId);
      return p ? [{ subject: report.contentId, carried: report.carriedText, ...p }] : [];
    });
    if (parsed.length === 0) return previews;
    const rows: { id: string; at: string; nickname: string | null }[] =
      await this.reportRepo.manager.query(
        `SELECT id::text AS id,
                floor(extract(epoch FROM "nicknameSetAt") * 1000)::bigint::text AS at,
                nickname
           FROM channel_members
          WHERE id::text = ANY($1)`,
        [parsed.map((p) => p.memberRowId)]
      );
    const shown = new Map(rows.map((r) => [`${r.id}@${r.at}`, r.nickname]));
    const carriedBy = new Map<string, Set<string>>();
    for (const p of parsed) {
      if (!p.carried) continue;
      const set = carriedBy.get(p.subject) ?? new Set<string>();
      set.add(p.carried);
      carriedBy.set(p.subject, set);
    }
    for (const p of parsed) {
      const key = `${p.memberRowId}@${p.setAtMs}`;
      if (!shown.has(key)) continue; // the version is gone: the report describes something gone
      if (previews.has(p.subject)) continue;
      const own = shown.get(key);
      if (own) {
        previews.set(p.subject, { text: own, source: 'server', differ: false });
        continue;
      }
      const texts = carriedBy.get(p.subject);
      if (!texts || texts.size === 0) continue;
      const differ = texts.size > 1;
      if (differ) {
        this.logger.warn(
          `[REPORT] reporters of nickname version ${p.subject.slice(0, 8)} carried ${texts.size} different texts`
        );
      }
      previews.set(p.subject, { text: [...texts][0], source: 'reporter', differ });
    }
    return previews;
  }

  /**
   * What a moderator reads of a reported CHAT LINE (WP-L8b), by report id: the kept text "as
   * reported by" the report's reporter, the author (anonymised once erased), the line's place, how
   * long it is still kept, and the server's verdict on its integrity. Absent once erased (the report
   * handled, or the 90-day bound): the queue then shows the report with `liveChat: null`.
   */
  private async chatLineStates(reports: ContentReport[]): Promise<Map<string, LiveChatLineState>> {
    const out = new Map<string, LiveChatLineState>();
    if (reports.length === 0) return out;
    const rows: (LiveChatReportedLine & { authorName: string | null })[] =
      await this.reportRepo.manager.query(
        `SELECT k."reportId"::text, k."liveId"::text, k."messageId"::text, k.seq, k."authorId",
                k."clientId"::text, k."sealedSha256", k.text, k."messageCreatedAt", k."keptAt",
                k."keyId", k.signature, k."authorSignature", k."reporterSignature",
                u."displayName" AS "authorName"
           FROM live_chat_reported_lines k
           LEFT JOIN users u ON u.id = k."authorId"
          WHERE k."reportId" = ANY($1::uuid[])`,
        [reports.map((r) => r.id)]
      );
    const reporterOf = new Map(reports.map((r) => [r.id, r.reporterId]));
    const key = signingKey();
    if (!key && rows.length > 0) {
      this.logger.error(
        `[REPORT] ${rows.length} kept chat line(s) shown UNVERIFIABLE: LIVE_REPORT_SIGNING_KEY is unset or too short`
      );
    }
    for (const k of rows) {
      const text = k.text.toString('utf8');
      out.set(k.reportId, {
        liveId: k.liveId,
        messageId: k.messageId,
        seq: k.seq,
        authorId: k.authorId,
        authorName: k.authorName,
        text,
        messageCreatedAt: k.messageCreatedAt,
        keptAt: k.keptAt,
        keptUntil: new Date(k.keptAt.getTime() + LIVE_CHAT_REPORT_MAX_KEEP_MS),
        integrity: verifyReportedLine(
          key,
          k,
          {
            reportId: k.reportId,
            liveId: k.liveId,
            messageId: k.messageId,
            seq: k.seq,
            clientId: k.clientId,
            sealedSha256: k.sealedSha256,
            messageCreatedAt: k.messageCreatedAt,
            keptAt: k.keptAt,
            text,
          },
          { reportId: k.reportId, authorId: k.authorId, reporterId: reporterOf.get(k.reportId)! },
          DELETED_ACCOUNT
        ),
      });
    }
    return out;
  }

  /**
   * What a moderator needs to act on a reported LIVE (WP-L8): whether it is still on air (`open` - the
   * cut button), `ended` (its row not yet purged), `cut` (staff cut it: reason and time), or `gone`
   * (ended and purged - nothing left to watch or cut; the person can still be muted). Plus who
   * broadcast it and how many of their lives staff cut (`broadcasterCuts`, the kept `live_cuts` -
   * the repeat-offender count, which no policy acts on yet).
   */
  private async liveReportStates(reports: ContentReport[]): Promise<Map<string, LiveReportState>> {
    const out = new Map<string, LiveReportState>();
    if (reports.length === 0) return out;
    const ids = [...new Set(reports.map((r) => r.contentId))];
    const lives: {
      id: string;
      broadcasterId: string;
      associationId: string | null;
      startedAt: Date;
      endedAt: Date | null;
      endReason: string | null;
    }[] = await this.reportRepo.manager.query(
      `SELECT id::text, "broadcasterId", "associationId", "startedAt", "endedAt", "endReason"
         FROM lives WHERE id = ANY($1::uuid[])`,
      [ids]
    );
    const cuts: {
      liveId: string;
      broadcasterId: string;
      associationId: string | null;
      reason: string;
      cutAt: Date;
      liveStartedAt: Date;
      liveEndedAt: Date;
      liveEndReason: string;
    }[] = await this.reportRepo.manager.query(
      `SELECT "liveId"::text, "broadcasterId", "associationId", reason, "cutAt", "liveStartedAt",
              "liveEndedAt", "liveEndReason"
         FROM live_cuts WHERE "liveId" = ANY($1::uuid[])`,
      [ids]
    );
    const liveById = new Map(lives.map((l) => [l.id, l]));
    const cutById = new Map(cuts.map((c) => [c.liveId, c]));
    const broadcasterOf = (r: ContentReport): string | null =>
      liveById.get(r.contentId)?.broadcasterId ??
      cutById.get(r.contentId)?.broadcasterId ??
      r.reportedUserId;
    const broadcasters = [
      ...new Set(reports.map(broadcasterOf).filter((b): b is string => b !== null)),
    ];
    const names: { id: string; displayName: string | null }[] = await this.reportRepo.manager.query(
      `SELECT id, "displayName" FROM users WHERE id = ANY($1)`,
      [broadcasters]
    );
    const nameOf = new Map(names.map((n) => [n.id, n.displayName ?? n.id]));
    const standings = await standingsOf(this.reportRepo.manager, broadcasters);

    for (const r of reports) {
      const live = liveById.get(r.contentId);
      const cut = cutById.get(r.contentId);
      const broadcasterId = broadcasterOf(r);
      out.set(r.contentId, {
        state: cut ? 'cut' : !live ? 'gone' : live.endedAt ? 'ended' : 'open',
        broadcasterId,
        broadcasterName: broadcasterId ? (nameOf.get(broadcasterId) ?? null) : null,
        associationId: live?.associationId ?? cut?.associationId ?? null,
        startedAt: live?.startedAt ?? cut?.liveStartedAt ?? null,
        endedAt: live?.endedAt ?? cut?.liveEndedAt ?? null,
        endReason: live?.endReason ?? cut?.liveEndReason ?? null,
        cutReason: cut?.reason ?? null,
        broadcasterCuts: broadcasterId ? (standings.get(broadcasterId)?.cutsOnRecord ?? 0) : 0,
        broadcasterStanding: broadcasterId ? (standings.get(broadcasterId) ?? null) : null,
      });
    }
    return out;
  }

  /**
   * Marks a report as reviewed or dismissed.
   * @param action 'reviewed' - report actioned; 'dismissed' - no action taken.
   */
  async reviewReport(
    reportId: string,
    moderatorId: string,
    action: 'reviewed' | 'dismissed',
    isGlobalAdmin = false
  ): Promise<ContentReport> {
    // The three review columns of the row, never a save of a report read first: a save writes back
    // every column changed since the read (an anonymised party included) and re-inserts a report
    // deleted since. 0 rows means the report is gone. The journal row joins the same transaction.
    // CONDITIONAL on the decision changing: the same decision again is no new act - it keeps its
    // first reviewer and writes no second journal row; a changed decision (dismissed to reviewed) is.
    const changed = await this.reportRepo.manager.transaction(async (m) => {
      const updated = await m.update(
        ContentReport,
        { id: reportId, status: Not(action) },
        // The carried text of a nickname report leaves with the handling (migration 259).
        { status: action, reviewedBy: moderatorId, reviewedAt: new Date(), carriedText: null }
      );
      if (updated.affected !== 1) {
        if (await m.exists(ContentReport, { where: { id: reportId } })) {
          this.logger.debug(
            `[REPORT] report=${reportId.slice(0, 8)} already ${action}: no new act`
          );
          return false;
        }
        this.logger.warn(
          `[REPORT] review refused: report=${reportId.slice(0, 8)} gone affected=${updated.affected ?? 'unknown'}`
        );
        throw new NotFoundException(reportNotFoundBody());
      }
      await journalModerationAct(m, {
        act: action === 'reviewed' ? 'report_reviewed' : 'report_dismissed',
        capacity: staffCapacity(isGlobalAdmin),
        actorId: moderatorId,
        target: { kind: 'report', id: reportId },
      });
      return true;
    });
    if (changed) {
      this.logger.log(
        `[REPORT] report=${reportId.slice(0, 8)} ${action} by=${moderatorId.slice(0, 8)}`
      );
    }
    const report = await this.reportRepo.findOne({ where: { id: reportId } });
    if (!report) throw new NotFoundException(reportNotFoundBody());
    return report;
  }

  // ── User mute/unmute ──────────────────────────────────────────────────────

  /**
   * Mutes a user: they can still read but cannot post, react, comment, vote in a poll or like a
   * comment. The sanctions table is the one copy of everything the mute covers (republications,
   * reposts, follow requests, lives and their chat too): docs/wiki/moderation-authority.md#sanctions.
   */
  async muteUser(
    userId: string,
    mutedBy: string,
    reason?: string,
    isGlobalAdmin = false,
    /** A code of the reason list: journaled with the words (`composeActReason`), never stored as the muted person's message. */
    reasonCode?: string
  ): Promise<UserModeration> {
    // ONE statement keyed by the user's unique index, never a read then a save: there is no copy
    // of the record to go stale, and two first mutes cannot both insert. A mute row keeps only its
    // last writer; the journal keeps every one (decision 13).
    const record = await this.muteRepo.manager.transaction(async (m) => {
      // Whether this call STARTS the mute: only then is the person told (a retry, or a second
      // moderator muting the already muted, changes the row's writer and says nothing new to them).
      // Decided under a lock that ALWAYS exists: a user with no record yet has no row to `FOR UPDATE`,
      // so two first mutes would both read "not muted" and tell the person twice. The advisory lock
      // is taken on the user, held to the end of this transaction, and serialises the two calls.
      await lockMuteState(m, userId);
      const before = (await m.query(
        `SELECT "isMuted" FROM user_moderation WHERE "userId" = $1 FOR UPDATE`,
        [userId]
      )) as { isMuted: boolean }[];
      const startsTheMute = before[0]?.isMuted !== true;
      const rows = (await m.query(
        `INSERT INTO user_moderation ("userId", "isMuted", "mutedBy", "mutedAt", "mutedReason")
         VALUES ($1, true, $2, $3, $4)
         ON CONFLICT ("userId") DO UPDATE SET
           "isMuted" = true,
           "mutedBy" = EXCLUDED."mutedBy",
           "mutedAt" = EXCLUDED."mutedAt",
           "mutedReason" = EXCLUDED."mutedReason"
         RETURNING *`,
        [userId, mutedBy, new Date(), reason ?? null]
      )) as UserModeration[];
      const row = rows[0];
      if (!row) throw new Error(`muteUser: no row returned for ${userId.slice(0, 8)}`);
      await journalModerationAct(m, {
        act: 'user_muted',
        capacity: staffCapacity(isGlobalAdmin),
        actorId: mutedBy,
        target: { kind: 'user', id: userId },
        // A mute with no code journals the free text byte for byte, as before: builds before 1.9.0
        // draw the raw string.
        reason: reasonCode ? composeActReason(reasonCode, reason) : reason,
        ...(startsTheMute ? {} : { told: [] }),
      });
      return row;
    });
    this.logger.log(`[MUTE] user=${userId.slice(0, 8)} muted by=${mutedBy.slice(0, 8)}`);
    return this.muteRepo.create(record);
  }

  /**
   * Unmutes a user, re-enabling posting and reactions: ONE column update keyed by the user, never a
   * save of a record read first - a record gone since answers 404 and nothing is written.
   */
  async unmuteUser(
    userId: string,
    unmutedBy: string,
    isGlobalAdmin = false
  ): Promise<UserModeration> {
    const cleared = { isMuted: false, mutedBy: null, mutedAt: null, mutedReason: null };
    await this.muteRepo.manager.transaction(async (m) => {
      // The SAME key a mute takes: a re-mute that read "muted" must not write after an unmute that
      // committed in between (the person would be muted again without being told).
      await lockMuteState(m, userId);
      const updated = await m.update(UserModeration, { userId }, cleared);
      if (updated.affected !== 1) {
        this.logger.warn(
          `[MUTE] unmute refused: no moderation record user=${userId.slice(0, 8)} affected=${updated.affected ?? 'unknown'}`
        );
        throw new NotFoundException(moderationRecordNotFoundBody());
      }
      await journalModerationAct(m, {
        act: 'user_unmuted',
        capacity: staffCapacity(isGlobalAdmin),
        actorId: unmutedBy,
        target: { kind: 'user', id: userId },
      });
    });
    this.logger.log(`[MUTE] user=${userId.slice(0, 8)} unmuted by=${unmutedBy.slice(0, 8)}`);
    const record = await this.muteRepo.findOne({ where: { userId } });
    if (!record) throw new NotFoundException(moderationRecordNotFoundBody());
    return record;
  }

  /** The journal page this viewer may read (`readJournal`, scoped by `journalVisibleSql`). */
  readJournal(
    viewer: { userId: string; isGlobalAdmin: boolean },
    page: { limit: number; offset: number }
  ): Promise<JournalRow[]> {
    return readJournal(this.reportRepo.manager, viewer, page);
  }

  /** Returns whether a user is currently muted (false if no record exists). */
  async isUserMuted(userId: string): Promise<boolean> {
    const record = await this.muteRepo.findOne({ where: { userId } });
    return record?.isMuted ?? false;
  }

  /** Mute status for the authenticated user, including the reason shown in the app. */
  async getUserMuteStatus(userId: string): Promise<{
    isMuted: boolean;
    mutedReason: string | null;
    mutedAt: string | null;
  }> {
    const record = await this.muteRepo.findOne({ where: { userId } });
    if (!record?.isMuted) {
      return { isMuted: false, mutedReason: null, mutedAt: null };
    }
    return {
      isMuted: true,
      mutedReason: record.mutedReason ?? null,
      mutedAt: record.mutedAt ? record.mutedAt.toISOString() : null,
    };
  }

  /** Locates the parent post of a comment by scanning JSON comment arrays. */
  async findPostIdForComment(commentId: string): Promise<string | null> {
    const rows: { id: string }[] = await this.reportRepo.manager.query(
      `SELECT id FROM posts
       WHERE EXISTS (
         SELECT 1 FROM jsonb_array_elements(COALESCE(comments, '[]'::jsonb)) elem
         WHERE elem->>'id' = $1
       )
       LIMIT 1`,
      [commentId]
    );
    return rows[0]?.id ?? null;
  }

  /** The stored comments of post `postId` (empty when it has none, or is gone). */
  async commentsOfPost(postId: string): Promise<RemovableComment[]> {
    const rows: { comments: RemovableComment[] | null }[] = await this.reportRepo.manager.query(
      `SELECT comments FROM posts WHERE id = $1`,
      [postId]
    );
    return rows[0]?.comments ?? [];
  }

  /**
   * Removes a comment and its descendants from the post that holds it - the moderators' act on a
   * comment report. What goes is `planCommentRemoval` (`posts/comment-removal.ts`), the same plan the
   * comment's own delete route applies: each descendant `mayRemove` admits goes, one it does not stays
   * under a moderation tombstone (lead, 2026-11-04).
   *
   * It writes through `writeComments` (`posts/comment-write.ts`), as every other comment writer does:
   * the post row locked, the array read under the lock, so a reply that lands meanwhile either waits
   * for this delete and sees its result, or is seen by it - never lost, and never brings a removed
   * comment back. `mayRemove` was built from the comments read before the lock; a reply in a name it
   * has not seen is judged as one the moderator does not moderate, and stays.
   *
   * Afterwards, as the comment's own delete route does: the media of every removed row and of each
   * tombstone's original are released, and the bell forgets them (`forgetCommentNotices`).
   */
  async deleteCommentById(
    commentId: string,
    mayRemove: (c: RemovableComment) => boolean,
    actor: { userId: string; isGlobalAdmin: boolean },
    reason?: string
  ): Promise<{ postId: string; removedIds: string[]; tombstoneIds: string[] }> {
    const postId = await this.findPostIdForComment(commentId);
    if (!postId) throw new NotFoundException(commentNotFoundBody());
    const plan = await writeComments(this.reportRepo.manager, postId, async (comments, m) => {
      if (!comments.some((c) => c.id === commentId)) {
        throw new NotFoundException(commentNotFoundBody());
      }
      const planned = planCommentRemoval(comments, commentId, mayRemove, new Date().toISOString());
      // Journaled under the post's lock, before the array is rewritten: the comment's publisher is
      // read from the row it is still in.
      await journalModerationAct(m, {
        act: 'comment_removed',
        capacity: staffCapacity(actor.isGlobalAdmin),
        actorId: actor.userId,
        target: { kind: 'comment', id: commentId, postId },
        // Every writer whose comment this delete takes is told (decision 14), the actor excepted.
        told: rowsReleasedBy(planned).map((c) => c.userId),
        reason,
      });
      return { next: planned.comments, result: planned };
    });
    this.logger.log(
      `[MODERATION] reported comment delete post=${postId.slice(0, 8)} comment=${commentId.slice(0, 12)} removed=${plan.removed.length} tombstoned=${plan.tombstoned.length}`
    );
    const media = commentMediaIds(rowsReleasedBy(plan));
    if (media.length > 0) {
      await applyMediaRetentionClass(this.http, this.logger, media, 'ephemeral');
    }
    const removedIds = idsOfRows(plan.removed);
    const tombstoneIds = idsOfRows(plan.tombstoned.map((t) => t.after));
    await forgetCommentNotices(this.reportRepo.manager, postId, removedIds, tombstoneIds);
    return { postId, removedIds, tombstoneIds };
  }

  /**
   * Returns the currently muted users within the caller's scope (owner, 2026-11-02): all of them for
   * a platform admin, those belonging to one of its BDE's spaces for a `MODERATE` holder.
   */
  async listMutedUsers(scope: ModerationScope): Promise<UserModeration[]> {
    const qb = this.muteRepo
      .createQueryBuilder('m')
      .where('m.isMuted = true')
      .orderBy('m.mutedAt', 'DESC');
    if (!scope.isGlobalAdmin) {
      qb.andWhere(bdeModeratesUserSql(':scopeModerator', 'm."userId"'), {
        scopeModerator: scope.userId,
      });
    }
    return qb.getMany();
  }
}
