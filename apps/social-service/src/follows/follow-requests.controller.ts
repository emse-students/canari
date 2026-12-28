import {
  BadRequestException,
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  Param,
  ParseIntPipe,
  Post as HttpPost,
  Query,
  UseGuards,
} from '@nestjs/common';
import { FollowStatusesBodyDto } from './follow-bodies.dto';
import { Throttle } from '@nestjs/throttler';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { UserResourceThrottlerGuard } from '../common/guards/user-resource-throttler.guard';
import { ModerationService } from '../moderation/moderation.service';
import { FOLLOW_PAGE_MAX, FollowRequestsService } from './follow-requests.service';
import { FOLLOW_CODES, FollowsService } from './follows.service';
import { refusalBody } from '../common/refusal-body';
import { mutedRefusalBody } from '../common/refusal-codes';
import { sameSideOfReviewCohort } from '../review-cohort';
import { RouteParams } from '../common/route-params';

/**
 * Asks one account may make per minute, ALL targets together: the route's parameter is `:userId`,
 * which `UserResourceThrottlerGuard` does not read, so its bucket is the caller alone. A person
 * following a handful of people in a row stays far below; a loop - a stuck tab, a script walking
 * the directory - is stopped. The notice itself is once per pair from durable state
 * (`user_follow_notices`); this bounds the WRITES.
 */
export const FOLLOW_ASKS_PER_MINUTE = 30;

/** How many ids one `me/follow-statuses` call may carry. */
export const FOLLOW_STATUS_BATCH_MAX = 100;
/** The 400 codes of that call. */
export const FOLLOW_STATUS_BATCH_TOO_LARGE = 'FOLLOW_STATUS_BATCH_TOO_LARGE';
export const FOLLOW_STATUS_BATCH_INVALID = 'FOLLOW_STATUS_BATCH_INVALID';

/**
 * Following a PERSON, and answering who asks (WP-F1, WP-F2), under `/api/posts/...` - the prefix
 * the follow routes always had, so no client changes its URLs. Its own controller rather than more
 * routes on `PostsController`: the request answers notify through `PostNotificationsService`, which
 * `PostsModule` provides, and a follows controller inside it would make the two modules import each
 * other. Every inbox is the CALLER's (`me/...`, the caller is the header, never an id from the URL).
 *
 * Shapes no `PostsController` route has: `users/:userId/follow*` (a literal first segment) and
 * `me/follow-requests...` (two or four segments, the second a literal no post route uses).
 */
@RouteParams({ userId: 'opaque' })
@Controller('posts')
@UseGuards(NginxAuthGuard)
export class FollowRequestsController {
  constructor(
    private readonly requests: FollowRequestsService,
    private readonly follows: FollowsService,
    private readonly moderation: ModerationService
  ) {}

  /**
   * Asks to follow a user: a `pending` request the user answers (every personal account is
   * private). Answers `{ ok, status }`. A muted account may not ask: a request is a push to a
   * person, and a restricted account may not reach people (decided 2026-10-27). 404
   * FOLLOW_TARGET_NOT_FOUND when the id names no person (an association is followed through its own
   * route), 403 FOLLOW_BLOCKED across a block; throttled per caller.
   */
  @HttpPost('users/:userId/follow')
  @UseGuards(UserResourceThrottlerGuard)
  @Throttle({ default: { limit: FOLLOW_ASKS_PER_MINUTE, ttl: 60_000 } })
  async followUser(@Headers('x-user-id') xUserId: string, @Param('userId') userId: string) {
    if (userId === xUserId) {
      throw new BadRequestException(refusalBody(400, FOLLOW_CODES.self, 'Cannot follow yourself'));
    }
    if (await this.moderation.isUserMuted(xUserId)) {
      throw new ForbiddenException(mutedRefusalBody());
    }
    return this.requests.ask(xUserId, userId);
  }

  /** Unfollows a user, or withdraws a request not answered yet. */
  @Delete('users/:userId/follow')
  unfollowUser(@Headers('x-user-id') xUserId: string, @Param('userId') userId: string) {
    return this.requests.leave(xUserId, userId);
  }

