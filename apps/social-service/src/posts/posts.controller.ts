import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Logger,
  Headers,
  Param,
  Patch,
  Post as HttpPost,
  Query,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { FeedAudienceGuard } from './feed-audience.guard';
import { Throttle } from '@nestjs/throttler';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { UserResourceThrottlerGuard } from '../common/guards/user-resource-throttler.guard';
import { PostsService } from './posts.service';
import { assertCreateKindShape } from './reel-rules';
import { resolveListFeed } from './list-feed';
import { PostInteractionsService } from './post-interactions.service';
import { mutedRefusalBody } from '../common/refusal-codes';
import { PostNotificationsService, bellPageLimit } from './post-notifications.service';
import { postPageLimit } from './post-page';
import { CLIENT_VERSION_HEADER, clientVersionOf } from '../common/client-version';
import { AssociationsService } from '../associations/associations.service';
import { withOneEventIcsSig } from '../associations/agenda-signature';
import { ModerationService } from '../moderation/moderation.service';
import { MODERATOR_REQUIRED } from '../spaces/bde-moderation';
import {
  CreatePostDto,
  ListPostsQueryDto,
  SearchCommentsQueryDto,
  SearchPostsQueryDto,
  PublishedByQueryDto,
  VotePollDto,
  AddCommentDto,
  ListCommentsQueryDto,
  AddReactionDto,
  EditCommentDto,
  LikeCommentDto,
  DeleteCommentDto,
  UpdatePostDto,
  WithdrawPostDto,
  MarkNotificationsReadDto,
  PostsByIdsDto,
} from './dto/post.dto';
import { ModerationActReasonDto } from '../moderation/dto/moderation.dto';
import { composeActReason } from '../moderation/moderation-notice';
import { RouteParams } from '../common/route-params';
import { postAreaRefusal } from '../common/post-refusal-codes';

/** The queue's withdrawals per signed-in user per minute: a long queue deleted at once fits, a loop does not. */
const WITHDRAWALS_PER_MINUTE = 60;

/** Manages post resources including reactions, comments, polls, and notifications. */
@RouteParams({
  postId: 'uuid',
  associationId: 'uuid',
  eventId: 'uuid',
  pollId: 'opaque',
  commentId: 'opaque',
  editId: 'uuid',
})
@Controller('posts')
export class PostsController {
  private readonly logger = new Logger(PostsController.name);

  constructor(
    private readonly service: PostsService,
    private readonly interactions: PostInteractionsService,
    private readonly notifications: PostNotificationsService,
    private readonly associationsService: AssociationsService,
    private readonly moderationService: ModerationService
  ) {}

  /** Throws 403 if the given user is currently muted. */
  private async assertNotMuted(userId: string): Promise<void> {
    const muted = await this.moderationService.isUserMuted(userId);
    if (muted) throw new ForbiddenException(mutedRefusalBody());
  }

  /** Returns the health status of the post service. */
  @Get('health')
  health() {
    return { service: 'post-service', status: 'ok', timestamp: new Date().toISOString() };
  }

  /**
   * Returns the notification list for the calling user - only the types the caller's build can draw,
   * read from the build it names in `X-Canari-Client-Version` (`notification-client-floor.ts`).
   */
  @UseGuards(NginxAuthGuard)
  @Get('notifications')
  getNotifications(
    @Headers('x-user-id') xUserId: string,
    @Query('limit') limit?: string,
    @Headers(CLIENT_VERSION_HEADER) clientVersion?: string
  ) {
    return this.notifications.getNotifications(
      xUserId,
      bellPageLimit(limit),
      clientVersionOf(clientVersion)
    );
  }

  /** Marks all notifications as read for the calling user. */
  @UseGuards(NginxAuthGuard)
  @HttpPost('notifications/read-all')
  markAllRead(@Headers('x-user-id') xUserId: string) {
    return this.notifications.markAllRead(xUserId);
  }

  /** Marks the named rows of the caller's bell as read: the page their tap opens was seen. */
  @UseGuards(NginxAuthGuard)
  @HttpPost('notifications/read')
  markRowsRead(@Headers('x-user-id') xUserId: string, @Body() body: MarkNotificationsReadDto) {
    return this.notifications.markRowsRead(xUserId, body.ids);
  }

