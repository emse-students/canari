import { refusalBody } from '../common/refusal-body';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { ModerationService, receiptOf, type ReportReceipt } from './moderation.service';
import { AssociationsService } from '../associations/associations.service';
import { AdminQueuesService } from '../admin-queues/admin-queues.service';
import {
  CreateReportDto,
  ModerationActReasonDto,
  MuteUserDto,
  ReviewReportDto,
} from './dto/moderation.dto';
import { composeActReason } from './moderation-notice';
import { MODERATOR_REQUIRED } from '../spaces/bde-moderation';
import { mayRemoveAsModerator, type CommentViewer } from '../posts/comment-identity';
import { RouteParams } from '../common/route-params';
import { commentNotFoundBody } from '../common/refusal-codes';

/**
 * Moderation endpoints: content reporting (all authenticated users)
 * and admin actions (MODERATE in a BDE or an institution, or global admin).
 *
 * SCOPED SINCE 2026-11-02 (owner): a global admin acts everywhere; a BDE `MODERATE` holder opens
 * these routes (`assertModerator`, the door) but reads and acts only within the spaces its BDE
 * governs (`spaces/bde-moderation.ts`) - the queue and the muted list are narrowed, and an act on a
 * target outside that scope is a 403 `MODERATION_OUT_OF_SCOPE`. An institution's `MODERATE` member
 * (owner, 2026-11-15) opens them too, and reads and acts only on that institution's own content -
 * never a person, so its muted list is empty - else a 403 `MODERATION_OUTSIDE_OWN_INSTITUTION`.
 */
@RouteParams({ reportId: 'uuid', userId: 'opaque', commentId: 'opaque' })
@Controller('moderation')
export class ModerationController {
  constructor(
    private readonly service: ModerationService,
    private readonly assocService: AssociationsService,
    private readonly adminQueues: AdminQueuesService
  ) {}

  /** Guard helper - throws 403 unless caller is a global admin or holds MODERATE in a BDE or an institution. */
  private async assertModerator(userId: string, isGlobalAdmin: boolean): Promise<void> {
    // One predicate, shared with the post controls that give the same people the same reach.
    const canModerate = await this.assocService.isContentModerator(userId, { isGlobalAdmin });
    if (!canModerate) {
      throw new ForbiddenException(
        refusalBody(
          403,
          MODERATOR_REQUIRED,
          'MODERATE in a BDE or an institution, or global admin, required'
        )
      );
    }
  }

  /**
   * Refuses (typed 403) unless the caller moderates `targetUserId` as a person: a mute, an unmute. The
   * one answer, `AssociationsService.assertModeratesUser`, which core-service asks too for a bio erasure.
   */
  private async assertModeratesUser(
    userId: string,
    isGlobalAdmin: boolean,
    targetUserId: string
  ): Promise<void> {
    await this.assocService.assertModeratesUser(userId, targetUserId, { isGlobalAdmin });
  }

  // ── Public (authenticated) reports ───────────────────────────────────────

  /**
   * Submits a content report. Any authenticated user may file one. Answers a RECEIPT
   * (`receiptOf`), never the stored row: who the report is about is the server's to read from the
   * content and the moderators' to see, not the reporter's.
   */
  @UseGuards(NginxAuthGuard)
  @Post('reports')
  async createReport(
    @Headers('x-user-id') userId: string,
    @Body() dto: CreateReportDto
  ): Promise<ReportReceipt> {
    const report = await this.service.createReport({
      reporterId: userId,
      contentType: dto.contentType,
      contentId: dto.contentId,
      reason: dto.reason,
      details: dto.details,
      liveId: dto.liveId,
      message: dto.message,
      carriedText: dto.carriedText,
    });
    // The global admins are told of a report no notice of its subject covers yet (never throws: logged).
    await this.adminQueues.announceReport(report);
    return receiptOf(report);
  }

  // ── Admin (BDE MODERATE or global admin) ─────────────────────────────────