  /**
   * Withdraws the caller's request to `userId` - ONLY a request nobody answered. Unlike
   * `DELETE users/:userId/follow` it never removes an accepted follow: 409 `FOLLOW_REQUEST_ANSWERED`
   * when the person accepted meanwhile, 404 `FOLLOW_REQUEST_NOT_FOUND` when there is no request
   * (refused, or already withdrawn).
   */
  @Delete('users/:userId/follow-request')
  withdrawRequest(@Headers('x-user-id') xUserId: string, @Param('userId') userId: string) {
    return this.requests.withdraw(xUserId, userId);
  }
  /**
   * Where the calling user stands with the given user: `status` is `accepted`, `pending` or `null`.
   * `following` keeps the meaning a client older than the request screens gives it - its button
   * shows the leave action - so it is true for a pending request too, and that client can withdraw
   * what it asked ([legacy-compatibility](docs/wiki/legacy-compatibility.md)).
   */
  @Get('users/:userId/follow-status')
  async getUserFollowStatus(
    @Headers('x-user-id') xUserId: string,
    @Param('userId') userId: string
  ) {
    // Across the review cohort's boundary there is no follow to report, even one written before
    // the rule (review-cohort.ts): it reads as none, as it does in every list.
    if (!sameSideOfReviewCohort(xUserId, userId)) return { following: false, status: null };
    const status = await this.follows.userFollowStatus(xUserId, userId);
    return { following: status !== null, status };
  }

  /**
   * The caller's standing with MANY users at once - `{ userIds }` in, `{ statuses: { id: status } }`
   * out, an id the caller has no row for absent (read: none). One query for a whole feed page or
   * search page (engagement WP-2); at most {@link FOLLOW_STATUS_BATCH_MAX} ids, a longer list is a
   * 400 `FOLLOW_STATUS_BATCH_TOO_LARGE` and a body that is not a list of strings a 400
   * `FOLLOW_STATUS_BATCH_INVALID`. Never more than `follow-status` says per id.
   */
  @HttpPost('me/follow-statuses')
  async statuses(@Headers('x-user-id') xUserId: string, @Body() body: FollowStatusesBodyDto) {
    const ids = body?.userIds;
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string' && id.length > 0)) {
      throw new BadRequestException(refusalBody(400, FOLLOW_STATUS_BATCH_INVALID));
    }
    if (ids.length > FOLLOW_STATUS_BATCH_MAX) {
      throw new BadRequestException(refusalBody(400, FOLLOW_STATUS_BATCH_TOO_LARGE));
    }
    return { statuses: await this.follows.userFollowStatuses(xUserId, ids as string[]) };
  }
  /**
   * The follow requests waiting for the caller's answer, newest first (`limit` at most 100). EVERY
   * follow list pages by `after`, the `cursor` of the last entry served (`follow-cursor.ts`); a
   * page shorter than `limit` is the last. `offset` is gone: an older client only ever sent 0,
   * which is the first page either way.
   */
  @Get('me/follow-requests')
  incoming(
    @Headers('x-user-id') xUserId: string,
    @Query('limit', new DefaultValuePipe(FOLLOW_PAGE_MAX), ParseIntPipe) limit: number,
    @Query('after') after?: string
  ) {
    return this.requests.incoming(xUserId, limit, after);
  }

  /** HOW MANY follow requests wait for the caller's answer - for a badge, without the list. */
  @Get('me/follow-requests/count')
  incomingCount(@Headers('x-user-id') xUserId: string) {
    return this.requests.incomingCount(xUserId);
  }

  /** The caller accepts `userId`'s request; 404 when there is none pending. */
  @HttpPost('me/follow-requests/:userId/accept')
  accept(@Headers('x-user-id') xUserId: string, @Param('userId') userId: string) {
    return this.requests.accept(xUserId, userId);
  }

  /** The caller refuses `userId`'s request: deleted, nobody told; 404 when there is none pending. */
  @HttpPost('me/follow-requests/:userId/refuse')
  refuse(@Headers('x-user-id') xUserId: string, @Param('userId') userId: string) {
    return this.requests.refuse(xUserId, userId);
  }

  /**
   * The requests the CALLER sent and nobody answered yet, newest first; each is withdrawn with
   * `DELETE users/:userId/follow`.
   */
  @Get('me/follow-requests/sent')
  sent(
    @Headers('x-user-id') xUserId: string,
    @Query('limit', new DefaultValuePipe(FOLLOW_PAGE_MAX), ParseIntPipe) limit: number,
    @Query('after') after?: string
  ) {
    return this.requests.outgoing(xUserId, limit, after);
  }

  /** The caller's own ACCEPTED followers, newest first. Nobody reads another person's list. */
  @Get('me/followers')
  followers(
    @Headers('x-user-id') xUserId: string,
    @Query('limit', new DefaultValuePipe(FOLLOW_PAGE_MAX), ParseIntPipe) limit: number,
    @Query('after') after?: string
  ) {
    return this.requests.followers(xUserId, limit, after);
  }

  /** The caller removes `userId` from their followers: deleted, nobody told; 404 if not one. */
  @Delete('me/followers/:userId')
  removeFollower(@Headers('x-user-id') xUserId: string, @Param('userId') userId: string) {
    return this.requests.removeFollower(xUserId, userId);
  }
}