  /** Marks notifications about one post as read when the post is opened. */
  @UseGuards(NginxAuthGuard)
  @HttpPost(':postId/notifications/read')
  markPostRead(@Headers('x-user-id') xUserId: string, @Param('postId') postId: string) {
    return this.notifications.markPostRead(xUserId, postId);
  }

  /**
   * The future-scheduled posts the caller may EDIT (their own, and an association's they speak
   * for), as whole feed cards, soonest first - the editors' strip at the top of `/posts`.
   */
  @UseGuards(NginxAuthGuard)
  @Get('scheduled-to-edit')
  getScheduledPostsIMayEdit(@Headers('x-user-id') xUserId: string) {
    return this.service.getScheduledPostsIMayEdit(xUserId);
  }

  /**
   * LEGACY (docs/wiki/legacy-compatibility.md): the route builds before `1.6.11` call. It answers
   * the same list as `scheduled-to-edit` - a superset of the `{ id, markdown, scheduledAt,
   * createdAt }` they read, with the association posts the caller may now edit too.
   */
  @UseGuards(NginxAuthGuard)
  @Get('my-scheduled')
  getMyScheduledPostsLegacy(@Headers('x-user-id') xUserId: string) {
    this.logger.log('[LEGACY] GET /api/posts/my-scheduled served');
    return this.service.getScheduledPostsIMayEdit(xUserId);
  }

  /**
   * The CanaReels numbers (longest reel, retention IN FORCE, "about to expire" window), so no client
   * is built carrying a copy - see `reel.constants.ts`. Declared before `:postId` like every literal
   * segment here.
   */
  @UseGuards(NginxAuthGuard)
  @Get('reel-limits')
  getReelLimits() {
    return this.service.reelLimitsInForce();
  }

  /**
   * Whether the caller may use the feed at all - the SAME SQL as `FeedAudienceGuard`, so the
   * client's redirect and the server's refusal cannot disagree (WP6b). Never refuses: an answer of
   * `false` is what the client acts on. Declared before `:postId` like every literal segment here.
   */
  @UseGuards(NginxAuthGuard)
  @Get('audience')
  async getFeedAudience(@Headers('x-user-id') xUserId: string) {
    return { inAudience: await this.service.isInFeedAudience(xUserId) };
  }

  /** The caller's own live reels, soonest expiry first, flagged when they are about to expire. */
  @UseGuards(NginxAuthGuard)
  @Get('my-reels')
  getMyReels(@Headers('x-user-id') xUserId: string) {
    return this.service.getMyReels(xUserId);
  }

  /** Returns all posts currently hidden by moderation, with their pending report count. Content moderators. */
  @UseGuards(NginxAuthGuard)
  @Get('hidden')
  async getHiddenPosts(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin: string | undefined
  ) {
    await this.assertContentModerator(xUserId, xGlobalAdmin);
    // The door is "moderates somewhere"; the list is narrowed to the caller's scope (2026-11-02).
    return this.service.getHiddenPosts({ userId: xUserId, isGlobalAdmin: xGlobalAdmin === 'true' });
  }

  /** Returns posts matching the given search query. */
  @UseGuards(NginxAuthGuard, FeedAudienceGuard)
  @Get('search')
  searchPosts(
    @Query() query: SearchPostsQueryDto,
    @Headers('x-user-id') xUserId?: string,
    @Headers('x-global-admin') xGlobalAdmin?: string
  ) {
    // The viewer is carried here for the same reason `listPosts` carries it: every row is stamped
    // with `canManage`, and a search result renders the same card as a feed row.
    const limit = postPageLimit(query.limit, 20);
    return this.service.searchPosts(
      query.q ?? '',
      limit,
      query.offset ?? 0,
      { viewerUserId: xUserId, isAdmin: xGlobalAdmin === 'true' },
      { authorId: query.authorId, associationId: query.associationId }
    );
  }

