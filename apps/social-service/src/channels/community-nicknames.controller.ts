import { Body, Controller, Get, Headers, Param, Post, Put, UseGuards } from '@nestjs/common';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { RouteParams } from '../common/route-params';
import { CommunityNicknamesService } from './community-nicknames.service';
import { SetCommunityNicknameDto } from './dto/community-nickname.dto';

/**
 * A community's nicknames ("Modifier les pseudos"). Under `channels/workspaces/...` with the rest of a
 * community's routes; the rules are the service's.
 */
@RouteParams({ workspaceId: 'uuid', userId: 'opaque', reportId: 'uuid' })
@Controller('channels')
export class CommunityNicknamesController {
  constructor(private readonly nicknames: CommunityNicknamesService) {}

  /** Every nickname state of the community (set and cleared), for a member of it. */
  @UseGuards(NginxAuthGuard)
  @Get('workspaces/:workspaceId/nicknames')
  list(@Headers('x-user-id') xUserId: string, @Param('workspaceId') workspaceId: string) {
    return this.nicknames.list(workspaceId, xUserId.trim().toLowerCase());
  }

  /**
   * The pending reports of the community's nicknames, for its moderators only (decision 6) - a route
   * under the community, gated by `memberCanModerate`, never under `/api/moderation/*` (the BDE's door).
   */
  @UseGuards(NginxAuthGuard)
  @Get('workspaces/:workspaceId/nickname-reports')
  listReports(@Headers('x-user-id') xUserId: string, @Param('workspaceId') workspaceId: string) {
    return this.nicknames.listReports(workspaceId, xUserId.trim().toLowerCase());
  }

  /** A community moderator dismisses one of its pending nickname reports. */
  @UseGuards(NginxAuthGuard)
  @Post('workspaces/:workspaceId/nickname-reports/:reportId/dismiss')
  async dismissReport(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Param('reportId') reportId: string
  ) {
    await this.nicknames.dismissReport(workspaceId, xUserId, reportId);
    return { ok: true };
  }

  /** The platform admin clears a reported nickname from the global queue (recourse). */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Post('nickname-reports/:reportId/clear')
  clearReported(@Headers('x-user-id') xUserId: string, @Param('reportId') reportId: string) {
    return this.nicknames.clearReported(reportId, xUserId);
  }

  /**
   * Sets `userId`'s nickname in the community - `{ nickname: string | null }`, a value empty once
   * normalized clearing it. A moderator names anybody; a member may clear their own.
   */
  @UseGuards(NginxAuthGuard)
  @Put('workspaces/:workspaceId/nicknames/:userId')
  set(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Param('userId') userId: string,
    @Body() body: SetCommunityNicknameDto
  ) {
    return this.nicknames.set(workspaceId, xUserId, userId, body?.nickname ?? null);
  }
}
