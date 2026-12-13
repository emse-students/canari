import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Inject,
  BadRequestException,
  NotFoundException,
  UseGuards,
  Headers,
  Logger,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as crypto from 'crypto';
import Redis from 'ioredis';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { GroupMember } from '../entities/group-member.entity';
import { Group } from '../entities/group.entity';
import { GroupInvite } from '../entities/group-invite.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { IsNull } from 'typeorm';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import {
  sanitizeIdentityValue,
  sanitizeQueryValue,
  assertCallerOwnsUserId,
} from '../utils/sanitize';
import { In } from 'typeorm';
import { MessagingService, activationRefusalException } from '../services/messaging.service';
import { groupInviteIsValid, resolveGroupInvitePreview } from '../utils/group-invite';
import { activeRevocationWhere } from '../utils/revocation';
import { addInFlightOf, readPendingMembershipFacts } from '../utils/pending-membership-facts';
import { cutDeviceId, cutUserId } from '../utils/log-repeat';
import { isSkippedKeyPackageReason } from '../utils/skipped-key-package-reason';
import { RefusalCode, refusalBody } from '../utils/refusal-codes';
import { announceJoinAsk, pushJoinAsk } from '../utils/join-ask-announce';
import { assertGroupStaysOnOneSide } from '../utils/review-cohort-groups';
import {
  assertCallerActsOnGroup,
  isKeyDistributionGroup,
  refuseAwaitingSeat,
  standingOnGroupById,
  endDeviceMemberships,
  writePendingSeats,
  type DepartureScope,
} from '../utils/group-membership';
import { RouteParams } from '../common/route-params';

/** Device-group membership management: pending invitations, status updates, kick-stale. */
@RouteParams({ groupId: 'uuid', token: 'opaque', userId: 'opaque', deviceId: 'opaque' })
@Controller()
export class InvitationsController {
  private readonly logger = new Logger(InvitationsController.name);
  /** The last `[DEVICE_MEMBERSHIPS]` answer printed per device - see `getDeviceMemberships`. */
  private readonly lastMembershipAnswer = new Map<string, string>();

  constructor(
    @InjectRepository(DeviceGroupMembership)
    private deviceGroupRepo: Repository<DeviceGroupMembership>,
    @InjectRepository(GroupMember)
    private groupMemberRepo: Repository<GroupMember>,
    @InjectRepository(Group)
    private groupRepo: Repository<Group>,
    @InjectRepository(GroupInvite)
    private groupInviteRepo: Repository<GroupInvite>,
    @InjectRepository(KeyPackage)
    private keyPackageRepo: Repository<KeyPackage>,
    @InjectRepository(RevokedDevice)
    private revokedDeviceRepo: Repository<RevokedDevice>,
    @InjectRepository(QueuedMessage)
    private queuedMessageRepo: Repository<QueuedMessage>,
    @Inject('REDIS_CLIENT') private readonly redis: Redis,
    private readonly messagingService: MessagingService
  ) {}

  private makeTraceId(scope: string): string {
    return `${scope}-${crypto.randomUUID().slice(0, 8)}`;
  }

  /**
   * Ends the device memberships `scope` names with the Welcomes still queued for them, in one
   * transaction - the departure routes of this controller all end a device's place in a group.
   */
  private endMemberships(scope: DepartureScope) {
    return this.deviceGroupRepo.manager.transaction((manager) =>
      endDeviceMemberships(manager, scope, 'welcomes')
    );
  }

  /**
   * Caller must be an ADMITTED member of the group - a platform global admin included (owner,
   * 2026-11-02: no platform-admin bypass on conversation data). A seat still
   * awaiting a member's admission mints no invitation link and vouches for no device: it is
   * answered the 409 `awaiting_admission` ({@link standingOnGroupById}), never the 403 of no seat.
   */
  private async assertCallerIsGroupMember(callerUserId: string, groupId: string): Promise<void> {
    const standing = await standingOnGroupById(
      { groups: this.groupRepo, seats: this.groupMemberRepo },
      groupId,
      callerUserId
    );
    if (standing === 'awaiting') {
      throw refuseAwaitingSeat(this.logger, 'INVITATIONS', groupId, callerUserId);
    }
    if (standing === null || standing === 'key_distribution') {
      if (standing === 'key_distribution') {
        this.logger.warn(
          `[INVITATIONS] REFUSED group=${groupId} caller=${cutUserId(callerUserId)} - a key-distribution group has no roster`
        );
      }
      throw new ForbiddenException(
        refusalBody(RefusalCode.NOT_A_MEMBER, 'Not a member of this group')
      );
    }
  }

  // ── Shareable group invite links ───────────────────────────────────────────

  /** Creates a shareable invite link for an MLS group chat (caller must be a member). */
  @UseGuards(HeaderAuthGuard)
  @Post('mls/groups/:groupId/invites')
  async createGroupInvite(
    @Param('groupId') groupId: string,
    @Headers('x-user-id') headerUserId?: string,
    @Body() body?: { expiresAt?: string | null; maxUses?: number | null }
  ) {
    const safeGroupId = sanitizeQueryValue(groupId, 'groupId');
    const callerId = sanitizeQueryValue(headerUserId ?? '', 'userId');
    await this.assertCallerIsGroupMember(callerId, safeGroupId);
    const group = await this.groupRepo.findOne({
      where: { id: safeGroupId, deletedAt: IsNull() },
    });
    if (!group) throw new NotFoundException('Group not found');
    if (!group.isGroup) {
      throw new BadRequestException(
        refusalBody(RefusalCode.INVITE_NOT_A_GROUP, 'Invites are only available for group chats')
      );
    }
    const invite = this.groupInviteRepo.create({
      groupId: safeGroupId,
      token: crypto.randomBytes(18).toString('base64url'),
      createdBy: callerId,
      expiresAt: body?.expiresAt ? new Date(body.expiresAt) : null,
      maxUses: body?.maxUses ?? null,
      uses: 0,
      revoked: false,
    });
    const saved = await this.groupInviteRepo.save(invite);
    this.logger.log(`[GROUP_INVITE] created group=${safeGroupId} by=${callerId.slice(0, 8)}`);
    return { token: saved.token };
  }