  /**
   * The comments matching the words, under the audience of the post each sits under (the universal
   * search's Commentaires section, `PostsService.searchComments`). Declared BEFORE `:postId/comments`
   * so `search` is never read as a post id.
   */
  @UseGuards(NginxAuthGuard, FeedAudienceGuard)
  @Get('search/comments')
  searchComments(
    @Query() query: SearchCommentsQueryDto,
    @Headers('x-user-id') xUserId?: string,
    @Headers('x-global-admin') xGlobalAdmin?: string
  ) {
    return this.service.searchComments(
      query.q ?? '',
      postPageLimit(query.limit, 20),
      query.offset ?? 0,
      { viewerUserId: xUserId, isAdmin: xGlobalAdmin === 'true' }
    );
  }

  /**
   * The caller's SUGGESTED POSTS (engagement WP-7, decision 8): popular posts they already see by the
   * space rule, from accounts they do not follow - feed rows, which the client places in Mon espace
   * marked "Suggestion" (at most one in every 8 items, never two in a row: L13). `me/...` is a
   * literal no post id is.
   */
  @UseGuards(NginxAuthGuard, FeedAudienceGuard)
  @Get('me/suggested-posts')
  listSuggestedPosts(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin?: string
  ) {
    return this.service.listSuggestedPosts(xUserId, xGlobalAdmin === 'true');
  }

  /**
   * The spaces an INSTITUTION's post may target (owner, 2026-11-10): every space of its own
   * audience, which the composer offers to tick and the publish checks a reach against. Only for a
   * caller who may publish as it (403), and only for an institution (400 `institution_reach_not_offered`).
   */
  @UseGuards(NginxAuthGuard)
  @Get('reach-options/:associationId')
  listInstitutionReachOptions(
    @Param('associationId') associationId: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin?: string
  ) {
    return this.service.listInstitutionReachOptions(
      associationId,
      xUserId,
      xGlobalAdmin === 'true'
    );
  }

  /**
   * THE POSTS OF ONE PUBLISHER, FOR ITS PROFILE (owner, 2026-12-05): an association's (institution
   * and campaign list alike) or a person's, newest first, only what this reader may see - the
   * feed's filters, through the same code (`PostsService.listPublishedBy`). Behind the feed's own
   * door (`FeedAudienceGuard`). Exactly one publisher is named, or 400.
   */
  @UseGuards(NginxAuthGuard, FeedAudienceGuard)
  @Get('published-by')
  listPublishedBy(
    @Query() query: PublishedByQueryDto,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin?: string
  ) {
    const associationId = query.associationId?.trim();
    const authorId = query.authorId?.trim();
    if (!associationId === !authorId) {
      // No shipped client sends this: a line, so a client that does is found by its log.
      this.logger.warn(
        `[PUBLISHED_BY] refused: ${associationId ? 'both publishers' : 'no publisher'} named - 400`
      );
      throw new BadRequestException({
        statusCode: 400,
        code: 'PUBLISHED_BY_ONE_PUBLISHER',
        message: 'Name exactly one of associationId and authorId',
      });
    }
    return this.service.listPublishedBy({
      publisher: associationId
        ? { kind: 'association', id: associationId }
        : { kind: 'person', id: authorId as string },
      viewerUserId: xUserId,
      isAdmin: xGlobalAdmin === 'true',
      limit: postPageLimit(query.limit, 20),
      cursor: query.cursor,
      withReplays: query.withReplays === true,
    });
  }

  /** Returns a paginated list of posts for the requested feed. */
  @UseGuards(NginxAuthGuard, FeedAudienceGuard)
  @Get()
  listPosts(
    @Query() query: ListPostsQueryDto,
    @Headers('x-user-id') xUserId?: string,
    @Headers('x-global-admin') xGlobalAdmin?: string
  ) {
    // LEGACY SHIM (docs/wiki/legacy-compatibility.md): `kind=reel` on `all` IS the CanaReels viewer
    // (`list-feed.ts`). At `log` level: its count is what the removal is read on.
    const { feed, legacyViewerShape } = resolveListFeed(query.feed, query.kind);
    if (legacyViewerShape) {
      this.logger.log(
        '[LEGACY] list: kind=reel on feed=all read as feed=reels (an installed client)'
      );
    }
    if ((feed === 'followed' || feed === 'foryou') && !xUserId) {
      throw new UnauthorizedException(
        postAreaRefusal('FEED_AUTH_REQUIRED', `Authentication required for ${feed} feed`)
      );
    }
    return this.service.listPosts({
      limit: postPageLimit(query.limit, 30),
      offset: query.offset ?? 0,
      feed,
      viewerUserId: xUserId,
      isAdmin: xGlobalAdmin === 'true',
      promo: query.promo,
      formation: query.formation?.trim() || undefined,
      kind: query.kind,
      multiMedia: query.multiMedia === true,
      withReplays: query.withReplays === true,
      ranked: feed === 'reels' && query.ranked === true,
      ...(feed === 'foryou' || (feed === 'reels' && query.ranked === true)
        ? { asOf: query.asOf, cursor: query.cursor }
        : {}),
    });
  }