  /**
   * THE MODERATION JOURNAL (decision 13, migration 195): the acts this caller's peers took, newest
   * first - every act for a platform admin; otherwise the caller's own, a moderator's on the places
   * the caller moderates with the same authority, a bureau's on the associations the caller speaks
   * for (`journalVisibleSql`). No door beyond sign-in: the scope IS the filter, so a member who is
   * no one's peer reads only their own acts. A bureau holder with no moderation flag is answered their
   * bureau's rows through this route, but the moderation PAGE sends them away (its door is
   * `isContentModerator`): they read it through the API only, until the bureau has a page of its own.
   */
  @UseGuards(NginxAuthGuard)
  @Get('journal')
  async journal(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string
  ) {
    return this.service.readJournal(
      { userId, isGlobalAdmin: ga === 'true' },
      {
        limit: limit ? parseInt(limit, 10) || 50 : 50,
        offset: offset ? parseInt(offset, 10) || 0 : 0,
      }
    );
  }

  /**
   * THE BUREAU'S QUEUE of reported live chat lines (backlog "a bureau holder ... sees no live_chat
   * report"): the reports on lives spoken in the name of an association where the caller holds
   * `POST_AS_ASSO` (`mayActOnAny`, the one predicate of `LivesService.speaksFor`), and nothing else.
   * No moderator door: the scope IS the filter, so a caller holding it nowhere reads an empty list.
   * A platform admin is not widened here (they have the moderators' queue). The rows carry no reporter.
   * Acting on a line stays where it is: the lives route that hides it, which asks the same predicate.
   */
  @UseGuards(NginxAuthGuard)
  @Get('reports/bureau-live-chat')
  async bureauLiveChatReports(
    @Headers('x-user-id') userId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string
  ) {
    const candidates = await this.service.associationsWithReportedLiveChat();
    const mine = [
      ...(await this.assocService.mayActOnAny(
        userId,
        candidates,
        AssociationPermissionFlag.POST_AS_ASSO
      )),
    ];
    return this.service.listLiveChatReportsOfAssociations(
      mine,
      limit ? Math.min(Math.max(1, parseInt(limit, 10) || 50), 200) : 50,
      offset ? Math.max(0, parseInt(offset, 10) || 0) : 0
    );
  }

  /** Lists all content reports (pending first). Requires MODERATE or global admin. */
  @UseGuards(NginxAuthGuard)
  @Get('reports')
  async listReports(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string
  ) {
    const isGlobalAdmin = ga === 'true';
    await this.assertModerator(userId, isGlobalAdmin);
    const reports = await this.service.listAllReports(
      { userId, isGlobalAdmin },
      limit ? Math.min(parseInt(limit, 10) || 50, 200) : 50,
      offset ? parseInt(offset, 10) || 0 : 0
    );
    // Which person on each row this caller may mute: a BDE mutes the people of its own spaces only,
    // and a reporter or an author may live elsewhere than the content they touched.
    const mutable = await this.assocService.moderatedUserIds(
      userId,
      reports.flatMap((r) => [r.reporterId, r.reportedUserId ?? '']),
      { isGlobalAdmin }
    );
    return reports.map((r) => ({
      ...r,
      canMuteReporter: mutable.has(r.reporterId),
      canMuteReportedUser: !!r.reportedUserId && mutable.has(r.reportedUserId),
    }));
  }

  /** Marks a report as reviewed or dismissed. Requires MODERATE or global admin. */
  @UseGuards(NginxAuthGuard)
  @Patch('reports/:reportId')
  async reviewReport(
    @Param('reportId') reportId: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Body() dto: ReviewReportDto
  ) {
    const isGlobalAdmin = ga === 'true';
    await this.assertModerator(userId, isGlobalAdmin);
    if (!(await this.assocService.mayModerateReport(userId, reportId, { isGlobalAdmin }))) {
      await this.assocService.refuseModeration(userId, { kind: 'report', id: reportId });
    }
    const report = await this.service.reviewReport(reportId, userId, dto.action, isGlobalAdmin);
    // It left the queue: whoever may act on it recounts. Not awaited - the actor's answer does not
    // wait on who else is told, and the actor refetches by itself (`queueChanged` never throws).
    void this.adminQueues.queueChanged({ queue: 'moderation', reportIds: [reportId] });
    return report;
  }

  // ── Mute / unmute ─────────────────────────────────────────────────────────