  /** Preview of a group invite (group name) shown before joining. */
  @UseGuards(HeaderAuthGuard)
  @Get('mls/group-invites/:token')
  async getGroupInvitePreview(@Param('token') token: string) {
    return resolveGroupInvitePreview(this.groupInviteRepo, this.groupRepo, token);
  }

  /**
   * Accepts a group invite: creates the caller's GroupMember + `pending` DeviceGroupMembership rows,
   * the seat AWAITING A MEMBER'S ADMISSION (`GroupMember.awaitingAdmission`). No crypto happens here.
   *
   * A LINK IS AN ASK, NOT AN ADMISSION (user, 2026-10-23). Members no longer Add a person who holds
   * no leaf on a server row's word: the ask is put to a member (Add / Decline), and the person
   * enters by that member's Add and its Welcome. The flag is what keeps the other door shut - while
   * it holds, this person may not read the external-join base nor have a commit accepted, and their
   * device is told to wait (`getDeviceMemberships`) rather than learning it by a refusal.
   * docs/wiki/protocols/mls-protocol.md, "Who admits a new person".
   */
  @UseGuards(HeaderAuthGuard)
  @Post('mls/group-invites/:token/accept')
  async acceptGroupInvite(
    @Param('token') token: string,
    @Headers('x-user-id') headerUserId?: string
  ) {
    const callerId = sanitizeQueryValue(headerUserId ?? '', 'userId');
    const invite = await this.groupInviteRepo.findOne({ where: { token } });
    if (!invite || !groupInviteIsValid(invite)) {
      throw new NotFoundException(
        refusalBody(RefusalCode.INVITE_INVALID, 'Invalid or expired invitation.')
      );
    }
    const group = await this.groupRepo.findOne({
      where: { id: invite.groupId, deletedAt: IsNull() },
    });
    if (!group || !group.isGroup) throw new NotFoundException('Group not found');

    const existing = await this.groupMemberRepo.findOne({
      where: { groupId: group.id, userId: callerId },
    });
    if (existing) return { groupId: group.id, alreadyMember: true };
    // A link never seats a review account among members, nor a member among review accounts.
    await assertGroupStaysOnOneSide(
      this.groupMemberRepo.manager,
      group.id,
      callerId,
      undefined,
      '[GROUP_INVITE]'
    );

    // The invitee needs at least one non-revoked KeyPackage so a member can add them.
    const keyPackages = await this.keyPackageRepo.find({
      where: { userId: callerId },
    });
    const revoked = await this.revokedDeviceRepo.find({
      where: activeRevocationWhere({ userId: callerId }),
    });
    const revokedKeys = new Set(revoked.map((r) => `${r.userId}:${r.deviceId}`));
    const deviceIds = [
      ...new Set(
        keyPackages
          .filter((kp) => !revokedKeys.has(`${kp.userId}:${kp.deviceId}`))
          .map((kp) => kp.deviceId)
      ),
    ];
    if (deviceIds.length === 0) {
      throw new BadRequestException(
        refusalBody(
          RefusalCode.NO_ACTIVE_DEVICE,
          'No active device - open Canari on a device and try again.'
        )
      );
    }

    // The user-level membership, written as a seat awaiting a member's admission, and the pending
    // device memberships (each raising a member's Add / Decline) in ONE transaction under the
    // group's seat lock, after re-reading that the group still lives (`writePendingSeats`): a
    // group's end or a removal racing this acceptance never leaves a seat behind it.
    const outcome = await writePendingSeats(
      this.deviceGroupRepo.manager,
      group.id,
      callerId,
      deviceIds,
      'awaiting_admission'
    );
    if (outcome !== 'written') {
      this.logger.warn(
        `[GROUP_INVITE] REJECT group=${group.id} user=${callerId.slice(0, 8)} reason=${outcome} - ` +
          `the group ended while the invite was being accepted`
      );
      throw new NotFoundException('Group not found');
    }

    await this.groupInviteRepo.increment({ id: invite.id }, 'uses', 1);
    this.logger.log(
      `[GROUP_INVITE] accepted group=${group.id} user=${callerId.slice(0, 8)} devices=${deviceIds.length}`
    );

    // THE ASK IS PUT TO EVERY ONLINE ADMITTED MEMBER, live (`announceJoinAsk`): any member may
    // answer it. Named by the seat just written (its id is the ask's identity); a seat a member
    // already answered is not announced. Started, not awaited - the pending rows above are the
    // durable ask every member's sweep reads.
    const seat = await this.groupMemberRepo.findOne({
      where: { groupId: group.id, userId: callerId, awaitingAdmission: true },
      select: { id: true },
    });
    if (seat) {
      announceJoinAsk(
        this.deviceGroupRepo.manager,
        this.redis,
        group.id,
        { userId: callerId, askId: seat.id },
        deviceIds
      );
      // AND ONE ORDINARY PUSH PER ASK to the admitted members (`pushJoinAsk`), claimed on the seat
      // row so a re-follow of the link or a second replica sends none. Never the joiner's own.
      pushJoinAsk(
        this.deviceGroupRepo.manager,
        group.id,
        { userId: callerId, askId: seat.id },
        (userId, title, body, data) =>
          this.messagingService.sendPushToUser(userId, title, body, data)
      );
    } else {
      this.logger.log(
        `[GROUP_INVITE] group=${group.id} user=${callerId.slice(0, 8)} - the ask was answered before it could be announced`
      );
    }

    // And the welcome_request, as before: forwarded to ONE elected online member (the device that
    // answers a relayed request mechanically) or, if none is online, a wake of one via FCM.
    for (const deviceId of deviceIds) {
      try {
        await this.messagingService.notifyWelcomeRequest(callerId, {
          groupId: group.id,
          requesterUserId: callerId,
          requesterDeviceId: deviceId,
        });
      } catch (e) {
        this.logger.warn(
          `[GROUP_INVITE] notifyWelcomeRequest failed group=${group.id} device=${deviceId} err=${
            e instanceof Error ? e.message : 'unknown'
          }`
        );
      }
    }

    return { groupId: group.id, alreadyMember: false };
  }