  /** Creates a new post on behalf of the calling user or a managed association. */
  @UseGuards(NginxAuthGuard)
  @HttpPost()
  async createPost(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin: string | undefined,
    @Body() body: CreatePostDto
  ) {
    await this.assertNotMuted(xUserId);
    // The shape of the request first - a malformed reel is refused before anything is claimed.
    assertCreateKindShape(body);
    const isGlobalAdmin = xGlobalAdmin === 'true';
    if (body.associationId) {
      const canPost = await this.associationsService.canPostAs(xUserId, body.associationId, {
        isGlobalAdmin,
      });
      if (!canPost) {
        throw new BadRequestException(postAreaRefusal('POST_AS_ASSOCIATION_ROLE_REQUIRED'));
      }
    }
    // Mutually exclusive with speaking for an association, which already anonymizes its author
    // unconditionally - never trust the client to have respected that itself.
    const anonymous = !!body.anonymous && !body.associationId;
    // THE SAME FLAG REACHES BOTH HALVES OF THIS REQUEST. It decided that the write was allowed
    // above; it must also decide what the publisher is told they may do with the row it created,
    // or the one identity is read twice and disagrees with itself.
    return this.service.createPost({ ...body, authorId: xUserId, anonymous }, isGlobalAdmin);
  }

  /**
   * Association agenda entry linked to this post (same association), if configured. NO FEED GATE:
   * the post it belongs to opens by its link (`assertVisible`, below), so does its event.
   */
  @UseGuards(NginxAuthGuard)
  @Get(':postId/calendar-link')
  async getPostCalendarLink(
    @Param('postId') postId: string,
    @Headers('x-user-id') xUserId: string
  ) {
    // The event of a post the reader may not see is that post's content: same 404 as the post.
    await this.service.assertVisible(postId, xUserId, 'READ_OR_REACT');
    const linkedEvent = await this.associationsService.findCalendarEventByLinkedPost(
      postId,
      xUserId
    );
    // The detail modal opened from a post offers "add to my calendar" like the agenda's: same `icsSig`.
    return { linkedEvent: withOneEventIcsSig(linkedEvent) };
  }

  /** The reverse of the above: the post (if any) linking to this calendar event. */
  @UseGuards(NginxAuthGuard, FeedAudienceGuard)
  @Get('calendar-link/:eventId')
  async getPostLinkedToCalendarEvent(
    @Param('eventId') eventId: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin?: string
  ) {
    const linkedPost = await this.service.findPostLinkedToCalendarEvent(
      eventId,
      xUserId,
      xGlobalAdmin === 'true'
    );
    return { linkedPost };
  }

  /**
   * `POST /posts/by-ids` - the posts of MANY ids in ONE request, each answered exactly as
   * `GET /posts/:postId` would (`{ post }`, or `{ status }` for a post this reader may not see).
   *
   * WHY: a screen of shared-post bubbles or campus-trend rows read one post each, one distinct
   * address per post, which the host's crawl protection counts one by one. Same guards, same
   * per-post verdict (`getByIds` asks `getById`), so it discloses nothing the single read did not.
   * A path of its own: no `:postId` route matches `by-ids` on POST. Old clients keep the single read.
   * NO FEED GATE, as the single read: a post opens by its link outside the feed's audience (2026-12-23).
   */
  @UseGuards(NginxAuthGuard)
  @HttpPost('by-ids')
  async getPostsByIds(
    @Body() body: PostsByIdsDto,
    @Headers('x-global-admin') xGlobalAdmin?: string,
    @Headers('x-user-id') userId?: string
  ) {
    const results = await this.service.getByIds(body.ids, {
      viewerId: userId,
      isGlobalAdmin: xGlobalAdmin === 'true',
      withReplays: body.withReplays === true,
    });
    return { results };
  }

