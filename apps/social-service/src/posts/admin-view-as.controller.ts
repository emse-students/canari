import {
  Controller,
  Get,
  Logger,
  NotFoundException,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { UserResourceThrottlerGuard } from '../common/guards/user-resource-throttler.guard';
import { RouteParams } from '../common/route-params';
import { ViewAsExplainQueryDto, ViewAsListQueryDto } from './admin-view-as.dto';
import { PostsService } from './posts.service';
import { postAreaRefusal } from '../common/post-refusal-codes';

/** Reads per admin per minute: a person checking audiences pages by hand, a loop does not. */
const READS_PER_MINUTE = 60;

/**
 * "VOIR EN TANT QUE" (owner, 2026-12-17, docs/wiki/decisions/2026-12-17/admin-view-as-member-design.md):
 * a platform admin reads the FEEDS as a member's audience draws them, to check the audience rules on
 * real data. THE WALLS, each held by a test (`admin-view-as.controller.spec.ts`):
 * - global admins only: `GlobalAdminGuard` behind `NginxAuthGuard`; the subject is `asUserId` in the
 *   query and NEVER `x-user-id` (that is the admin);
 * - GET only, and this controller imports nothing of chat, media, sessions or notifications: posts
 *   and their audience, never a message;
 * - the ONE feed implementation (`PostsService.listPostsAsMember`), no cache, no ranking snapshot,
 *   nothing marked read or counted;
 * - NO TRACE (owner: "Aucune trace, le but est juste de faire un examen de permissions"): no journal,
 *   and no log line names the admin or the member.
 */
@RouteParams({ postId: 'uuid' })
@Controller('posts/admin/view-as')
@UseGuards(NginxAuthGuard, GlobalAdminGuard, UserResourceThrottlerGuard)
export class AdminViewAsController {
  private readonly logger = new Logger(AdminViewAsController.name);

  constructor(private readonly service: PostsService) {}

  /** One page of a chronological feed, as the member is served it, each row with its `viewAsReasons`. */
  @Throttle({ default: { limit: READS_PER_MINUTE, ttl: 60_000 } })
  @Get()
  async list(@Query() query: ViewAsListQueryDto) {
    this.logger.debug(`view-as list ${query.feed}`);
    const posts = await this.service.listPostsAsMember({
      asUserId: query.asUserId,
      feed: query.feed,
      limit: query.limit ?? 20,
      offset: query.offset ?? 0,
      promo: query.promo,
      formation: query.formation?.trim() || undefined,
      withReplays: query.withReplays === true,
    });
    return { posts };
  }

  /** Why one post is, or is not, in the member's audience: the doors that open it, content-free. */
  @Throttle({ default: { limit: READS_PER_MINUTE, ttl: 60_000 } })
  @Get('post/:postId')
  async explain(@Param('postId') postId: string, @Query() query: ViewAsExplainQueryDto) {
    this.logger.debug('view-as explain one post');
    const answer = await this.service.explainPostAsMember(query.asUserId, postId);
    if (!answer) throw new NotFoundException(postAreaRefusal('POST_OR_MEMBER_NOT_FOUND'));
    return answer;
  }
}