  /**
   * Returns all pending device-group memberships for groups this device belongs to.
   * Any online device can then process these by committing Add + sending Welcome.
   */
  @UseGuards(HeaderAuthGuard)
  @Get('mls/invitations/pending/:userId/:deviceId')
  async getPendingInvitations(
    @Param('userId') userId: string,
    @Param('deviceId') deviceId: string,
    @Headers('x-user-id') headerUserId?: string
  ) {
    const traceId = this.makeTraceId('pending');
    const safeUserId = sanitizeQueryValue(userId, 'userId');
    const safeDeviceId = sanitizeQueryValue(deviceId, 'deviceId');
    assertCallerOwnsUserId(
      headerUserId,
      safeUserId,
      'Cannot list pending invitations for another user'
    );
    this.logger.log(`[PENDING][${traceId}] START user=${safeUserId} device=${safeDeviceId}`);

    // 1. Get groups where this device is already active (has processed its Welcome)
    const myMemberships = await this.deviceGroupRepo.find({
      where: {
        userId: safeUserId,
        deviceId: safeDeviceId,
        status: 'active' as const,
      },
    });
    const myGroupIds = myMemberships.map((m) => m.groupId);
    if (myGroupIds.length === 0) {
      this.logger.log(
        `[PENDING][${traceId}] No active membership for ${safeUserId}:${safeDeviceId}`
      );
      return [];
    }

    // 1b. Only CONVERSATIONS invite by Add. A key-distribution group's devices enter by external
    // commit and its roster is the community's, so its pending rows are no invitation a member
    // honours - and the client, which never lists that group among its conversations, would read
    // them as rows of a group gone from the server and end every one.
    const conversations = await this.groupRepo.find({
      where: {
        id: In(myGroupIds),
        distributionWorkspaceId: IsNull(),
        distributionChannelId: IsNull(),
      },
      select: { id: true },
    });
    const conversationIds = conversations.map((g) => g.id);
    if (conversationIds.length === 0) {
      this.logger.log(
        `[PENDING][${traceId}] DONE groups=${myGroupIds.length} conversations=0 invitations=0`
      );
      return [];
    }

    // 2. Find all pending memberships in those groups.
    // Uses In() to generate a single WHERE groupId IN (...) AND status = 'pending' predicate
    // instead of N OR clauses (one per group), which is far more efficient in PostgreSQL.
    const pending = await this.deviceGroupRepo.find({
      where: { groupId: In(conversationIds), status: 'pending' as const },
    });

    if (pending.length === 0) {
      this.logger.log(`[PENDING][${traceId}] DONE groups=${myGroupIds.length} invitations=0`);
      return [];
    }

    const inviteeUserIds = [...new Set(pending.map((p) => p.userId))];
    const revokedRows = await this.revokedDeviceRepo.find({
      where: activeRevocationWhere({ userId: In(inviteeUserIds) }),
    });
    const revokedKeys = new Set(revokedRows.map((r) => `${r.userId}:${r.deviceId}`));
    const keyPackages = await this.keyPackageRepo.find({
      where: { userId: In(inviteeUserIds) },
    });
    const inviteableKeys = new Set(
      keyPackages
        .filter((kp) => !revokedKeys.has(`${kp.userId}:${kp.deviceId}`))
        .map((kp) => `${kp.userId}:${kp.deviceId}`)
    );
    const actionable = pending.filter((p) => inviteableKeys.has(`${p.userId}:${p.deviceId}`));
    const skipped = pending.length - actionable.length;
    if (skipped > 0) {
      this.logger.log(
        `[PENDING][${traceId}] Skipped ${skipped} invitation(s) without active KeyPackage`
      );
    }
    // WHETHER EACH ROW IS AN INVITATION LINK'S ASK (`GroupMember.awaitingAdmission`): the one case
    // a member is asked "X asks to join". A person absent from the tree whose seat is NOT an ask - a
    // member's invite between its roster write and its Add, a seat older than migration 038 - is
    // neither added automatically nor put to a member as an ask nobody made (review of #2358, P2-1).
    // Keyed to the seat's id, which is the ask's IDENTITY (`askId`): a member's screen settles an ask
    // by it, so a sweep that read before a settlement cannot bring the settled ask back.
    const askers = new Map(
      (actionable.length === 0
        ? []
        : await this.groupMemberRepo.find({
            where: {
              groupId: In([...new Set(actionable.map((a) => a.groupId))]),
              userId: In([...new Set(actionable.map((a) => a.userId))]),
              awaitingAdmission: true,
            },
            select: { id: true, groupId: true, userId: true },
          })
      ).map((m) => [`${m.groupId}|${m.userId}`, m.id] as const)
    );
    this.logger.log(
      `[PENDING][${traceId}] DONE groups=${myGroupIds.length} invitations=${actionable.length} asks=${askers.size}`
    );
    return actionable.map((a) => ({
      ...a,
      awaitingAdmission: askers.has(`${a.groupId}|${a.userId}`),
      askId: askers.get(`${a.groupId}|${a.userId}`) ?? null,
    }));
  }