  /** Mutes a user (read-only mode). Requires MODERATE or global admin. */
  @UseGuards(NginxAuthGuard)
  @Post(':userId/mute')
  async muteUser(
    @Param('userId') targetUserId: string,
    @Headers('x-user-id') callerUserId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Body() dto: MuteUserDto
  ) {
    await this.assertModeratesUser(callerUserId, ga === 'true', targetUserId);
    return this.service.muteUser(
      targetUserId,
      callerUserId,
      dto.reason,
      ga === 'true',
      dto.reasonCode
    );
  }

  /** Unmutes a user. Requires MODERATE or global admin. */
  @UseGuards(NginxAuthGuard)
  @Post(':userId/unmute')
  async unmuteUser(
    @Param('userId') targetUserId: string,
    @Headers('x-user-id') callerUserId: string,
    @Headers('x-global-admin') ga: string | undefined
  ) {
    await this.assertModeratesUser(callerUserId, ga === 'true', targetUserId);
    return this.service.unmuteUser(targetUserId, callerUserId, ga === 'true');
  }

  /** Returns all currently muted users. Requires MODERATE or global admin. */
  @UseGuards(NginxAuthGuard)
  @Get('muted')
  async listMutedUsers(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    const isGlobalAdmin = ga === 'true';
    await this.assertModerator(userId, isGlobalAdmin);
    return this.service.listMutedUsers({ userId, isGlobalAdmin });
  }

  /** Returns the mute status of the calling user (called by post-guard middleware). */
  @UseGuards(NginxAuthGuard)
  @Get('me/mute-status')
  async myMuteStatus(@Headers('x-user-id') userId: string) {
    return this.service.getUserMuteStatus(userId);
  }

  /**
   * Deletes a reported comment and the descendants this moderator may delete; a reply it may not
   * delete stays under a tombstone. Requires MODERATE over the comment, or global admin.
   */
  @UseGuards(NginxAuthGuard)
  @Post('comments/:commentId/delete')
  async deleteReportedComment(
    @Param('commentId') commentId: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga: string | undefined,
    @Body() body?: ModerationActReasonDto
  ) {
    const isGlobalAdmin = ga === 'true';
    await this.assertModerator(userId, isGlobalAdmin);
    // A comment is judged by the post it sits under AND by who publishes it (`mayModerateComment`,
    // owner 2026-11-03) - never by its replies; a missing one stays the service's 404.
    const postId = await this.service.findPostIdForComment(commentId);
    if (!postId) throw new NotFoundException(commentNotFoundBody());
    if (
      !(await this.assocService.mayModerateComment(userId, postId, commentId, { isGlobalAdmin }))
    ) {
      await this.assocService.refuseModeration(userId, { kind: 'comment', id: commentId, postId });
    }
    // Each descendant the delete meets is judged by the same rule: a reply in a name this moderator
    // does not moderate stays, under a tombstone of what it answered (lead, 2026-11-04).
    const comments = await this.service.commentsOfPost(postId);
    const publishers = comments.map((c) => c.associationId ?? '').filter(Boolean);
    // `isModerator` stands for the post: the door above asked the comment, and an institution's
    // moderator passes it for a comment in its name under a post it does not moderate - the
    // descendants are then judged by the publisher sets alone, as `bdeModeratesCommentSql` judges.
    const [moderatedAssociationIds, moderatedInstitutionIds, isModerator] = await Promise.all([
      this.assocService.moderatedAssociationIds(userId, publishers, { isGlobalAdmin }),
      this.assocService.moderatedInstitutionIds(userId, publishers, { isGlobalAdmin }),
      this.assocService.mayModeratePost(userId, postId, { isGlobalAdmin }),
    ]);
    const viewer: CommentViewer = {
      viewerId: userId,
      isGlobalAdmin,
      isModerator,
      managedAssociationIds: new Set(),
      moderatedAssociationIds,
      moderatedInstitutionIds,
    };
    return this.service.deleteCommentById(
      commentId,
      (c) => mayRemoveAsModerator(c, viewer),
      { userId, isGlobalAdmin },
      composeActReason(body?.reason, body?.note)
    );
  }
}