  /**
   * Returns a single post by its ID. Whoever MODERATES it (a platform admin, a BDE moderator in
   * scope - `getById` asks `mayReadToModeratePost`) reads it to moderate, hidden or outside their audience
   * included; the author may load their own post before its scheduled publication date.
   *
   * NO FEED GATE (owner, 2026-12-23): the feed's audience says who may use the FEED, and a post opens
   * by its link to any signed-in account its public admits - a staff account with no space and no
   * membership included. `getById` is the one verdict, and a 404 for whoever it refuses.
   */
  @UseGuards(NginxAuthGuard)
  @Get(':postId')
  getPost(
    @Param('postId') postId: string,
    @Headers('x-global-admin') xGlobalAdmin?: string,
    @Headers('x-user-id') userId?: string,
    @Query('withReplays') withReplays?: string
  ) {
    return this.service.getById(postId, {
      viewerId: userId,
      isGlobalAdmin: xGlobalAdmin === 'true',
      withReplays: withReplays === 'true',
    });
  }

  /**
   * Updates a post's content: its author alone (a POST_AS_ASSO holder for an association's post),
   * never a moderator nor the global admin (owner, 2026-11-02; `PostsService.assertMayEdit`).
   */
  @UseGuards(NginxAuthGuard)
  @Patch(':postId')
  updatePost(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga: string,
    @Param('postId') postId: string,
    @Body() body: UpdatePostDto
  ) {
    return this.service.updatePost(postId, xUserId, body, ga === 'true');
  }

  /**
   * The author takes back a post the app queued under a client id, whether or not its create landed:
   * the id is retired (410 on a later create), the row, if any, deleted, and the uploaded media no
   * live row cites deleted (`withdrawPost`). Only ever the caller's own post, admin or not.
   */
  @UseGuards(NginxAuthGuard)
  @HttpPost(':postId/withdraw')
  withdrawPost(
    @Headers('x-user-id') xUserId: string,
    @Param('postId') postId: string,
    @Body() body: WithdrawPostDto
  ) {
    return this.service.withdrawPost(postId, xUserId, body?.mediaIds ?? []);
  }

  /** Deletes a post: its publisher, a platform admin, or a moderator of it (`assertMayManage`). */
  @UseGuards(NginxAuthGuard)
  @Delete(':postId')
  deletePost(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin: string | undefined,
    @Param('postId') postId: string,
    @Body() body?: ModerationActReasonDto
  ) {
    // The reason is a moderator's: `deletePost` journals it only for a moderator's delete.
    return this.service.deletePost(postId, xUserId, xGlobalAdmin === 'true', {
      reason: composeActReason(body?.reason, body?.note),
    });
  }

  /**
   * Records a vote for the calling user on the specified poll option. Like every interaction that
   * ADDS something (a vote, a reaction, a comment, a like), it is refused with the read's own 404
   * on a post the caller may not see (WP6b): an id is not a permission. Taking back one's own
   * reaction or comment is not gated - it adds nothing.
   *
   * A vote is refused wherever opening the post would be (`assertMayVote`, the gate `getById`
   * uses, with the vote's grant-free audience), and the answer is the post served to this reader
   * (`serveToReader`), like every other route answering with one post.
   */
  @UseGuards(NginxAuthGuard)
  @HttpPost(':postId/polls/:pollId/vote')
  async votePoll(
    @Headers('x-user-id') xUserId: string,
    @Param('postId') postId: string,
    @Param('pollId') pollId: string,
    @Body() body: VotePollDto,
    @Headers('x-global-admin') xGlobalAdmin?: string
  ) {
    // A vote is participation: the mute covers it (moderation-authority, decision 9).
    await this.assertNotMuted(xUserId);
    await this.service.assertMayVote(postId, xUserId);
    const stored = await this.interactions.votePoll(postId, pollId, { ...body, userId: xUserId });
    return this.service.serveToReader(stored, {
      viewerId: xUserId,
      isGlobalAdmin: xGlobalAdmin === 'true',
    });
  }