  /**
   * Returns all device-group memberships for a specific device (so the device
   * knows which groups it's `pending` or `active` in), EACH CARRYING THE TWO FACTS THAT SAY WHICH
   * KIND OF `pending` IT IS.
   *
   * **`pending` IS A STATE THAT WAS BEING READ AS AN EVENT, AND THAT COST A DEVICE TWENTY HOURS.**
   * The row means "a member has been told to Add this device"; it does NOT mean anyone is doing so,
   * or ever did. Two opposite situations wear it and the row cannot tell them apart:
   *
   * - an Add really is in flight, or its Welcome is already queued for a device that is merely
   *   offline - the requester must WAIT, because serving itself an external commit here is the
   *   duplicate-leaf race of 2026-08-26 (GRP-4), where two parties wrote the same leaf and the
   *   member's handler evicted the joiner it had just added;
   * - the roster seat was written and NOTHING followed it - the enrolling device was registered into
   *   every group of its user and no member was online to honour any of them. Measured on production
   *   2026-09-03: a web device enrolled at 12:49:59 with ELEVEN `pending` rows, zero queued Welcomes,
   *   `updatedAt` never once moved, and ten hours later it was still emitting a `welcome_request` per
   *   group per minute. Its client could have joined every one of them by external commit - the
   *   bases were published - and exactly one `if` forbade it, because the only fact it had was the
   *   status.
   *
   * **SO THE DISCRIMINATOR IS CARRIED TO WHERE THE DECISION IS MADE, FROM WHERE IT IS ALREADY
   * KNOWN** - the repo's own rule against learning by failing what a fact could have told you. Both
   * facts are server-side, and one of them was already being computed hourly by
   * `reportStrandedDeviceMemberships` for exactly this partition:
   *
   * - `welcomeQueued` - a `queued_message` with `isWelcome` for THIS device and THIS group. The
   *   Welcome is what separates a roster seat from a set of keys.
   * - `addInFlight` - the group's add lock is held right now. This is what keeps GRP-4 shut: every
   *   path that Adds (`processPendingInvitations`, `handleWelcomeRequest`, group creation's own
   *   device sync) takes `mls:addlock:<groupId>` BEFORE writing the roster row and releases it after
   *   the Welcome is queued, so the window in which a legitimate Add has a `pending` row and no
   *   queued Welcome yet is exactly the window in which the lock is held. It is durable state with
   *   the server's own bound on it, not a clock the client guesses at.
   *
   * Both are false only when nothing is happening and nothing has happened, which is the one state
   * from which a device may serve itself. Neither is a permission: the client still decides.
   *
   * - `awaitingAdmission` - the seat came from an invitation link and no member has admitted the
   *   person yet (`GroupMember.awaitingAdmission`). Such a device may NOT serve itself: the commit
   *   gate refuses it, so it waits for a member's Add, and this says so before it tries.
   *
   * THREE QUERIES FOR THE WHOLE SET, NOT ONE PER ROW. A device holds one membership per conversation -
   * eleven on the account above - and this is polled by the sync watchdog.
   */
  @UseGuards(HeaderAuthGuard)
  @Get('mls/device-memberships/:userId/:deviceId')
  async getDeviceMemberships(
    @Param('userId') userId: string,
    @Param('deviceId') deviceId: string,
    @Headers('x-user-id') headerUserId?: string
  ) {
    const safeUserId = sanitizeQueryValue(userId, 'userId');
    const safeDeviceId = sanitizeQueryValue(deviceId, 'deviceId');
    assertCallerOwnsUserId(
      headerUserId,
      safeUserId,
      "Cannot list another user's device memberships"
    );
    const memberships = await this.deviceGroupRepo.find({
      where: { userId: safeUserId, deviceId: safeDeviceId },
    });

    const pendingGroupIds = memberships.filter((m) => m.status === 'pending').map((m) => m.groupId);
    const facts = await readPendingMembershipFacts(
      this.queuedMessageRepo,
      this.redis,
      safeDeviceId,
      pendingGroupIds,
      this.logger
    );

    // THE THIRD FACT: the seat waits for a member's admission (a link's, `GroupMember.awaitingAdmission`).
    // Neither of the two above says it - nothing is queued and nobody holds the lock while a member
    // has not answered - so without it the joiner read `unhonoured-seat` and served itself an
    // external commit around the member's decision. One query for the whole set.
    const awaiting = await this.awaitingAdmissionGroups(
      safeUserId,
      memberships.map((m) => m.groupId)
    );

    const answer = memberships.map((m) => ({
      ...m,
      welcomeQueued: facts.welcomed.has(m.groupId),
      addInFlight: addInFlightOf(facts, m.groupId),
      // An ACTIVE row is in the tree whatever the roster flag says, so it never reads as awaiting.
      awaitingAdmission: m.status !== 'active' && awaiting.has(m.groupId),
    }));

    // THE STRANDED COUNT IS ON THE LINE, because this endpoint is now the only place that sees the
    // partition at the moment a device asks about it - the hourly report sees it an hour later and
    // only past its own window. A non-zero count here on a device that keeps asking IS the defect.
    // A seat awaiting a member's answer is not stranded: a member is the one who answers it.
    const stranded = answer.filter(
      (m) =>
        m.status === 'pending' &&
        !m.welcomeQueued &&
        m.addInFlight === false &&
        !m.awaitingAdmission
    ).length;
    const statuses = answer
      .map(
        (m) =>
          `${m.groupId.slice(0, 8)}:${m.status}${m.status === 'pending' ? `(welcome=${m.welcomeQueued},adding=${m.addInFlight}${m.awaitingAdmission ? ',awaiting-member' : ''})` : ''}`
      )
      .join(',');
    // SAID WHEN THE ANSWER CHANGES, not on every poll. A settling device polls several times a
    // second and got the same twelve statuses back each time - the line was most of a window's
    // noise and carried nothing new after the first. A changed answer (a stranded row appearing or
    // clearing included) is printed every time, so the finding this line exists for is never lost.
    const deviceKey = `${safeUserId}:${safeDeviceId}`;
    const digest = `${stranded}|${statuses}`;
    if (this.lastMembershipAnswer.get(deviceKey) !== digest) {
      if (!this.lastMembershipAnswer.has(deviceKey) && this.lastMembershipAnswer.size >= 5000) {
        const oldest = this.lastMembershipAnswer.keys().next().value;
        if (oldest !== undefined) this.lastMembershipAnswer.delete(oldest);
      }
      this.lastMembershipAnswer.set(deviceKey, digest);
      this.logger.log(
        `[DEVICE_MEMBERSHIPS] user=${cutUserId(safeUserId)} device=${cutDeviceId(safeDeviceId)} count=${memberships.length} ` +
          `stranded=${stranded} statuses=${statuses}`
      );
    }
    return answer;
  }

