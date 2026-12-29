import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  Param,
  Patch,
  Post,
  Put,
  Query,
  HttpException,
  HttpStatus,
  Logger,
  UseGuards,
} from '@nestjs/common';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { RouteParams } from '../common/route-params';
import { REVALIDATE_CACHE_CONTROL } from '../common/revalidate';
import { Throttle } from '@nestjs/throttler';
import { UserResourceThrottlerGuard } from '../common/guards/user-resource-throttler.guard';
import { COMMUNITY_BOOT_READS_MAX, ChannelService, roleLabelOfBody } from './channel.service';
import {
  AcceptWorkspaceInviteDto,
  ChannelInviteDto,
  ChannelLeaveDto,
  ChannelUpdateRoleDto,
  CreateChannelDto,
  CreateWorkspaceDto,
  CreateWorkspaceInviteDto,
  type GetChannelMessagesQuery,
  PublishDistributionGroupInfoDto,
  RenameChannelDto,
  ReorderChannelsDto,
  ReorderWorkspacesDto,
  SendChannelMessageDto,
  SetChannelNotificationLevelDto,
  UpdateChannelImageDto,
  UpdateChannelAccessDto,
  UpdateWorkspaceHistoryVisibilityDto,
  UpdateWorkspaceMemberRoleDto,
  CHANNEL_NOTIFICATION_LEVELS,
  CHANNEL_WRITE_POLICIES,
} from './dto/channel.dto';
import { SetRoleLabelDto, SetRolePermissionDto } from './dto/channel-permission.dto';
import {
  AdvanceReadMarkBodyDto,
  ChannelVoteBodyDto,
  ClearWorkspaceUnreadBodyDto,
  DeleteWorkspaceBodyDto,
  MarkChannelReadBodyDto,
  PinMessageBodyDto,
  TypingBodyDto,
} from './dto/channel-bodies.dto';
import { LiveGraineSessionsDto } from './dto/live-graine-sessions.dto';
import { ConfirmSealedStateRecordDto, PutSealedStateRecordDto } from './dto/sealed-state-write.dto';
import { SealedStateService } from './sealed-state.service';
import {
  SealedStateWriterService,
  isSealedStateWriterEnabled,
} from './sealed-state-writer.service';
import { CHANNEL_MESSAGE_RETENTION_DAYS } from './channel-retention.scheduler';
import { CHANNEL_SEND_FAILED, channelAreaRefusal } from '../common/channel-refusal-codes';
import { refusalBody } from '../common/refusal-body';

/**
 * Releases one user may announce per minute. A release is one per key group a removal touched and
 * its actor could not commit - a community kick releases the community's and each private salon's -
 * so an honest burst is a handful; the bound keeps a loop from fanning events out to every member.
 */
export const REMOVAL_RELEASES_PER_MINUTE = 60;

/**
 * State record writes (PUT and confirm) one user may make per minute. An honest writer makes one
 * pair per rename, role edit or salon creation; the bound keeps a loop from fanning the record event
 * out to every member (sealed-names E2).
 */
export const STATE_RECORD_WRITES_PER_MINUTE = 30;

/**
 * Bulk key-group reads one user may ask per minute. A load asks one request per
 * {@link COMMUNITY_BOOT_READS_MAX} communities, and only when a roster pass actually runs; each one
 * fans out to every community's roster and to chat-delivery. Sized well above a restless resume,
 * far below a loop.
 */
export const KEY_GROUP_READS_PER_MINUTE = 30;

/** Manages workspace and channel resources including membership and messages. */
@RouteParams({
  channelId: 'uuid',
  workspaceId: 'uuid',
  messageId: 'uuid',
  roleId: 'uuid',
  userId: 'opaque',
  slug: 'opaque',
  token: 'opaque',
})
@Controller('channels')
export class ChannelsController {
  private readonly logger = new Logger(ChannelsController.name);

  constructor(
    private readonly service: ChannelService,
    private readonly sealedState: SealedStateService,
    private readonly sealedStateWriter: SealedStateWriterService
  ) {}