  /** Adds an emoji reaction from the calling user to a post. */
  @UseGuards(NginxAuthGuard)
  @HttpPost(':postId/reactions')
  async addReaction(
    @Headers('x-user-id') xUserId: string,
    @Param('postId') postId: string,
    @Body() body: AddReactionDto
  ) {
    await this.assertNotMuted(xUserId);
    const { post } = await this.service.assertVisible(postId, xUserId, 'READ_OR_REACT');
    const answer = await this.interactions.addReaction(postId, xUserId, body.reactionType, post);
    // The stored map names who reacted: served per reader, like every other read of it. The gate above
    // opened the post to this reader (by its link too), hence `opened`.
    return this.service.serveReactionsTo(postId, xUserId, answer, true);
  }

  /** Removes the calling user's reaction from a post. */
  @UseGuards(NginxAuthGuard)
  @Delete(':postId/reactions')
  async removeReaction(@Headers('x-user-id') xUserId: string, @Param('postId') postId: string) {
    const answer = await this.interactions.removeReaction(postId, xUserId);
    // Not gated (it adds nothing), so its answer is what must not list the reactors to whoever
    // holds an id: `serveReactionsTo` hands an outsider their own entry only.
    return this.service.serveReactionsTo(postId, xUserId, answer);
  }

  /**
   * One page of comments as whole threads: `?cursor=<position>&limit=20&order=recent|oldest`. No feed
   * gate: the comments of a post opened by its link are read by the same reader (2026-12-23).
   */
  @UseGuards(NginxAuthGuard)
  @Get(':postId/comments')
  listComments(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin: string | undefined,
    @Param('postId') postId: string,
    @Query() query: ListCommentsQueryDto
  ) {
    return this.service.listComments(postId, xUserId, {
      ...query,
      isGlobalAdmin: xGlobalAdmin === 'true',
    });
  }

  /** Adds a comment from the calling user to a post. */
  @UseGuards(NginxAuthGuard)
  @HttpPost(':postId/comments')
  async addComment(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin: string | undefined,
    @Param('postId') postId: string,
    @Body() body: AddCommentDto
  ) {
    // The mute is the real account's, whatever the comment will say it is.
    await this.assertNotMuted(xUserId);
    await this.service.assertVisible(postId, xUserId, 'COMMENT');
    const isGlobalAdmin = xGlobalAdmin === 'true';
    // Speaking for an association is the right posts need, asked BEFORE anything is written: an
    // older server would have ignored the field and published under the person's own name.
    if (body.associationId) {
      const canPost = await this.associationsService.canPostAs(xUserId, body.associationId, {
        isGlobalAdmin,
      });
      if (!canPost) {
        throw new ForbiddenException(postAreaRefusal('COMMENT_AS_ASSOCIATION_FORBIDDEN'));
      }
    }
    return this.interactions.addComment(postId, { ...body, userId: xUserId }, isGlobalAdmin);
  }

  /**
   * The writer takes back a comment the app queued under a client id, whether or not its add
   * landed: the id is retired, the comment (if any) deleted, its uploaded picture deleted unless a
   * live row cites it (`withdrawComment`). Only ever the caller's own comment, admin or not.
   */
  @UseGuards(NginxAuthGuard, UserResourceThrottlerGuard)
  @Throttle({ default: { limit: WITHDRAWALS_PER_MINUTE, ttl: 60_000 } })
  @HttpPost(':postId/comments/:commentId/withdraw')
  withdrawComment(
    @Headers('x-user-id') xUserId: string,
    @Param('postId') postId: string,
    @Param('commentId') commentId: string,
    @Body() body: WithdrawPostDto
  ) {
    return this.interactions.withdrawComment(postId, commentId, xUserId, body?.mediaIds ?? []);
  }