  /** The groups among `groupIds` where `userId`'s seat awaits a member's admission. */
  private async awaitingAdmissionGroups(userId: string, groupIds: string[]): Promise<Set<string>> {
    if (groupIds.length === 0) return new Set();
    const rows = await this.groupMemberRepo.find({
      where: { userId, groupId: In(groupIds), awaitingAdmission: true },
      select: { groupId: true },
    });
    return new Set(rows.map((r) => r.groupId));
  }

  /**
   * Update the status of a device-group membership.
   * Valid states: `pending` (an Add is owed to this device) or `active` (the Add is done).
   *
   * TWO CALLERS MAKE DIFFERENT CLAIMS THROUGH THE SAME WORD. A device reporting on ITSELF says it
   * processed its Welcome and can decrypt from now on. A group member VOUCHING for another user'''s
   * device says only that it read the shared MLS tree and the leaf is there. Both are enough to
   * retire the invitation - which is the whole question the column answers.
   */
  @UseGuards(HeaderAuthGuard)
  @Post('mls/invitations/status')
  async updateInvitationStatus(
    @Body()
    body: {
      deviceId: string;
      userId: string;
      groupId: string;
      status: 'pending' | 'active';
      /** A self-demotion only: the stamp its ask was answered with (`answered`, `active`). */
      seatStamp?: string;
    },
    @Headers('x-user-id') headerUserId?: string
  ) {
    // IDENTITIES on the only path that can CREATE an `active` membership from nothing - the one
    // that stored a placeholder as a member of a real conversation on 2026-08-27. The
    // addressability gate below cannot catch it: a placeholder that registered a KeyPackage is
    // addressable. See `sanitizeIdentityValue`.
    const safeDeviceId = sanitizeIdentityValue(body.deviceId, 'deviceId');
    const safeUserId = sanitizeIdentityValue(body.userId, 'userId');
    const safeGroupId = sanitizeQueryValue(body.groupId, 'groupId');
    // Authorization: a device marks ITSELF active (owns userId), OR any active member of the
    // group vouches that another user's device is already in the shared MLS tree - the same
    // trust model as kick-stale-device. Group members can already invite/kick devices, so
    // confirming a fulfilled invitation adds no new authority; it only stops
    // getPendingInvitations from re-serving a device provably already in the tree every sync.
    const caller = headerUserId ? sanitizeQueryValue(headerUserId, 'x-user-id') : undefined;
    const isSelfReport = caller === safeUserId;
    if (caller && !isSelfReport) {
      await this.assertCallerIsGroupMember(caller, safeGroupId);
    }

    const validStatuses = ['pending', 'active'];
    if (!validStatuses.includes(body.status)) {
      throw new BadRequestException(`status must be one of: ${validStatuses.join(', ')}`);
    }

    // PROMOTION GOES THROUGH THE ONE WRITER; ONLY THE DEMOTION IS WRITTEN HERE.
    //
    // This endpoint used to do the whole promotion itself, and it diverged from
    // `activateDeviceMembership` on the thing that matters. It never added the device to
    // `group:members:{groupId}`, so a device that processed its Welcome in the foreground held a
    // truthful `active` row the gateway could not route to - and an INCOMPLETE routing set is not
    // an empty one, so no election door reloaded it; the repair came on the group's next SEND, if
    // there was one.
    //
    // A refusal still throws HERE, because this caller has a user to tell - that is the whole
    // reason the shared method returns its reason instead of throwing it.
    if (body.status === 'active') {
      const outcome = await this.messagingService.activateDeviceMembership(
        safeUserId,
        safeDeviceId,
        safeGroupId,
        // A report, by the device or a member for it: it promotes a seat and never creates one.
        { tag: 'INVITATION_STATUS', authority: 'report' }
      );
      if (!outcome.ok) throw activationRefusalException(outcome.reason);
      return { status: 'active' as const };
    }

    // THE DEMOTION GOES THROUGH THE OTHER ONE WRITER. Written here, it wrote the row and called no
    // `srem`, so a device self-reporting that it can no longer open this group stayed in
    // `group:members:{groupId}` - routable and electable to serve a Welcome it cannot produce.
    // `removedFromTreeAt: null` because nobody removed this device's leaf: it is reporting its own
    // state, no member owes it an Add, and `kickedAt` must keep whatever it already said.
    //
    // A REPORT OF `pending` DEMOTES A SEAT AND NEVER CREATES ONE, exactly as a report of `active`
    // promotes one: a device with no seat here is refused (`no_seat`), already logged by the writer.
    //
    // A DEMOTION ON A STAMP (`seatStamp`, from the ask route's `answered` reply) applies only to the
    // seat as it was answered: a device that lost a group its seat calls joined demotes it to be
    // re-added, and a join reported since must not be undone. Refused `SEAT_CHANGED` otherwise.
    if (body.seatStamp !== undefined) {
      if (typeof body.seatStamp !== 'string' || !/^\d{1,20}$/.test(body.seatStamp)) {
        throw new BadRequestException(
          'seatStamp must be the decimal stamp the ask was answered with'
        );
      }
      const demotedAtStamp = await this.messagingService.deactivateDeviceMembership(
        safeUserId,
        safeDeviceId,
        safeGroupId,
        { removedFromTreeAt: null, tag: 'INVITATION_STATUS', ifActiveAtStamp: body.seatStamp }
      );
      if (!demotedAtStamp) {
        throw new ConflictException(
          refusalBody(
            RefusalCode.SEAT_CHANGED,
            'The seat was written since the answer; nothing was demoted'
          )
        );
      }
      return { status: 'pending' as const };
    }
    const demoted = await this.messagingService.deactivateDeviceMembership(
      safeUserId,
      safeDeviceId,
      safeGroupId,
      { removedFromTreeAt: null, tag: 'INVITATION_STATUS' }
    );
    if (!demoted) throw activationRefusalException('no_seat');
    return { status: 'pending' as const };
  }