  /** Returns the health status of the channel service. */
  @Get('health')
  health() {
    return {
      service: 'channel-service',
      status: 'ok',
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * How many unread messages each of the caller's salons holds, `{ asOf, counts: { [channelId]: n } }`.
   * Declared among the single-segment routes so no `:channelId` pattern can swallow it.
   */
  @UseGuards(NginxAuthGuard)
  @Get('unread-counts')
  listUnreadCounts(@Headers('x-user-id') xUserId: string) {
    return this.service.listUnreadCounts(xUserId.trim().toLowerCase());
  }

  /**
   * Creates a new workspace owned by the calling user. What one account may create in an hour and
   * hold in all is counted from the table by the service (`community-limits.ts`).
   */
  @UseGuards(NginxAuthGuard)
  @Post('workspaces')
  createWorkspace(@Headers('x-user-id') xUserId: string, @Body() body: CreateWorkspaceDto) {
    return this.service.createWorkspace({ ...body, createdBy: xUserId.trim().toLowerCase() });
  }

  /** Returns a workspace looked up by its URL slug, with viewerCanManage computed for the caller. */
  @UseGuards(NginxAuthGuard)
  @Get('workspaces/by-slug/:slug')
  getWorkspaceBySlug(@Headers('x-user-id') xUserId: string, @Param('slug') slug: string) {
    return this.service.getWorkspaceBySlug(slug, xUserId.trim().toLowerCase());
  }

  /**
   * The same answer as `workspaces/by-slug/:slug`, looked up by the community's id (sealed names,
   * slice E2d). Declared AFTER by-slug so a slug named `detail` still reaches by-slug.
   */
  @UseGuards(NginxAuthGuard)
  @Get('workspaces/:workspaceId/detail')
  getWorkspaceDetailById(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string
  ) {
    return this.service.getWorkspaceDetailById(workspaceId, xUserId.trim().toLowerCase());
  }

  /** Returns all workspaces the calling user belongs to. */
  @UseGuards(NginxAuthGuard)
  @Get('workspaces/user/me')
  listWorkspaces(@Headers('x-user-id') xUserId: string) {
    return this.service.listWorkspacesForUser(xUserId.trim().toLowerCase());
  }

  /**
   * The salon listing of several communities in one answer (`?ids=a,b,c`, at most
   * {@link COMMUNITY_BOOT_READS_MAX}): database reads only, so the salon rows never wait on
   * chat-delivery. NOT the key-group reference: that one is read after MLS is ready (see the
   * service method). Each item carries its own refusal, so one refused community never fails the
   * rest. The per-community routes stay, for the clients that predate this one.
   */
  @UseGuards(NginxAuthGuard)
  @Get('workspaces/boot-reads')
  listCommunityBootReads(@Headers('x-user-id') xUserId: string, @Query('ids') ids?: string) {
    return this.service.listCommunityBootReads(xUserId.trim().toLowerCase(), parseBatchIds(ids));
  }

  /**
   * The key-group version of several communities in one answer (`?ids=a,b,c`, at most
   * {@link COMMUNITY_BOOT_READS_MAX}): a digest of the key-group reference and the roster a roster
   * pass reads, so a device whose last converged pass started from the same digest skips both reads
   * (`ChannelService.listKeyGroupVersions`). Each item also carries `salons`, the same digest for
   * every private salon of the community this user reads. A client older than this route never asks
   * it, one older than `salons` ignores it; a client newer than the server meets a 404 (or no
   * `salons`) and runs those passes, as before.
   */
  @UseGuards(NginxAuthGuard)
  @Get('workspaces/key-group-versions')
  listKeyGroupVersions(@Headers('x-user-id') xUserId: string, @Query('ids') ids?: string) {
    return this.service.listKeyGroupVersions(xUserId.trim().toLowerCase(), parseBatchIds(ids));
  }

  /**
   * The key-group reads of several communities in one answer (`?ids=a,b,c`, at most
   * {@link COMMUNITY_BOOT_READS_MAX}): per community the key group's reference, the roster and the
   * revocation listing, so a cold roster pass does not read three serial routes per community
   * (`ChannelService.listKeyGroupReads`). A client older than this route never asks it; one newer
   * than the server meets a 404 and reads the three routes, as before.
   */
  @UseGuards(NginxAuthGuard, UserResourceThrottlerGuard)
  @Throttle({ default: { limit: KEY_GROUP_READS_PER_MINUTE, ttl: 60_000 } })
  @Get('workspaces/key-group-reads')
  listKeyGroupReads(@Headers('x-user-id') xUserId: string, @Query('ids') ids?: string) {
    return this.service.listKeyGroupReads(xUserId.trim().toLowerCase(), parseBatchIds(ids));
  }

  /** Persists the order of a community's salons for every member. Needs MANAGE_CHANNEL. */
  @UseGuards(NginxAuthGuard)
  @Patch('workspaces/:workspaceId/channels/reorder')
  reorderChannels(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Body() body: ReorderChannelsDto
  ) {
    return this.service.reorderChannels(workspaceId, xUserId.trim().toLowerCase(), body.orderedIds);
  }

  /**
   * "Marquer tout comme lu" on a community: empties the caller's unread count of every salon they
   * may read in it, up to `upTo` (epoch ms, the server clock), in one call. Moves the caller's
   * private `clearedMarks`, never the read mark other members see as "Lu par".
   * `{ cleared: { [channelId]: at } }` names the salons that moved.
   */
  @UseGuards(NginxAuthGuard)
  @Post('workspaces/:workspaceId/unread/clear')
  clearWorkspaceUnread(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Body() body: ClearWorkspaceUnreadBodyDto
  ) {
    return this.service.clearWorkspaceUnread(
      workspaceId,
      xUserId.trim().toLowerCase(),
      Number(body?.upTo)
    );
  }

  /** Persists the calling user's personal top-to-bottom order for their communities. */
  @UseGuards(NginxAuthGuard)
  @Patch('workspaces/reorder')
  reorderWorkspaces(@Headers('x-user-id') xUserId: string, @Body() body: ReorderWorkspacesDto) {
    return this.service.reorderWorkspacesForUser(xUserId.trim().toLowerCase(), body.orderedIds);
  }

  /**
   * The community's Graine key-distribution group, with the latest GroupInfo published on it.
   *
   * Served by THIS service and not by chat-delivery because the answer is authorized by community
   * membership, which only lives here; chat-delivery's own MLS routes gate on a `dm_group_members`
   * row, and a distribution group has none by construction. See
   * `docs/wiki/protocols/channel-encryption.md`.
   *
   * `?deviceId=` asks for that device's OWN seat in the same answer, read after the base, so a
   * joiner never judges a base against a seat older than it (section 20, one door at a time).
   */
  @UseGuards(NginxAuthGuard)
  @Get('workspaces/:workspaceId/distribution-group')
  @Header('Cache-Control', REVALIDATE_CACHE_CONTROL)
  getDistributionGroup(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Query('deviceId') deviceId?: string
  ) {
    return this.service.getDistributionGroupForMember(
      workspaceId,
      xUserId.trim().toLowerCase(),
      deviceId
    );
  }

  /** Publishes the GroupInfo a member just committed on the community's distribution group. */
  @UseGuards(NginxAuthGuard)
  @Post('workspaces/:workspaceId/distribution-group/group-info')
  publishDistributionGroupInfo(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Body() body: PublishDistributionGroupInfoDto
  ) {
    if (typeof body?.groupInfo !== 'string' || body.groupInfo.length === 0) {
      throw new HttpException(
        channelAreaRefusal('DISTRIBUTION_GROUP_INFO_MISSING'),
        HttpStatus.BAD_REQUEST
      );
    }
    if (!Number.isInteger(body?.baseEpoch) || body.baseEpoch < 0) {
      throw new HttpException(
        channelAreaRefusal('DISTRIBUTION_BASE_EPOCH_INVALID'),
        HttpStatus.BAD_REQUEST
      );
    }
    if (typeof body?.deviceId !== 'string' || body.deviceId.length === 0) {
      throw new HttpException(
        channelAreaRefusal('DISTRIBUTION_DEVICE_ID_MISSING'),
        HttpStatus.BAD_REQUEST
      );
    }
    return this.service.publishDistributionGroupInfoForMember(
      workspaceId,
      xUserId.trim().toLowerCase(),
      body.groupInfo,
      body.baseEpoch,
      body.deviceId
    );
  }

  /**
   * A PRIVATE salon's own Graine key-distribution group, with the latest GroupInfo published on it.
   *
   * The salon-scoped twin of the workspace route above, and the reason a private salon's seeds stop
   * being sealed to the whole community. Authorized by `canAccessChannel`, which since 2026-08-19
   * is `allowedUsers` and nothing else - an administrator must have joined the salon explicitly to
   * be served this, because the GroupInfo IS the capability to external-join.
   *
   * A public salon is refused here rather than answered with the community's group: it has none of
   * its own, on purpose, and pretending otherwise would hide the distinction from the client.
   * `?deviceId=` as on the workspace route.
   */
  @UseGuards(NginxAuthGuard)
  @Get(':channelId/distribution-group')
  @Header('Cache-Control', REVALIDATE_CACHE_CONTROL)
  getChannelDistributionGroup(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Query('deviceId') deviceId?: string
  ) {
    return this.service.getChannelDistributionGroupForMember(
      channelId,
      xUserId.trim().toLowerCase(),
      deviceId
    );
  }

  /**
   * Where each named Graine session becomes readable for ONE member - the floor a seed travels with.
   *
   * Asked by the member ANSWERING a seed repair, never by the one asking, and it names the person
   * the seed is for rather than the person fetching it: the arrival that draws the floor and the
   * message dates it is drawn against are both this server's own columns, so nothing the answerer
   * or the requester says can move the result. Two devices asking the same question of the same
   * state get the same number.
   *
   * `sessions` is comma-separated, like every other list this controller takes. A session absent
   * from the answer has nothing readable by that member and must be withheld whole - which is why
   * absence, rather than a zero, is what carries it.
   */
  @UseGuards(NginxAuthGuard)
  @Get(':channelId/graine/history-floor')
  getGraineHistoryFloor(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Query('forUser') forUser: string,
    @Query('sessions') sessions: string
  ) {
    const forUserId = String(forUser ?? '')
      .trim()
      .toLowerCase();
    if (!forUserId) {
      throw new HttpException(
        channelAreaRefusal('DISTRIBUTION_FOR_USER_MISSING'),
        HttpStatus.BAD_REQUEST
      );
    }
    const sessionIds = String(sessions ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    return this.service.getGraineHistoryFloors(
      channelId,
      xUserId.trim().toLowerCase(),
      forUserId,
      sessionIds
    );
  }

  /** Publishes the GroupInfo a reader just committed on a private salon's distribution group. */
  @UseGuards(NginxAuthGuard)
  @Post(':channelId/distribution-group/group-info')
  publishChannelDistributionGroupInfo(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Body() body: PublishDistributionGroupInfoDto
  ) {
    if (typeof body?.groupInfo !== 'string' || body.groupInfo.length === 0) {
      throw new HttpException(
        channelAreaRefusal('DISTRIBUTION_GROUP_INFO_MISSING'),
        HttpStatus.BAD_REQUEST
      );
    }
    if (!Number.isInteger(body?.baseEpoch) || body.baseEpoch < 0) {
      throw new HttpException(
        channelAreaRefusal('DISTRIBUTION_BASE_EPOCH_INVALID'),
        HttpStatus.BAD_REQUEST
      );
    }
    if (typeof body?.deviceId !== 'string' || body.deviceId.length === 0) {
      throw new HttpException(
        channelAreaRefusal('DISTRIBUTION_DEVICE_ID_MISSING'),
        HttpStatus.BAD_REQUEST
      );
    }
    return this.service.publishChannelDistributionGroupInfoForMember(
      channelId,
      xUserId.trim().toLowerCase(),
      body.groupInfo,
      body.baseEpoch,
      body.deviceId
    );
  }

  /**
   * Puts an administrator into a private salon explicitly, so they appear in its roster and are
   * served its seeds.
   *
   * There is no silent bypass any more: `workspace.manage` shows an admin that the salon EXISTS,
   * and this route is how they enter it. Deliberately visible in the member list and deliberately
   * silent in the transcript - see the service method for why.
   */
  @UseGuards(NginxAuthGuard)
  @Post(':channelId/join-as-admin')
  joinPrivateChannelAsAdmin(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string
  ) {
    return this.service.joinPrivateChannelAsAdmin(channelId, xUserId.trim().toLowerCase());
  }

  /**
   * Returns the community's one live invite link, minting it if there is none (requires
   * INVITE_USERS / MANAGE_WORKSPACE). `rotate: true` revokes the live token and mints its
   * replacement - it is the only way to get a new one, so opening the panel cannot invalidate a
   * link somebody already shared.
   */
  @UseGuards(NginxAuthGuard)
  @Post('workspaces/:workspaceId/invites')
  createWorkspaceInvite(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Body() body: CreateWorkspaceInviteDto
  ) {
    return this.service.createWorkspaceInvite(
      workspaceId,
      xUserId.trim().toLowerCase(),
      body ?? {}
    );
  }

  /** Preview of an invite link (community name/image) shown before joining. */
  @UseGuards(NginxAuthGuard)
  @Get('invites/:token')
  getInvitePreview(@Param('token') token: string) {
    return this.service.getWorkspaceInvitePreview(token);
  }

  /**
   * Joins the calling user into the community behind an invite link, keeping the admission voucher
   * the joiner built from the link's fragment when it sent one (channel-encryption section 25).
   */
  @UseGuards(NginxAuthGuard)
  @Post('invites/:token/accept')
  acceptInvite(
    @Headers('x-user-id') xUserId: string,
    @Param('token') token: string,
    @Body() body: AcceptWorkspaceInviteDto
  ) {
    return this.service.acceptWorkspaceInvite(
      token,
      xUserId.trim().toLowerCase(),
      body?.admissionVoucher
    );
  }

  /** Creates a new channel inside a workspace. */
  @UseGuards(NginxAuthGuard)
  @Post()
  createChannel(@Headers('x-user-id') xUserId: string, @Body() body: CreateChannelDto) {
    return this.service.createChannel({ ...body, actorUserId: xUserId.trim().toLowerCase() });
  }

  /** Returns all channels in a workspace that the calling user has access to. */
  @UseGuards(NginxAuthGuard)
  @Get('workspace/:workspaceId/user/me')
  listChannels(@Headers('x-user-id') xUserId: string, @Param('workspaceId') workspaceId: string) {
    return this.service.listChannelsForUser(workspaceId, xUserId.trim().toLowerCase());
  }

  /** Invites a target user to a channel on behalf of the calling user. */
  @UseGuards(NginxAuthGuard)
  @Post(':channelId/members/invite')
  invite(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Body() body: ChannelInviteDto
  ) {
    const actorUserId = xUserId.trim().toLowerCase();
    return this.service.inviteToChannel(channelId, {
      ...body,
      targetUserId: body.targetUserId?.trim().toLowerCase(),
      actorUserId,
    });
  }

  /** Removes the calling user from the specified channel. */
  @UseGuards(NginxAuthGuard)
  @Post(':channelId/members/leave')
  leave(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Body() body: ChannelLeaveDto
  ) {
    return this.service.leaveChannel(channelId, {
      ...body,
      userId: xUserId.trim().toLowerCase(),
    });
  }

  /** Updates the role of a channel member. */
  @UseGuards(NginxAuthGuard)
  @Post(':channelId/members/role')
  updateMemberRole(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Body() body: ChannelUpdateRoleDto
  ) {
    return this.service.updateMemberRole(channelId, {
      ...body,
      actorUserId: xUserId.trim().toLowerCase(),
    });
  }

  /** Removes a member from a specific channel (not the workspace). Requires MANAGE_WORKSPACE or MANAGE_CHANNELS permission. */
  @UseGuards(NginxAuthGuard)
  @Delete(':channelId/members/:userId')
  removeMemberFromChannel(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Param('userId') userId: string,
    @Query('actorDevice') actorDevice?: string
  ) {
    // `actorDevice`: the actor's device that commits the key-group Remove (`committingDevice`).
    return this.service.removeMemberFromChannel(
      channelId,
      userId.trim().toLowerCase(),
      xUserId.trim().toLowerCase(),
      actorDevice
    );
  }

  /**
   * The actor of a private-salon revoke RELEASES the key-group Remove it claimed and could not
   * commit (`releaseRemoval`): the salon's remaining members elect a committer on this event only.
   * Throttled per user ({@link REMOVAL_RELEASES_PER_MINUTE}).
   */
  @UseGuards(NginxAuthGuard, UserResourceThrottlerGuard)
  @Throttle({ default: { limit: REMOVAL_RELEASES_PER_MINUTE, ttl: 60_000 } })
  @Post(':channelId/members/:userId/removal-released')
  releaseChannelRemoval(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Param('userId') userId: string,
    @Query('actorDevice') actorDevice?: string
  ) {
    return this.service.releaseChannelRemoval(
      channelId,
      userId.trim().toLowerCase(),
      xUserId.trim().toLowerCase(),
      actorDevice
    );
  }

  /**
   * Returns the channel's own members. `?scope=workspace` returns the whole community roster
   * instead - needed by the settings panel to offer people who are not in the channel yet.
   * `?presence=1` adds each member's `online` flag (Graine repair election).
   */
  @UseGuards(NginxAuthGuard)
  @Get(':channelId/members')
  @Header('Cache-Control', REVALIDATE_CACHE_CONTROL)
  listChannelMembers(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Query('scope') scope?: string,
    @Query('presence') presence?: string
  ) {
    return this.service.listChannelMembers(
      channelId,
      xUserId.trim().toLowerCase(),
      scope === 'workspace' ? 'workspace' : 'channel',
      presence === '1'
    );
  }

  /** Removes the calling user from a workspace. */
  @UseGuards(NginxAuthGuard)
  @Post('workspaces/:workspaceId/leave')
  leaveWorkspace(@Headers('x-user-id') xUserId: string, @Param('workspaceId') workspaceId: string) {
    return this.service.leaveWorkspace(workspaceId, xUserId.trim().toLowerCase());
  }

  /**
   * Deletes a whole community for every member, irreversibly. Requires MANAGE_WORKSPACE
   * (admin-only) AND `confirmationName` equal to the community's name - see
   * {@link ChannelService.deleteWorkspace} for why the name is checked on the server and not
   * only in the dialog. Declared before `DELETE :channelId` for readability; the two never
   * collide because this path carries two segments.
   *
   * The body is read defensively: a DELETE with no body at all is what an older client sends,
   * and it must reach the name check and be refused there rather than crash on a missing field.
   */
  @UseGuards(NginxAuthGuard)
  @Delete('workspaces/:workspaceId')
  deleteWorkspace(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Body() body?: DeleteWorkspaceBodyDto
  ) {
    return this.service.deleteWorkspace(
      workspaceId,
      xUserId.trim().toLowerCase(),
      body?.confirmationName ?? ''
    );
  }

  /** Kicks a member from a workspace (removes from all channels). Requires MANAGE_WORKSPACE, MANAGE_CHANNEL, or KICK_MEMBERS permission. */
  @UseGuards(NginxAuthGuard)
  @Delete('workspaces/:workspaceId/members/:userId')
  kickFromWorkspace(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Param('userId') userId: string,
    @Query('actorDevice') actorDevice?: string
  ) {
    return this.service.kickFromWorkspace(
      workspaceId,
      userId.trim().toLowerCase(),
      xUserId.trim().toLowerCase(),
      actorDevice
    );
  }

  /**
   * The actor of a community kick RELEASES the key-group Remove it claimed and could not commit
   * (`releaseRemoval`): the community's remaining members elect a committer on this event only.
   * Throttled per user ({@link REMOVAL_RELEASES_PER_MINUTE}).
   */
  @UseGuards(NginxAuthGuard, UserResourceThrottlerGuard)
  @Throttle({ default: { limit: REMOVAL_RELEASES_PER_MINUTE, ttl: 60_000 } })
  @Post('workspaces/:workspaceId/members/:userId/removal-released')
  releaseWorkspaceRemoval(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Param('userId') userId: string,
    @Query('actorDevice') actorDevice?: string
  ) {
    return this.service.releaseWorkspaceRemoval(
      workspaceId,
      userId.trim().toLowerCase(),
      xUserId.trim().toLowerCase(),
      actorDevice
    );
  }

  /** Sets a workspace member's role (workspace-level). Requires MANAGE_WORKSPACE or MANAGE_ROLES. */
  @UseGuards(NginxAuthGuard)
  @Patch('workspaces/:workspaceId/members/:userId/role')
  updateWorkspaceMemberRole(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Param('userId') userId: string,
    @Body() body: UpdateWorkspaceMemberRoleDto
  ) {
    return this.service.updateWorkspaceMemberRole(
      workspaceId,
      userId.trim().toLowerCase(),
      body.roleName,
      xUserId.trim().toLowerCase()
    );
  }

  /** Updates the cover image of a workspace. */
  @UseGuards(NginxAuthGuard)
  @Patch('workspaces/:workspaceId/image')
  async updateWorkspaceImage(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Body() body: UpdateChannelImageDto
  ) {
    return await this.service.updateWorkspaceImage(
      workspaceId,
      xUserId.trim().toLowerCase(),
      body.mediaId
    );
  }

  /**
   * Returns the whole community roster, for a caller holding no channel id (Graine history).
   * `?presence=1` adds each member's `online` flag.
   */
  @UseGuards(NginxAuthGuard)
  @Get('workspaces/:workspaceId/members')
  @Header('Cache-Control', REVALIDATE_CACHE_CONTROL)
  listWorkspaceMembers(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Query('presence') presence?: string
  ) {
    return this.service.listWorkspaceMembers(
      workspaceId,
      xUserId.trim().toLowerCase(),
      presence === '1'
    );
  }

  /** Sets what this community lets a newcomer read (`shared` or `joined`). */
  @UseGuards(NginxAuthGuard)
  @Patch('workspaces/:workspaceId/history-visibility')
  async updateWorkspaceHistoryVisibility(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Body() body: UpdateWorkspaceHistoryVisibilityDto
  ) {
    return await this.service.updateWorkspaceHistoryVisibility(
      workspaceId,
      xUserId.trim().toLowerCase(),
      body.historyVisibility
    );
  }

  /** Returns the channel's access settings (isPrivate, allowedUsers, writePolicy, accessRevision). Readers only. */
  @UseGuards(NginxAuthGuard)
  @Get(':channelId/access')
  getChannelAccess(@Headers('x-user-id') xUserId: string, @Param('channelId') channelId: string) {
    return this.service.getChannelAccess(channelId, xUserId.trim().toLowerCase());
  }

  /**
   * Updates the channel's isPrivate flag, allowedUsers list, and write policy (who may post), at the
   * `baseAccessRevision` the caller read (a stale one answers `409 CHANNEL_ACCESS_CHANGED`).
   */
  @UseGuards(NginxAuthGuard)
  @Patch(':channelId/access')
  updateChannelAccess(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Body() body: UpdateChannelAccessDto
  ) {
    if (body.writePolicy && !CHANNEL_WRITE_POLICIES.includes(body.writePolicy)) {
      throw new HttpException(channelAreaRefusal('WRITE_POLICY_INVALID'), HttpStatus.BAD_REQUEST);
    }
    const base = body.baseAccessRevision;
    if (base !== undefined && !(Number.isSafeInteger(base) && base >= 0)) {
      throw new HttpException(
        channelAreaRefusal('BASE_ACCESS_REVISION_INVALID'),
        HttpStatus.BAD_REQUEST
      );
    }
    return this.service.updateChannelAccess(
      channelId,
      xUserId.trim().toLowerCase(),
      body.isPrivate,
      body.allowedUserIds ?? [],
      body.writePolicy,
      base
    );
  }

  /** Renames a channel. */
  @UseGuards(NginxAuthGuard)
  @Patch(':channelId')
  renameChannel(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Body() body: RenameChannelDto
  ) {
    return this.service.renameChannel(channelId, xUserId.trim().toLowerCase(), body.name);
  }

  /**
   * Deletes the specified channel outright - its row, its messages and its key-distribution group.
   *
   * It archived until 2026-08-20, behind this same verb and this same client wording. See
   * {@link ChannelService.deleteChannel} for why hiding a salon whose seeds had just been destroyed
   * was the worse of the two.
   */
  @UseGuards(NginxAuthGuard)
  @Delete(':channelId')
  deleteChannel(@Headers('x-user-id') xUserId: string, @Param('channelId') channelId: string) {
    return this.service.deleteChannel(channelId, xUserId.trim().toLowerCase());
  }

  /** Sends an encrypted message to a channel. */
  @UseGuards(NginxAuthGuard)
  @Post(':channelId/messages')
  async sendMessage(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Body() body: SendChannelMessageDto
  ) {
    const userId = xUserId.trim().toLowerCase();
    try {
      return await this.service.sendMessage(channelId, { ...body, senderId: userId });
    } catch (err: any) {
      // A refusal the service TYPED goes out as it was thrown: rebuilding it from `status` and
      // `message` dropped its `code`, and a client left to tell CHANNEL_SEED_FRAME_GROUP_MISMATCH
      // from CHANNEL_SESSION_REQUIRED by their prose is the branch-on-a-message this repo forbids.
      if (err instanceof HttpException) throw err;
      this.logger.error(`[CHANNEL] send failed channel=${channelId}: ${err?.message ?? err}`);
      throw new HttpException(
        refusalBody(err.status || 500, CHANNEL_SEND_FAILED, err.message || 'Internal server error'),
        err.status ? Number(err.status) : HttpStatus.INTERNAL_SERVER_ERROR
      );
    }
  }

  /** Broadcasts an ephemeral "typing" signal to channel members (not persisted). */
  @UseGuards(NginxAuthGuard)
  @Post(':channelId/typing')
  async typing(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Body() body: TypingBodyDto
  ) {
    await this.service.publishTyping(
      channelId,
      xUserId.trim().toLowerCase(),
      body?.typing !== false
    );
    return { ok: true };
  }

  /** Returns the calling user's push notification level for a channel (all | mentions | none). */
  @UseGuards(NginxAuthGuard)
  @Get(':channelId/notification-level')
  getNotificationLevel(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string
  ) {
    return this.service.getNotificationLevel(channelId, xUserId.trim().toLowerCase());
  }

  /** Sets the calling user's push notification level for a channel (all | mentions | none). */
  @UseGuards(NginxAuthGuard)
  @Patch(':channelId/notification-level')
  setNotificationLevel(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Body() body: SetChannelNotificationLevelDto
  ) {
    if (!CHANNEL_NOTIFICATION_LEVELS.includes(body?.level)) {
      throw new HttpException(
        channelAreaRefusal('NOTIFICATION_LEVEL_INVALID'),
        HttpStatus.BAD_REQUEST
      );
    }
    return this.service.setNotificationLevel(channelId, xUserId.trim().toLowerCase(), body.level);
  }

  /** Pins or unpins a message in a channel (broadcasts a channel.pin event). */
  @UseGuards(NginxAuthGuard)
  @Post(':channelId/messages/:messageId/pin')
  async pinMessage(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Param('messageId') messageId: string,
    @Body() body: PinMessageBodyDto
  ) {
    await this.service.setMessagePinned(
      channelId,
      messageId,
      xUserId.trim().toLowerCase(),
      body?.pinned !== false
    );
    return { ok: true };
  }

  /** Deletes a channel message: own message always, someone else's with `channel.moderate`. */
  @UseGuards(NginxAuthGuard)
  @Delete(':channelId/messages/:messageId')
  deleteChannelMessage(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Param('messageId') messageId: string
  ) {
    return this.service.deleteChannelMessage(channelId, messageId, xUserId.trim().toLowerCase());
  }

  /** Records the caller's vote on a poll message (empty optionIds retracts the vote). */
  @UseGuards(NginxAuthGuard)
  @Post(':channelId/messages/:messageId/poll/vote')
  votePoll(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Param('messageId') messageId: string,
    @Body() body: ChannelVoteBodyDto
  ) {
    return this.service.votePoll(
      channelId,
      messageId,
      xUserId.trim().toLowerCase(),
      Array.isArray(body?.optionIds) ? body.optionIds : []
    );
  }

  /** Closes a poll now (author or moderator only): forces the deadline and unpins it. */
  @UseGuards(NginxAuthGuard)
  @Patch(':channelId/messages/:messageId/poll/close')
  closePoll(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Param('messageId') messageId: string
  ) {
    return this.service.closePoll(channelId, messageId, xUserId.trim().toLowerCase());
  }

  /** Returns the IDs of the pinned messages in a channel. */
  @UseGuards(NginxAuthGuard)
  @Get(':channelId/pins')
  listPins(@Headers('x-user-id') xUserId: string, @Param('channelId') channelId: string) {
    return this.service.listPinnedMessageIds(channelId, xUserId.trim().toLowerCase());
  }

  /**
   * Signals that the caller has read a channel, fanning out a silent `channel_read` push to the
   * caller's OTHER devices so they clear the channel's notification (cross-device read-state sync).
   */
  @UseGuards(NginxAuthGuard)
  @Post(':channelId/read')
  async markRead(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Body() body?: MarkChannelReadBodyDto
  ) {
    const at = typeof body?.at === 'number' ? body.at : undefined;
    await this.service.markChannelRead(channelId, xUserId.trim().toLowerCase(), at);
    return { ok: true };
  }

  /**
   * The salon's read receipt: raises how far the caller has read it to `at` (the newest read
   * message's instant, epoch ms; `serverAt` is that row's own `createdAt` when the client knows it) and tells the salon's readers when it moved. `{ at: null }` = unchanged.
   */
  @UseGuards(NginxAuthGuard)
  @Post(':channelId/read-mark')
  async advanceReadMark(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Body() body: AdvanceReadMarkBodyDto
  ) {
    const moved = await this.service.advanceChannelReadMark(
      channelId,
      xUserId.trim().toLowerCase(),
      Number(body?.at),
      body?.serverAt === undefined || body?.serverAt === null ? undefined : Number(body.serverAt)
    );
    return { at: moved?.at ?? null };
  }

  /**
   * ONE salon's unread count, in the batch's own answer shape (`{ asOf, counts, muted, ... }`
   * restricted to `:channelId`): what a live frame naming a salon re-reads instead of every salon.
   * A salon the caller may not read is absent from `counts`, exactly as in the batch.
   */
  @UseGuards(NginxAuthGuard)
  @Get(':channelId/unread-count')
  getSalonUnreadCount(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string
  ) {
    return this.service.listUnreadCounts(xUserId.trim().toLowerCase(), channelId.toLowerCase());
  }

  /** Every current reader's read mark on the salon, `{ [userId]: epochMs }`. */
  @UseGuards(NginxAuthGuard)
  @Get(':channelId/read-marks')
  listReadMarks(@Headers('x-user-id') xUserId: string, @Param('channelId') channelId: string) {
    return this.service.listChannelReadMarks(channelId, xUserId.trim().toLowerCase());
  }

  /** Returns recent messages for a channel accessible to the calling user. */
  @UseGuards(NginxAuthGuard)
  @Get(':channelId/messages')
  listMessages(
    @Headers('x-user-id') xUserId: string,
    @Param('channelId') channelId: string,
    @Query() query: GetChannelMessagesQuery
  ) {
    const limit = query.limit ? Math.min(Number(query.limit), 200) : 100;
    const before =
      typeof query.before === 'string' && query.before.trim() ? query.before.trim() : undefined;
    return this.service.listMessages(channelId, xUserId.trim().toLowerCase(), limit, before);
  }

  // ═══════════════════════════════════════════════════════════════════
  // ROLE BASE PERMISSIONS
  // ═══════════════════════════════════════════════════════════════════

  /** Fetches a role's base permissions at the workspace level. */
  @UseGuards(NginxAuthGuard)
  @Get('roles/:roleId/permissions')
  getRolePermissions(@Headers('x-user-id') xUserId: string, @Param('roleId') roleId: string) {
    return this.service.getRoleBasePermissions(roleId, xUserId.trim().toLowerCase());
  }

  /**
   * Of the Graine sessions this device holds, which ones still have messages on the server.
   *
   * The device forgets the rest. This is what keeps the seeds' retention window IDENTICAL to the
   * messages' one without a second clock: the answer is derived from the rows that actually exist,
   * so a pinned message the sweep kept also keeps its seed, and a message deleted for any other
   * reason releases it. A POST because the id list is the request, not an addressable resource.
   *
   * `retentionDays` travels back with the answer. The device needs it for one thing only -
   * refusing to drop a session younger than the window, which cannot have lost its messages to the
   * purge and may simply have none yet. The client holds a FLOOR equal to
   * {@link CHANNEL_MESSAGE_RETENTION_DAYS} (`GRAINE_RETENTION_FLOOR_DAYS`, pinned equal by a test)
   * and never sweeps with less, so this answer may lengthen a device's seed lifetime but never
   * shorten it. Sending DAYS rather than a cutoff instant keeps both sides of the comparison on the
   * device's own clock.
   */
  @UseGuards(NginxAuthGuard)
  @Post('graine/live-sessions')
  liveGraineSessions(
    @Headers('x-user-id') xUserId: string,
    @Body() body: LiveGraineSessionsDto
  ): Promise<{ live: string[]; retentionDays: number }> {
    const user = xUserId.trim().toLowerCase();
    const sessionIds = body.sessionIds ?? [];
    // A session named by a message is live (as always); so is the session of a CURRENT sealed state
    // record the caller may read, which no message ever names (sealed-names, slice E1).
    return Promise.all([
      this.service.liveGraineSessions(user, sessionIds),
      this.sealedState.liveStateSessions(user, sessionIds),
    ]).then(([byMessage, byRecord]) => ({
      live: [...new Set([...byMessage, ...byRecord])],
      retentionDays: CHANNEL_MESSAGE_RETENTION_DAYS,
    }));
  }

  /**
   * The sealed state records (sealed-names, slice E1) of a community the caller may read: the
   * community's and roles' records for a member, a salon's under the salon's own readability.
   * Ciphertext only, plus what a writer seals against: the plaintext revisions, and whether the
   * server accepts a write at all (`writerEnabled`, the deploy switch), so no client learns it by
   * failing a PUT. `myPending` is the caller's OWN unconfirmed rows (kind, channelId, counter,
   * sessionId; no ciphertext, none of anyone else's).
   */
  @UseGuards(NginxAuthGuard)
  @Get('workspace/:workspaceId/state-records')
  async listStateRecords(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string
  ) {
    const user = xUserId.trim().toLowerCase();
    // ONE snapshot: a confirm committing between separate reads gave an old current row and no pending row.
    const { records, plainRevs, myPending } = await this.sealedStateWriter.readSnapshot(
      workspaceId,
      user,
      (em) => this.sealedState.listForUser(workspaceId, user, em)
    );
    return { writerEnabled: isSealedStateWriterEnabled(), records, plainRevs, myPending };
  }

  /**
   * Stores a sealed state record as `pending` (sealed-names, slice E1b). Refused with typed codes:
   * 503 `sealed_state_writer_off`, 403 on a missing permission, 409 `sealed_state_counter_stale` /
   * `sealed_state_counter_jump`. Not served until confirmed.
   */
  @UseGuards(NginxAuthGuard, UserResourceThrottlerGuard)
  @Throttle({ default: { limit: STATE_RECORD_WRITES_PER_MINUTE, ttl: 60_000 } })
  @Put('workspace/:workspaceId/state-records')
  putStateRecord(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Body() body: PutSealedStateRecordDto
  ) {
    return this.sealedStateWriter.put(workspaceId, xUserId, body);
  }

  /** Promotes the caller's pending record, named by its session, to current (E1b). */
  @UseGuards(NginxAuthGuard, UserResourceThrottlerGuard)
  @Throttle({ default: { limit: STATE_RECORD_WRITES_PER_MINUTE, ttl: 60_000 } })
  @Post('workspace/:workspaceId/state-records/confirm')
  confirmStateRecord(
    @Headers('x-user-id') xUserId: string,
    @Param('workspaceId') workspaceId: string,
    @Body() body: ConfirmSealedStateRecordDto
  ) {
    return this.sealedStateWriter.confirm(workspaceId, xUserId, body);
  }

  /**
   * Gives a role the community's own display name, or resets it (`label` null or blank).
   * Administrators only; label only - the role's identity and permissions never change.
   */
  @UseGuards(NginxAuthGuard)
  @Patch('roles/:roleId/label')
  setRoleLabel(
    @Headers('x-user-id') xUserId: string,
    @Param('roleId') roleId: string,
    @Body() body: SetRoleLabelDto
  ) {
    return this.service.setRoleDisplayLabel(
      roleId,
      xUserId.trim().toLowerCase(),
      roleLabelOfBody(body)
    );
  }

  /**
   * Grants or revokes ONE of a role's base permissions (MANAGE_ROLES required).
   *
   * What every client should send for a grid cell: the whole-list PUT below turns two
   * administrators' compatible edits into a lost update, and this one cannot.
   */
  @UseGuards(NginxAuthGuard)
  @Patch('roles/:roleId/permissions')
  setRolePermission(
    @Headers('x-user-id') xUserId: string,
    @Param('roleId') roleId: string,
    @Body() body: SetRolePermissionDto
  ) {
    return this.service.setRoleBasePermission(
      roleId,
      xUserId.trim().toLowerCase(),
      body.key,
      body.granted === true
    );
  }
}

/**
 * The `?ids=a,b,c` of a batched community read, trimmed and emptied of blanks; refused (400) when
 * it names none or more than {@link COMMUNITY_BOOT_READS_MAX} - the bound the client chunks to.
 */
function parseBatchIds(ids: string | undefined): string[] {
  const list = (ids ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  if (list.length === 0) {
    throw new HttpException(channelAreaRefusal('BOOT_READ_IDS_MISSING'), HttpStatus.BAD_REQUEST);
  }
  if (list.length > COMMUNITY_BOOT_READS_MAX) {
    throw new HttpException(
      channelAreaRefusal(
        'BOOT_READ_IDS_TOO_MANY',
        `at most ${COMMUNITY_BOOT_READS_MAX} ids per request`
      ),
      HttpStatus.BAD_REQUEST
    );
  }
  return list;
}