  /**
   * The author deletes an edit the app queued, whether or not its `PATCH` landed: answers `landed`
   * (and the post as it stands when it did) after waiting for a `PATCH` of the same id in flight;
   * when it did not, the media it uploaded no live row cites are deleted (`withdrawEdit`).
   */
  @UseGuards(NginxAuthGuard, UserResourceThrottlerGuard)
  @Throttle({ default: { limit: WITHDRAWALS_PER_MINUTE, ttl: 60_000 } })
  @HttpPost(':postId/edits/:editId/withdraw')
  withdrawEdit(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga: string,
    @Param('postId') postId: string,
    @Param('editId') editId: string,
    @Body() body: WithdrawPostDto
  ) {
    return this.service.withdrawEdit(postId, editId, xUserId, body?.mediaIds ?? [], ga === 'true');
  }

  /** Toggles a like from the calling user on a specific comment, or sets it when `liked` is sent. */
  @UseGuards(NginxAuthGuard)
  @HttpPost(':postId/comments/:commentId/like')
  async likeComment(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin: string | undefined,
    @Param('postId') postId: string,
    @Param('commentId') commentId: string,
    @Body() body?: LikeCommentDto
  ) {
    // A comment like is participation, so the mute covers ADDING one (decision 9); taking one back
    // adds nothing and goes through. Which of the two this call is depends on the stored state, so
    // the verdict is read here and judged where the state is (`likeComment`'s `muted`).
    const muted = await this.moderationService.isUserMuted(xUserId);
    await this.service.assertVisible(postId, xUserId, 'COMMENT');
    return this.interactions.likeComment(postId, commentId, xUserId, xGlobalAdmin === 'true', {
      muted,
      // Absent: a toggle (old clients). Present: the state wanted, which makes a replay harmless.
      ...(typeof body?.liked === 'boolean' ? { liked: body.liked } : {}),
    });
  }

  /**
   * Updates the text of a comment the caller may edit (`commentRights`). Behind the `'COMMENT'` read:
   * the answer serves the comment (who liked it included) to a reader the comments may be withheld
   * from - a named reader's own comment, written while their switch was on. Deleting it stays open.
   * A WRITE, so never `allowHidden`: a platform admin edits their own comment only where an ordinary
   * reader could (2026-11-14, profiles-and-access.md).
   */
  @UseGuards(NginxAuthGuard)
  @Patch(':postId/comments/:commentId')
  async editComment(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin: string | undefined,
    @Param('postId') postId: string,
    @Param('commentId') commentId: string,
    @Body() body: EditCommentDto
  ) {
    await this.service.assertVisible(postId, xUserId, 'COMMENT');
    return this.interactions.editComment(
      postId,
      commentId,
      xUserId,
      body.text,
      xGlobalAdmin === 'true'
    );
  }

  /**
   * Hides a comment under a post the caller publishes (`commentHideRights`): a tombstone for readers,
   * never a delete, and silent for its writer. Behind the `'COMMENT'` read like an edit.
   */
  @UseGuards(NginxAuthGuard)
  @HttpPost(':postId/comments/:commentId/hide')
  async hideComment(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin: string | undefined,
    @Param('postId') postId: string,
    @Param('commentId') commentId: string
  ) {
    await this.service.assertVisible(postId, xUserId, 'COMMENT');
    return this.interactions.hideComment(postId, commentId, xUserId, xGlobalAdmin === 'true');
  }

  /** Shows a hidden comment again: the post's publisher, or a moderator of the comment. */
  @UseGuards(NginxAuthGuard)
  @HttpPost(':postId/comments/:commentId/restore')
  async restoreComment(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin: string | undefined,
    @Param('postId') postId: string,
    @Param('commentId') commentId: string
  ) {
    // A write: never the moderation read's `allowHidden`, like every comment write.
    await this.service.assertVisible(postId, xUserId, 'COMMENT');
    return this.interactions.restoreComment(postId, commentId, xUserId, xGlobalAdmin === 'true');
  }