  /** The most skipped devices one report may name: a group's Add is bounded far below this. */
  static readonly SKIPPED_REPORT_MAX = 200;

  /**
   * An inviter reports WHY `addMembersBulk` refused some devices' KeyPackages, so the hourly
   * `reportStrandedDeviceMemberships` can partition the seats with no Welcome by cause (a package
   * that expired is waiting on its owner, a bad signature is a defect).
   *
   * The reason is the client's TYPED classification (`SkippedKeyPackageReason`), validated against a
   * closed allowlist - an unknown value is refused 400 and logged, never stored, and never read out
   * of a message. The caller must be an admitted member of the group (the authority that already lets
   * it Add). Only `pending` rows are written: a seat already `active` was admitted, so a reason about
   * it would be false. A device with no such row is counted and logged, never created.
   * The row records no inviter, so any admitted member may label any pending seat of the group (the
   * worst case is a mislabelled hourly breakdown; see the wiki).
   *
   * @returns how many seats were written and how many named devices had no pending seat.
   */
  @UseGuards(HeaderAuthGuard)
  @Post('mls/invitations/skipped')
  async reportSkippedKeyPackages(
    @Body() body: { groupId: string; skipped: Array<{ deviceId: string; reason: string }> },
    @Headers('x-user-id') headerUserId?: string
  ) {
    const safeGroupId = sanitizeQueryValue(body?.groupId, 'groupId');
    const caller = sanitizeQueryValue(headerUserId ?? '', 'userId');
    this.logger.log(
      `[SKIPPED_REPORT] group=${safeGroupId} caller=${cutUserId(caller)} ` +
        `devices=${Array.isArray(body?.skipped) ? body.skipped.length : 'invalid'}`
    );
    if (
      !Array.isArray(body.skipped) ||
      body.skipped.length === 0 ||
      body.skipped.length > InvitationsController.SKIPPED_REPORT_MAX
    ) {
      this.logger.warn(`[SKIPPED_REPORT] REFUSED group=${safeGroupId} reason=bad_list_size`);
      throw new BadRequestException(
        `skipped must name 1 to ${InvitationsController.SKIPPED_REPORT_MAX} devices`
      );
    }
    await this.assertCallerIsGroupMember(caller, safeGroupId);

    const byReason = new Map<string, string[]>();
    for (const entry of body.skipped) {
      if (!isSkippedKeyPackageReason(entry?.reason)) {
        this.logger.warn(
          `[SKIPPED_REPORT] REFUSED group=${safeGroupId} reason=unknown_reason - not stored`
        );
        throw new BadRequestException('reason is not a known skipped-KeyPackage reason');
      }
      const deviceId = sanitizeIdentityValue(entry.deviceId, 'deviceId');
      byReason.set(entry.reason, [...(byReason.get(entry.reason) ?? []), deviceId]);
    }

    let written = 0;
    for (const [reason, deviceIds] of byReason) {
      const res = await this.deviceGroupRepo.update(
        { groupId: safeGroupId, deviceId: In(deviceIds), status: 'pending' },
        { skippedReason: reason }
      );
      written += res.affected ?? 0;
    }
    const named = body.skipped.length;
    if (written < named) {
      // Not an error: the seat may be gone, or already active. Said, because a report that wrote
      // fewer seats than it named is a measurement of how often the two races overlap.
      this.logger.log(
        `[SKIPPED_REPORT] group=${safeGroupId} named=${named} written=${written} ` +
          `(${named - written} had no pending seat)`
      );
    }
    return { written, unmatched: Math.max(0, named - written) };
  }

