import { Controller, Get, Headers, Param, Query, UseGuards } from '@nestjs/common';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { RouteParams } from '../common/route-params';
import { CommunityJournalService } from './community-journal.service';

/** The page size a journal read asks when the caller names none. */
const DEFAULT_PAGE = 50;

/**
 * A community's own moderation journal, under the community with the rest of its routes (never under
 * `/api/moderation/*`, the BDE's door): the service asks the community's moderator grant.
 */
@RouteParams({ workspaceId: 'uuid' })
@Controller('channels')
export class CommunityJournalController {
  constructor(private readonly journal: CommunityJournalService) {}

  /** One page of the journal, newest first, for the community's current moderators. */
  @UseGuards(NginxAuthGuard)
  @Get('workspaces/:workspaceId/moderation-journal')
  list(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string
  ) {
    return this.journal.list(workspaceId, xUserId, {
      limit: Number.parseInt(limit ?? '', 10) || DEFAULT_PAGE,
      offset: Number.parseInt(offset ?? '', 10) || 0,
    });
  }
}