  /** Deletes a comment the caller may delete (`commentRights`). */
  @UseGuards(NginxAuthGuard)
  @Delete(':postId/comments/:commentId')
  async deleteComment(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin: string | undefined,
    @Param('postId') postId: string,
    @Param('commentId') commentId: string,
    @Query('owed') owed?: string,
    @Body() body?: DeleteCommentDto
  ) {
    // Only an owed (offline) delete names what its writer saw. The MARKER is a query flag, which
    // cannot be lost with a body a proxy or a client dropped: the flag without the list is refused
    // 400, never read as a live delete (it would destroy replies nobody saw). The blocks are the
    // READER's own, asked the way the comment page asks them.
    let precondition: { seenReplyIds: string[]; blockedIds: string[] } | undefined;
    if (owed === '1') {
      if (!Array.isArray(body?.seenReplyIds)) {
        this.logger.warn(
          `[OWED] comment delete refused: flagged owed but carries no list of seen replies post=${postId.slice(0, 8)}`
        );
        throw new BadRequestException(postAreaRefusal('OWED_DELETE_NEEDS_SEEN_REPLIES'));
      }
      const { blockedIds } = await this.service.assertVisible(postId, xUserId, 'COMMENT');
      precondition = { seenReplyIds: body.seenReplyIds, blockedIds: blockedIds ?? [] };
    }
    return this.interactions.deleteComment(
      postId,
      commentId,
      xUserId,
      xGlobalAdmin === 'true',
      precondition
    );
  }

  /** Clears the anonymous flag on a post, revealing its author again. Content moderators. */
  @UseGuards(NginxAuthGuard)
  @Patch(':postId/unmask')
  async unmaskPost(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin: string | undefined,
    @Param('postId') postId: string
  ) {
    await this.assertModeratesPost(xUserId, xGlobalAdmin, postId);
    return this.service.clearAnonymousFlag(postId, {
      userId: xUserId,
      isGlobalAdmin: xGlobalAdmin === 'true',
    });
  }

  /** Refuses the caller unless they moderate SOMEWHERE - the door of the moderation lists. */
  private async assertContentModerator(
    userId: string,
    globalAdminHeader: string | undefined
  ): Promise<void> {
    const mayModerate = await this.associationsService.isContentModerator(userId, {
      isGlobalAdmin: globalAdminHeader === 'true',
    });
    if (!mayModerate) {
      throw new ForbiddenException({
        statusCode: 403,
        code: MODERATOR_REQUIRED,
        message: 'Content moderator required',
      });
    }
  }

  /**
   * Refuses the caller unless they moderate THIS post (owner, 2026-11-02): a platform admin, or a
   * BDE `MODERATE` holder whose governed spaces hold it. A BDE moderator outside its scope is a 403
   * `MODERATION_OUT_OF_SCOPE`, a caller who moderates nowhere a 403 `MODERATOR_REQUIRED` - never a
   * 401, which may log a user out.
   */
  private async assertModeratesPost(
    userId: string,
    globalAdminHeader: string | undefined,
    postId: string
  ): Promise<void> {
    const isGlobalAdmin = globalAdminHeader === 'true';
    if (await this.associationsService.mayModeratePost(userId, postId, { isGlobalAdmin })) return;
    await this.associationsService.refuseModeration(userId, { kind: 'post', id: postId });
  }

  /** Hides a post from public feeds (moderation). Content moderators. */
  @UseGuards(NginxAuthGuard)
  @Patch(':postId/hide')
  async hidePost(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin: string | undefined,
    @Param('postId') postId: string,
    @Body() body?: ModerationActReasonDto
  ) {
    await this.assertModeratesPost(xUserId, xGlobalAdmin, postId);
    return this.service.hidePostByModeration(
      postId,
      { userId: xUserId, isGlobalAdmin: xGlobalAdmin === 'true' },
      composeActReason(body?.reason, body?.note)
    );
  }

  /** Restores a moderation-hidden post back to the public feed. Content moderators. */
  @UseGuards(NginxAuthGuard)
  @Patch(':postId/unhide')
  async unhidePost(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin: string | undefined,
    @Param('postId') postId: string
  ) {
    await this.assertModeratesPost(xUserId, xGlobalAdmin, postId);
    return this.service.unhidePost(postId, {
      userId: xUserId,
      isGlobalAdmin: xGlobalAdmin === 'true',
    });
  }
}