  /**
   * Reset all device-group memberships of a user in a group to `pending`.
   * Called by a client after it has performed the MLS remove commit for a user.
   * All devices of that user will be re-invited on the next sync cycle.
   */
  @UseGuards(HeaderAuthGuard)
  @Post('mls/kick-stale-user')
  async kickStaleUser(
    @Body() body: { userId: string; groupId: string },
    @Headers('x-user-id') headerUserId?: string
  ) {
    if (!headerUserId) throw new BadRequestException('Missing X-User-Id header');
    const callerUserId = sanitizeQueryValue(headerUserId, 'userId');
    const safeUserId = sanitizeQueryValue(body.userId, 'userId');
    const safeGroupId = sanitizeQueryValue(body.groupId, 'groupId');
    await this.assertCallerIsGroupMember(callerUserId, safeGroupId);

    const memberships = await this.deviceGroupRepo.find({
      where: { userId: safeUserId, groupId: safeGroupId },
    });

    // ONE instant for the whole batch, because ONE Remove commit is what reset all of them - which
    // is why the shared writer takes the instant instead of reading the clock per device.
    const kickedAt = new Date();
    /** The rows actually demoted: one deleted since the read above is not counted (nor re-created). */
    const demoted: typeof memberships = [];
    for (const m of memberships) {
      // THIS LOOP USED TO SET THE TWO COLUMNS ITSELF AND CALL NO `srem`, and its sibling
      // `kickStaleDevice` fifty lines below did. So kicking a whole user's devices left every one
      // of them in `group:members:{groupId}` - routable and, worse, ELECTABLE to answer a
      // `welcome_request` for a group whose leaf the caller had just removed - for up to the
      // fourteen days it takes `cleanupStalePendingInvitations` to delete the row. Nothing
      // reconciles an entry AWAY, so it was permanent until then and silent throughout.
      if (
        await this.messagingService.deactivateDeviceMembership(m.userId, m.deviceId, m.groupId, {
          removedFromTreeAt: kickedAt,
          seatId: m.id,
          tag: 'KICK_USER',
        })
      ) {
        demoted.push(m);
      }
    }

    if (demoted.length > 0) {
      this.logger.log(
        `[KICK] Reset ${demoted.length} device(s) of user ${safeUserId} in group ${safeGroupId} to pending`
      );
    }

    return {
      status: 'kicked',
      affected: demoted.length,
      devices: demoted.map((m) => ({
        deviceId: m.deviceId,
        groupId: m.groupId,
      })),
    };
  }

  @UseGuards(HeaderAuthGuard)
  @Post('mls/kick-stale-device')
  /** Resets a single device membership in a group back to `pending` so it can be re-invited. */
  async kickStaleDevice(
    @Body() body: { deviceId: string; userId: string; groupId: string },
    @Headers('x-user-id') headerUserId?: string
  ) {
    if (!headerUserId) throw new BadRequestException('Missing X-User-Id header');
    const callerUserId = sanitizeQueryValue(headerUserId, 'userId');
    const safeDeviceId = sanitizeQueryValue(body.deviceId, 'deviceId');
    const safeUserId = sanitizeQueryValue(body.userId, 'userId');
    const safeGroupId = sanitizeQueryValue(body.groupId, 'groupId');
    await this.assertCallerIsGroupMember(callerUserId, safeGroupId);

    const membership = await this.deviceGroupRepo.findOne({
      where: {
        deviceId: safeDeviceId,
        userId: safeUserId,
        groupId: safeGroupId,
      },
    });

    if (!membership) {
      return { status: 'not_found', affected: 0 };
    }

    // THE ROW NOW SAYS WHY IT IS PENDING. Without `removedFromTreeAt`, the hourly stranded report
    // sees the same footprint as a device whose KeyPackage was skipped and never entered the tree
    // at all - two opposite causes wanting opposite fixes. The caller has just removed this
    // device's leaf and owes it an Add; when that Add throws, its failure is swallowed on the
    // answering device, and `kickedAt` is the only thing left that can name the loss server-side.
    // Only the row read above: one deleted since is not re-created, and the writer says so.
    const demoted = await this.messagingService.deactivateDeviceMembership(
      safeUserId,
      safeDeviceId,
      safeGroupId,
      { removedFromTreeAt: new Date(), seatId: membership.id, tag: 'KICK_DEVICE' }
    );
    if (!demoted) {
      return { status: 'not_found', affected: 0 };
    }

    this.logger.log(
      `[KICK] Reset device ${safeDeviceId} of user ${safeUserId} in group ${safeGroupId} to pending`
    );

    return { status: 'kicked', affected: 1, deviceId: safeDeviceId };
  }

  /**
   * Delete a specific device-group membership (e.g. when removing a device).
   *
   * The caller ends its OWN device's row, or - as an admitted member of the group - the row of a
   * device the group cannot add (`processPendingInvitations`); nobody else ends anybody's.
   *
   * **ANOTHER USER'S ROW IS ENDED ONLY WHILE IT IS NOT `active`**: the one use of that door is a
   * pending invitation the group cannot honour, and an active row is a device IN the conversation,
   * whose departure is its owner's (or a commit's) to make. The delete itself carries the condition
   * (`status <> 'active'`), so a row cannot turn active between a check and the delete; a row the
   * delete left behind is active, and is the 403 `MEMBERSHIP_NOT_ALLOWED` - the throw rolls back the
   * Welcomes the same transaction dropped. An absent row ends nothing (`affected: 0`). The statements
   * keep the one delete order of `utils/seat-eviction.ts` (queue, then device rows): taking the
   * device row's lock first would invert it against every other departure and can deadlock.
   *
   * Another user's row in a KEY-DISTRIBUTION group is never ended here (403
   * `KEY_DISTRIBUTION_GROUP`): its devices enter and leave through the distribution-groups routes.
   */
  @UseGuards(HeaderAuthGuard)
  @Delete('mls/device-memberships/:userId/:deviceId/:groupId')
  async deleteDeviceMembership(
    @Param('userId') userId: string,
    @Param('deviceId') deviceId: string,
    @Param('groupId') groupId: string,
    @Headers('x-user-id') headerUserId?: string
  ) {
    const safeUserId = sanitizeQueryValue(userId, 'userId');
    const safeDeviceId = sanitizeQueryValue(deviceId, 'deviceId');
    const safeGroupId = sanitizeQueryValue(groupId, 'groupId');
    const caller = sanitizeQueryValue(headerUserId ?? '', 'x-user-id');
    const forAnotherUser = caller !== safeUserId;
    if (forAnotherUser) {
      const group = await assertCallerActsOnGroup(
        { groups: this.groupRepo, seats: this.groupMemberRepo, devices: this.deviceGroupRepo },
        this.logger,
        'DEL_MEMBERSHIP',
        safeGroupId,
        caller
      );
      if (isKeyDistributionGroup(group)) {
        this.logger.warn(
          `[DEL_MEMBERSHIP] REFUSED key-distribution group=${safeGroupId} caller=${cutUserId(caller)} target=${cutUserId(safeUserId)}:${cutDeviceId(safeDeviceId)} (403 KEY_DISTRIBUTION_GROUP)`
        );
        throw new ForbiddenException(
          refusalBody(
            RefusalCode.KEY_DISTRIBUTION_GROUP,
            "A key-distribution group's device rows are managed through its community."
          )
        );
      }
    }

    // The row and the Welcomes still queued for it, in ONE transaction ({@link endDeviceMemberships}).
    const scope = { userId: safeUserId, deviceId: safeDeviceId, groupId: safeGroupId };
    const ended = await this.deviceGroupRepo.manager.transaction(async (manager) => {
      if (!forAnotherUser) return endDeviceMemberships(manager, scope, 'welcomes');
      const done = await endDeviceMemberships(manager, scope, 'welcomes', 'not-active');
      if (done.memberships > 0) return done;
      const left = await manager.getRepository(DeviceGroupMembership).findOne({
        where: scope,
        select: { id: true, status: true },
      });
      if (left) {
        this.logger.warn(
          `[DEL_MEMBERSHIP] REFUSED group=${safeGroupId} caller=${cutUserId(caller)} target=${cutUserId(safeUserId)}:${cutDeviceId(safeDeviceId)} status=${left.status} - an active row is ended by its owner only (403 MEMBERSHIP_NOT_ALLOWED)`
        );
        throw new ForbiddenException(
          refusalBody(
            RefusalCode.MEMBERSHIP_NOT_ALLOWED,
            "Cannot end another user's active device membership"
          )
        );
      }
      return done;
    });

    // Keep Redis message routing in sync with membership deletion.
    await this.redis.srem(`group:members:${safeGroupId}`, `${safeUserId}:${safeDeviceId}`);

    this.logger.log(
      `[DEL_MEMBERSHIP] user=${safeUserId} device=${safeDeviceId} group=${safeGroupId} affected=${ended.memberships} welcomesDropped=${ended.queued}`
    );
    return { status: 'deleted', affected: ended.memberships };
  }

  /**
   * Forces a device out of a group (unrecoverable MLS state or explicit eviction).
   * Deletes the DeviceGroupMembership and removes the device from the Redis routing set
   * so the server stops sending messages for this group to it.
   */
  @UseGuards(HeaderAuthGuard)
  @Post('mls/groups/:groupId/force_leave')
  async forceLeave(
    @Param('groupId') groupId: string,
    @Body() body: { deviceId: string },
    @Headers('x-user-id') headerUserId?: string
  ) {
    const safeGroupId = sanitizeQueryValue(groupId, 'groupId');
    const safeUserId = sanitizeQueryValue(headerUserId ?? '', 'userId');
    const safeDeviceId = sanitizeQueryValue(body.deviceId ?? '', 'deviceId');

    // The row and the Welcomes still queued for it, in ONE transaction ({@link endDeviceMemberships}).
    const ended = await this.endMemberships({
      userId: safeUserId,
      deviceId: safeDeviceId,
      groupId: safeGroupId,
    });

    await this.redis.srem(`group:members:${safeGroupId}`, `${safeUserId}:${safeDeviceId}`);

    this.logger.log(
      `[FORCE_LEAVE] user=${safeUserId} device=${safeDeviceId} group=${safeGroupId} affected=${ended.memberships} welcomesDropped=${ended.queued}`
    );
    return { ok: true, affected: ended.memberships };
  }

  /**
   * Delete ALL device-group memberships for a specific device - one of the caller's own.
   */
  @UseGuards(HeaderAuthGuard)
  @Delete('mls/device-memberships/:userId/:deviceId')
  async deleteAllDeviceMemberships(
    @Param('userId') userId: string,
    @Param('deviceId') deviceId: string,
    @Headers('x-user-id') headerUserId?: string
  ) {
    const safeUserId = sanitizeQueryValue(userId, 'userId');
    const safeDeviceId = sanitizeQueryValue(deviceId, 'deviceId');
    assertCallerOwnsUserId(
      headerUserId,
      safeUserId,
      "Cannot end another user's device memberships"
    );

    // Capture affected groups before delete so we can clean Redis routing sets.
    const memberships = await this.deviceGroupRepo.find({
      where: { userId: safeUserId, deviceId: safeDeviceId },
      select: { groupId: true },
    });
    const groupIds = [...new Set(memberships.map((m) => m.groupId))];

    // Every row of the device and the Welcomes still queued for it, in ONE transaction
    // ({@link endDeviceMemberships}).
    const ended = await this.endMemberships({ userId: safeUserId, deviceId: safeDeviceId });

    const memberKey = `${safeUserId}:${safeDeviceId}`;
    for (const gid of groupIds) {
      await this.redis.srem(`group:members:${gid}`, memberKey);
    }

    this.logger.log(
      `[DEL_ALL_MEMBERSHIPS] user=${safeUserId} device=${safeDeviceId} affected=${ended.memberships} welcomesDropped=${ended.queued} redisGroupsCleaned=${groupIds.length}`
    );
    return { status: 'deleted', affected: ended.memberships };
  }
}
