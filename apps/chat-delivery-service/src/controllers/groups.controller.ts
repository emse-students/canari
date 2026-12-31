import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Inject,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  Query,
  UseGuards,
  Logger,
  Headers,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, IsNull, Not, Repository } from 'typeorm';
import { ArrayMaxSize, IsArray, IsUUID } from 'class-validator';
import * as crypto from 'crypto';
import Redis from 'ioredis';
import {
  GROUP_KIND_CONVERSATION,
  GROUP_KIND_SELF,
  Group,
  type GroupKind,
  isSelfConversation,
} from '../entities/group.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { GroupMember } from '../entities/group-member.entity';
import { MlsGroupInfo } from '../entities/mls-group-info.entity';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { tombstoneGroups, tombstoneGroupsIf, totalGroupOwnedRows } from '../utils/group-purge';
import {
  keepSealedImage,
  ownsSealedImage,
  pinGroupAvatar,
  queueAvatarRelease,
  releaseAvatarPin,
  releaseSealedImage,
  writeDatedGroupImage,
  writeGroupImageBounded,
  writeGroupImagePlain,
  type LockedPicture,
} from '../utils/group-avatar-media';
import {
  assertCallerActsOnGroup,
  isKeyDistributionGroup,
  refuseNotAMember,
} from '../utils/group-membership';
import { RefusalCode, refusalBody } from '../utils/refusal-codes';
import { insertDirectGroupOnce, parseDirectKey } from '../utils/direct-pair';
import { cutUserId } from '../utils/log-repeat';
import { countOtherSelfHolders, deviceKnowsSelfConversation } from '../utils/self-conversation';
import {
  canonicalUserId,
  sanitizeIdentityValue,
  sanitizeOptionalQueryValue,
  sanitizeQueryValue,
} from '../utils/sanitize';
import { MessagingService } from '../services/messaging.service';
import { creationStatesAGroupName, servedConversationName } from '../utils/sealed-group-name';
import { servedGroupImageAt, servedGroupImageMediaId } from '../utils/served-group-image';
import { readOwnFrameReceivedAt } from '../utils/sent-frame-receipt';
import { RouteParams } from '../common/route-params';
import { CreateGroupBodyDto, SetGroupImageBodyDto } from './groups-bodies.dto';

/**
 * MIRRORED BY `GROUP_ROWS_MAX_GROUPS` in `frontend/src/lib/mls-client/mlsDeliveryApi.ts`, which
 * chunks to it: a request over the cap is refused whole.
 */
export const GROUP_ROWS_MAX_GROUPS = 100;

/**
 * The body of `POST /mls/group-rows`: a bounded list of group uuids (the global `ValidationPipe`
 * refuses anything else with a 400 before the handler runs, and the request-body budget reads the
 * bound from here).
 */
export class GroupRowsRequest {
  @IsArray()
  @ArrayMaxSize(GROUP_ROWS_MAX_GROUPS)
  @IsUUID('all', { each: true })
  groupIds!: string[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The one visible shape of a group row, shared by the single read and the batch read so they can
 * never disagree. `createdBy` is internal (it decides the creation bootstrap) and a GROUP's name is
 * never served (sealed names): a DM's key only.
 */
function visibleGroupRow(g: Group, baseEpoch: number | null) {
  const { createdBy: _createdBy, ...visible } = g;
  return {
    ...visible,
    // A SEALED picture is named to nobody: its id is useless without the key a member holds, and an
    // older client would draw it as a public image and fail (`servedGroupImageMediaId`).
    imageMediaId: servedGroupImageMediaId(g),
    // The date of the picture statement the row names (ms), a number: a device keeps the dated
    // picture a frame gave it unless this is newer than its own date.
    imageAt: servedGroupImageAt(g),
    name: servedConversationName(g),
    groupId: g.id,
    baseEpoch,
  };
}

/**
 * MLS group lifecycle: create, read, delete, and epoch management. There is no rename: a group's name
 * is carried by its members' frames, never by the server (sealed names, slice C).
 */
@RouteParams({ groupId: 'uuid' })
@Controller()
export class GroupsController {
  private readonly logger = new Logger(GroupsController.name);

  constructor(
    @InjectRepository(Group) private groupRepo: Repository<Group>,
    @InjectRepository(DeviceGroupMembership)
    private deviceGroupRepo: Repository<DeviceGroupMembership>,
    @InjectRepository(GroupMember)
    private groupMemberRepo: Repository<GroupMember>,
    @InjectRepository(MlsGroupInfo)
    private groupInfoRepo: Repository<MlsGroupInfo>,
    @Inject('REDIS_CLIENT') private readonly redis: Redis,
    private readonly messagingService: MessagingService
  ) {}

  /**
   * The caller must be an admitted member of `groupId` ({@link assertCallerActsOnGroup}): the
   * metadata and lifecycle routes below act on the conversation for EVERY member, so being signed in
   * is not enough. Any admitted member of an ordinary or 1:1 group may set the photo or
   * delete for everyone - the rule the conversation panel offers - and there is no role requirement.
   *
   * **A KEY-DISTRIBUTION GROUP IS REFUSED TO EVERY CALLER** (403 `KEY_DISTRIBUTION_GROUP`): it is no
   * conversation, its lifecycle belongs to the internal `mls/distribution-groups` routes, and no
   * client ever addresses it here. The membership check runs FIRST, so a caller outside the group
   * meets the same `NOT_A_MEMBER` as for any other id and learns nothing about its kind.
   */
  private async assertMayEditConversation(
    route: string,
    groupId: string,
    headerUserId: string | undefined
  ): Promise<void> {
    const caller = sanitizeQueryValue(headerUserId ?? '', 'x-user-id');
    const group = await assertCallerActsOnGroup(
      { groups: this.groupRepo, seats: this.groupMemberRepo, devices: this.deviceGroupRepo },
      this.logger,
      route,
      groupId,
      caller
    );
    if (isKeyDistributionGroup(group)) {
      this.logger.warn(
        `[${route}] REFUSED key-distribution group=${groupId} caller=${cutUserId(caller)} - its lifecycle belongs to the distribution-groups routes (403 KEY_DISTRIBUTION_GROUP)`
      );
      throw new ForbiddenException(
        refusalBody(
          RefusalCode.KEY_DISTRIBUTION_GROUP,
          'A key-distribution group is managed through its community, not through this route.'
        )
      );
    }
  }

  /**
   * Whether [groupId] is a live conversation [caller] CREATED and nobody else ever entered: no
   * seat at all in `dm_group_members` - not the creator's, whose `registerMember` never landed, and
   * not another account's, admitted or awaiting admission - and no device of another account in it.
   * The allowlist a destructive shortcut needs: the recorded creator (`Group.createdBy`, written
   * from the authenticated caller), a group nothing else names, never a key-distribution group.
   * Any other shape takes the ordinary member check.
   *
   * Read through `m`, because it is read TWICE: once to choose the path, then again under the seat
   * lock inside the transaction that ends the group ({@link tombstoneGroupsIf}), where no seat
   * writer can move the roster before the tombstone commits.
   */
  private async isCreatorsUnseatedGroup(
    m: EntityManager,
    groupId: string,
    caller: string
  ): Promise<boolean> {
    const group = await m.getRepository(Group).findOne({
      where: { id: groupId, deletedAt: IsNull() },
      select: {
        id: true,
        createdBy: true,
        distributionWorkspaceId: true,
        distributionChannelId: true,
      },
    });
    if (!group || group.createdBy !== caller || isKeyDistributionGroup(group)) return false;
    const seats = await m.getRepository(GroupMember).count({ where: { groupId } });
    if (seats > 0) return false;
    const othersDevices = await m.getRepository(DeviceGroupMembership).count({
      where: { groupId, userId: Not(caller) },
    });
    return othersDevices === 0;
  }

  /**
   * "MES NOTES" IS ENDED ONLY BY A BUILD THAT KNOWS WHAT IT ENDS: one before the self kind reads it
   * as an ordinary group, and its delete would take the notes from every device of the account
   * (legacy-compatibility.md, "Mes notes"). A current client says `?kind=self`; nothing else does.
   *
   * **ASKED ONLY ONCE THE CALLER IS KNOWN TO BE ALLOWED TO END THE GROUP** (its member, or its creator while
   * nobody holds a seat), the way `CallsService` asks after the membership: a stranger meets the
   * same `NOT_A_MEMBER` as for any other id and learns nothing about the group's kind.
   */
  private async assertSelfKindStated(
    groupId: string,
    caller: string | null,
    statedKind: string | undefined
  ): Promise<void> {
    const kindRow = await this.groupRepo.findOne({
      where: { id: groupId },
      select: { id: true, kind: true },
    });
    if (!isSelfConversation(kindRow) || statedKind === GROUP_KIND_SELF) return;
    this.logger.warn(
      `[DELETE_GROUP] REFUSED ${groupId.slice(0, 8)}… caller=${caller ? cutUserId(caller) : 'none'} - a self conversation, and the request does not say it knows the kind; nothing deleted`
    );
    throw new ForbiddenException(
      refusalBody(
        RefusalCode.SELF_CONVERSATION_KIND_UNSTATED,
        'this conversation can only be deleted by a client that knows it is "Mes notes"'
      )
    );
  }

  private makeTraceId(scope: string): string {
    return `${scope}-${crypto.randomUUID().slice(0, 8)}`;
  }

  /**
   * Removes the group row this request wrote, when the enrolment that had to follow it did not land.
   *
   * **NOT A REPAIR AND NOT A SWEEP.** It touches exactly one id, generated by this request moments
   * ago, which no other party has been told about and which owns no rows in any table - the
   * allowlist a destructive action needs, reduced to a single provable object. A general "delete
   * member-less groups" sweep would be a different thing entirely: the route's own no-device branch
   * creates one deliberately, so age and ownership would have to carry the proof instead.
   *
   * **It never masks what failed.** The caller is about to receive the refusal or the original
   * throw; this only stops a failed creation from leaving a permanent row behind, so its own failure
   * is logged at a level that accuses and goes no further.
   */
  private async discardUnenrolledGroup(
    groupId: string,
    traceId: string,
    why: string
  ): Promise<void> {
    try {
      await this.groupRepo.delete({ id: groupId });
      this.logger.warn(
        `[CREATE_GROUP][${traceId}] discarded group=${groupId} - ${why}. The row was written and ` +
          `its creator never enrolled, so it is removed rather than left as a member-less group`
      );
    } catch (e) {
      this.logger.error(
        `[CREATE_GROUP][${traceId}] could NOT discard group=${groupId} after ${why} - a member-less ` +
          `group row is now permanent, and nothing sweeps one: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  @UseGuards(HeaderAuthGuard)
  @Post('mls/groups')
  /**
   * Creates a new MLS group record on the server, and enrols the creator's device in it.
   *
   * **THE ENROLMENT IS A `pending -> active` TRANSITION LIKE ANY OTHER, AND IT USED TO BE THE ONE
   * THAT ASKED NOTHING.** It wrote `status: 'active'` straight to the repository: no addressability
   * gate, so a revoked or key-package-less device enrolled itself in a group it had just made
   * (WP-GHOST-1, which the other two paths refuse); and no identity check, so the client's
   * unresolved-identity placeholder could be stored as a real member - the 2026-08-27 defect
   * `updateInvitationStatus` was hardened against, reachable here the whole time.
   *
   * **The gate runs BEFORE the group row is written.** A refusal after it would leave a group with
   * no members at all, which is an orphan someone else has to purge; refusing first leaves nothing
   * behind. The endpoint can therefore answer 400, which is what the status endpoint already
   * answers for the same condition.
   *
   * **AND THE ENROLMENT AFTER IT CAN STILL FAIL, WHICH IS THE OUTCOME THE PARAGRAPH ABOVE SAYS THIS
   * ROUTE AVOIDS.** Measured on production 2026-09-14: one live group, three days old, with zero
   * members, zero commits, zero published base and zero queued frames - a `dm_groups` row written by
   * this route whose enrolment never landed. Nothing collects it: `findOrphanGroupIds` asks which
   * groups still own rows while their `dm_groups` row is GONE, which is the mirror of this case and
   * therefore blind to it. So the row is permanent, and it reads as a live group to every query that
   * counts them - which is how it was reported, on 2026-09-12, as "one group nobody can repair".
   *
   * The two writes are made atomic by hand: a refusal or a throw from the enrolment discards the row
   * this request wrote, before the failure is passed on. It is safe because the group was created
   * microseconds earlier by this same request and provably owns nothing - the one condition a
   * destructive action here needs. The failure is NEVER masked: the discard's own errors are logged
   * and the original refusal is what the caller receives.
   *
   * **THE CREATOR IS THE AUTHENTICATED CALLER, AND THE ROW RECORDS IT** (`Group.createdBy`, in
   * canonical form). The creation bootstrap enrols the group's recorded creator and nobody else; a
   * group with no recorded creator is bootstrapped by nobody. A body `createdBy` naming another
   * account is refused 403 before anything is written.
   */
  async createGroup(@Body() body: CreateGroupBodyDto, @Headers('x-user-id') headerUserId?: string) {
    const traceId = this.makeTraceId('create-grp');
    const header = sanitizeOptionalQueryValue(headerUserId, 'x-user-id');
    const caller = header ? canonicalUserId(header) : null;
    const kind = this.readCreationKind(body.kind, traceId);
    // THE SERVER KNOWS NO GROUP'S NAME (sealed names, slice C): refused before anything is written,
    // and its text is never read - only that one was stated. A DM's `self::peer` key passes.
    if (creationStatesAGroupName(body)) {
      this.logger.warn(
        `[CREATE_GROUP][${traceId}] REFUSED a group name stated (isGroup=${body.isGroup ?? true} kind=${kind} caller=${caller ? cutUserId(caller) : 'none'}) - the members carry it in their frames; no group row was written`
      );
      throw new BadRequestException(
        refusalBody(RefusalCode.GROUP_NAME_REFUSED, 'a group name is not accepted')
      );
    }
    if (caller && body.createdBy && canonicalUserId(String(body.createdBy)) !== caller) {
      this.logger.warn(
        `[CREATE_GROUP][${traceId}] REFUSED createdBy=${cutUserId(String(body.createdBy))} caller=${cutUserId(caller)} - a group is created by its caller; no group row was written`
      );
      throw new ForbiddenException(
        refusalBody(RefusalCode.MEMBERSHIP_NOT_ALLOWED, 'createdBy must be the caller')
      );
    }
    // A group with no creator device enrols nobody - there is no membership to gate, and the
    // creator reaches it through the ordinary invitation path like any other device.
    const enrolling = Boolean(body.createdBy && body.creatorDeviceId);
    // A NOTES CONVERSATION IS ITS CREATOR'S DEVICE FROM THE FIRST INSTANT: it is created by an
    // authenticated caller, enrolling the device that asked, or not at all - a self group nobody is
    // enrolled in would hold the account's one live slot (the unique index) for a conversation no
    // device can open.
    if (kind === GROUP_KIND_SELF && (!caller || !enrolling)) {
      this.logger.warn(
        `[CREATE_GROUP][${traceId}] REFUSED kind=self caller=${caller ? cutUserId(caller) : 'none'} creatorDevice=${body.creatorDeviceId ? 'set' : 'none'} - a notes conversation enrols its authenticated creator's device; no group row was written`
      );
      throw new BadRequestException('A self conversation needs its creator and its device');
    }
    const safeCreatorId = enrolling ? sanitizeIdentityValue(body.createdBy, 'createdBy') : '';
    const safeCreatorDeviceId = enrolling
      ? sanitizeIdentityValue(body.creatorDeviceId, 'creatorDeviceId')
      : '';

    if (enrolling) {
      const addressable = await this.messagingService.deviceAddressability(
        safeCreatorId,
        safeCreatorDeviceId
      );
      if (!addressable.ok) {
        this.logger.warn(
          `[CREATE_GROUP][${traceId}] REFUSED device=${safeCreatorId}:${safeCreatorDeviceId}` +
            ` reason=${addressable.reason} - no group row was written`
        );
        throw new BadRequestException(`Device is not addressable: ${addressable.reason}`);
      }
    }
    // THE CREATOR'S DEVICE HOLDS IT FROM THE FIRST EPOCH, so it must state the capability every other
    // device of the account is held to (`utils/self-conversation.ts`).
    if (
      kind === GROUP_KIND_SELF &&
      !(await deviceKnowsSelfConversation(this.groupRepo.manager, {
        userId: safeCreatorId,
        deviceId: safeCreatorDeviceId,
      }))
    ) {
      this.logger.warn(
        `[CREATE_GROUP][${traceId}] REFUSED kind=self device=${cutUserId(safeCreatorId)}:${safeCreatorDeviceId.slice(0, 12)} - its registration does not state the "Mes notes" capability; no group row was written`
      );
      throw new ForbiddenException(
        refusalBody(
          RefusalCode.SELF_CONVERSATION_DEVICE_UNAWARE,
          'this device has not stated that it knows "Mes notes"',
          { deviceIds: [safeCreatorDeviceId] }
        )
      );
    }

    const groupId = crypto.randomUUID();
    // THE NAME IS NOT PRINTED, only its length: what reaches here is a DM's `self::peer` key (a
    // group's name is refused above), and a log line copies it into journald, where it outlives the
    // row and escapes every deletion the conversation can ask for.
    this.logger.log(
      `[CREATE_GROUP][${traceId}] nameBytes=${Buffer.byteLength(typeof body.name === 'string' ? body.name : '', 'utf8')} createdBy=${body.createdBy} isGroup=${body.isGroup ?? true} kind=${kind} creatorDevice=${body.creatorDeviceId ?? 'none'} groupId=${groupId}`
    );
    let newGroup: Group;
    if (kind === GROUP_KIND_SELF) {
      // `caller` is set: refused above otherwise.
      newGroup = await this.insertSelfGroup(
        groupId,
        caller!,
        safeCreatorDeviceId,
        body.replaceUnheld === true,
        traceId
      );
    } else {
      const isGroup = body.isGroup ?? true;
      const row = {
        id: groupId,
        // A DM's `self::peer` key; a group stores none, a blank one included (sealed names, slice C).
        name: isGroup ? undefined : (body.name ?? undefined),
        isGroup,
        createdBy: caller,
      };
      const pair = !isGroup && caller ? parseDirectKey(body.name) : null;
      if (pair && pair.first === caller) {
        // ONE LIVE 1:1 PER (CREATOR, PEER), under a lock keyed by the pair (`utils/direct-pair.ts`):
        // the check and the insert cannot interleave with a second creation for the same person.
        const outcome = await insertDirectGroupOnce(this.groupRepo.manager, caller!, pair, (tx) =>
          tx.getRepository(Group).save(tx.getRepository(Group).create(row))
        );
        if ('existingId' in outcome) {
          this.logger.log(
            `[CREATE_GROUP][${traceId}] ANSWERED 409 direct caller=${cutUserId(caller!)} - a live seated 1:1 with this peer exists (${outcome.existingId}); no group row was written`
          );
          throw new ConflictException(
            refusalBody(
              RefusalCode.DIRECT_CONVERSATION_EXISTS,
              'A live direct conversation with this person already exists.',
              { groupId: outcome.existingId }
            )
          );
        }
        newGroup = outcome.created;
      } else {
        newGroup = this.groupRepo.create(row);
        await this.groupRepo.save(newGroup);
      }
    }

    // The creator made the group locally, so no Welcome is owed - but the row and the routing set
    // are written by the ONE writer, so they cannot disagree with the other two doors again.
    if (enrolling) {
      // THE THROW IS THE OTHER HALF, AND IT IS THE ONE PRODUCTION ACTUALLY TOOK. A refusal is a
      // race measured in microseconds; a database or Redis failure inside the enrolment is an
      // ordinary outage, and it left the row behind exactly the same way.
      let outcome: Awaited<ReturnType<MessagingService['activateDeviceMembership']>>;
      try {
        outcome = await this.messagingService.activateDeviceMembership(
          safeCreatorId,
          safeCreatorDeviceId,
          groupId,
          // The creator is in from the group's first epoch: no commit precedes it, so every commit
          // time is theirs (`DeviceGroupMembership.admittedByBaseEpoch`).
          { tag: 'CREATE_GROUP', authority: 'group_creator', admittedByBaseEpoch: 0 }
        );
      } catch (e) {
        await this.discardUnenrolledGroup(
          groupId,
          traceId,
          `the enrolment threw: ${e instanceof Error ? e.message : String(e)}`
        );
        throw e;
      }
      // The gate above already answered this, so a refusal here means the device was revoked in
      // the microseconds since - a real race, and the group it just made would be memberless.
      if (!outcome.ok) {
        await this.discardUnenrolledGroup(groupId, traceId, `enrolment refused: ${outcome.reason}`);
        throw new BadRequestException(`Device is not addressable: ${outcome.reason}`);
      }
    }

    this.logger.log(`[CREATE_GROUP][${traceId}] DONE groupId=${groupId}`);
    return {
      groupId,
      name: servedConversationName(newGroup),
      createdBy: body.createdBy,
      isGroup: newGroup.isGroup,
      kind: newGroup.kind,
    };
  }

  /**
   * The `kind` a creation asked for: absent or `conversation` is an ordinary group or 1:1, `self` is
   * "Mes notes" (migration 056). Anything else is refused 400 before anything is written - a value the
   * database CHECK would refuse anyway, answered here as the caller's error rather than a 500.
   */
  private readCreationKind(raw: unknown, traceId: string): GroupKind {
    if (raw === undefined || raw === null || raw === GROUP_KIND_CONVERSATION) {
      return GROUP_KIND_CONVERSATION;
    }
    if (raw === GROUP_KIND_SELF) return GROUP_KIND_SELF;
    this.logger.warn(
      `[CREATE_GROUP][${traceId}] REFUSED kind=${typeof raw === 'string' ? raw.slice(0, 16) : typeof raw} - not a group kind; no group row was written`
    );
    throw new BadRequestException('kind must be "conversation" or "self"');
  }

  /**
   * Writes the account's notes conversation, or refuses because one is already live - with the facts
   * the asking device decides on.
   *
   * **THE DATABASE DECIDES, NEVER A READ BEFORE THE WRITE.** The insert is `ON CONFLICT DO NOTHING`
   * against the unique partial index on (`createdBy`) over live self rows (migration 056): two devices
   * creating at the same instant both reach it, one row lands, and the other insert returns nothing.
   *
   * **A 409 IS NEVER A DEAD END.** It names the live group (`groupId`, never null: a row that ended
   * between the insert and the read is a slot freed, so the insert is tried again) and
   * `otherHolders`, the devices of the account other than the caller's that hold it
   * ({@link countOtherSelfHolders}). The client then opens it (it holds that group itself), waits for
   * the own-device Welcome (another device holds it), or asks again with `replaceUnheld`: a group no
   * other device holds is ended - re-read UNDER ITS SEAT LOCK, so a device admitted meanwhile keeps it
   * ({@link tombstoneGroupsIf}) - and a new one written. Its ciphertexts were readable by no device
   * that is left, so ending it loses nothing anyone could read.
   *
   * The row: `isGroup = false` (one person, never a group chat - the CHECK says so), no name (the
   * client draws "Mes notes" itself; the server never composes a title for it, since a frame to one's
   * own devices is always silent), the caller as `createdBy`.
   */
  private async insertSelfGroup(
    groupId: string,
    caller: string,
    callerDeviceId: string,
    replaceUnheld: boolean,
    traceId: string
  ): Promise<Group> {
    this.logger.log(
      `[CREATE_GROUP][${traceId}] self conversation asked owner=${cutUserId(caller)} replaceUnheld=${replaceUnheld}`
    );
    const manager = this.groupRepo.manager;
    // Bounded by the facts, not a clock: each pass either writes, refuses, or found the live row
    // ended - and a second ended row in a row is a defect, reported below.
    for (let attempt = 1; attempt <= 3; attempt++) {
      const inserted = await this.groupRepo
        .createQueryBuilder()
        .insert()
        .into(Group)
        .values({ id: groupId, isGroup: false, createdBy: caller, kind: GROUP_KIND_SELF })
        .orIgnore()
        .returning(['id'])
        .execute();
      if (((inserted.raw as unknown[] | undefined) ?? []).length > 0) {
        this.logger.log(
          `[CREATE_GROUP][${traceId}] self conversation written group=${groupId} owner=${cutUserId(caller)}`
        );
        return this.groupRepo.findOneOrFail({ where: { id: groupId } });
      }
      const live = await this.groupRepo.findOne({
        where: { createdBy: caller, kind: GROUP_KIND_SELF, deletedAt: IsNull() },
        select: { id: true },
      });
      if (!live) {
        this.logger.log(
          `[CREATE_GROUP][${traceId}] self conversation slot freed between the insert and the read - inserting again (attempt ${attempt})`
        );
        continue;
      }
      const otherHolders = await countOtherSelfHolders(manager, live.id, caller, callerDeviceId);
      if (replaceUnheld && otherHolders === 0) {
        const { ended } = await tombstoneGroupsIf(
          manager,
          this.redis,
          [live.id],
          async (tx, id) => (await countOtherSelfHolders(tx, id, caller, callerDeviceId)) === 0
        );
        if (ended.length === 1) {
          this.logger.warn(
            `[CREATE_GROUP][${traceId}] self conversation ${live.id} ENDED owner=${cutUserId(caller)} - no other device of the account held it, and the asking device holds it no more; writing a new one`
          );
          continue;
        }
        this.logger.log(
          `[CREATE_GROUP][${traceId}] self conversation ${live.id} kept - a device of the account was admitted before it could end`
        );
      }
      const holders = replaceUnheld
        ? await countOtherSelfHolders(manager, live.id, caller, callerDeviceId)
        : otherHolders;
      this.logger.log(
        `[CREATE_GROUP][${traceId}] REFUSED kind=self owner=${cutUserId(caller)} - a live notes conversation exists (${live.id}, otherHolders=${holders}); no group row was written`
      );
      throw new ConflictException(
        refusalBody(
          RefusalCode.SELF_CONVERSATION_EXISTS,
          'This account already holds a live self conversation.',
          { groupId: live.id, otherHolders: holders }
        )
      );
    }
    this.logger.error(
      `[CREATE_GROUP][${traceId}] self conversation NOT written owner=${cutUserId(caller)} - the slot was taken and freed three times in a row`
    );
    throw new InternalServerErrorException('The self conversation could not be written');
  }

  @UseGuards(HeaderAuthGuard)
  @Get('mls/groups/:groupId')
  /**
   * Retrieves metadata for a single group by its ID.
   *
   * **`baseEpoch` TRAVELS WITH IT, BECAUSE THIS IS THE CALL A LOCKED-OUT DEVICE ALREADY MAKES.**
   * `activeEpoch` is a column of the row and was already on the wire; the published external-join
   * base lives in `mls_group_info` and was not, so a device refused `stale_base` had no way to see
   * the two numbers converge except by attempting the join again. `GET /mls/users/:id/groups`
   * carries both for the same reason and says why - the pair IS the durable record of "a republish
   * is owed", and nothing else needs to store it.
   *
   * Measured on production 2026-09-12: one device ran the whole recovery cycle - four calls - once
   * a minute against group `4f87267a` for at least twenty-seven consecutive minutes, and every
   * pass could have ended on this one read. `null` means no base has ever been published, which is
   * NOT staleness: nothing has been lost, and a joiner asks for a Welcome instead.
   */
  async getGroup(@Param('groupId') groupId: string) {
    const g = await this.groupRepo.findOne({ where: { id: groupId } });
    if (!g) {
      this.logger.log(`[GET_GROUP] groupId=${groupId} found=false`);
      // ABSENCE IS SPELT AS JSON, because the client PURGES on it. A bare `null` leaves Nest as an
      // empty, untyped 200 - which a captive portal can answer too - so the client could only read
      // "absent" from the absence of an answer. An object with no `groupId` is what every client,
      // old or new, already reads as absent.
      return { found: false };
    }
    const base = await this.groupInfoRepo.findOne({
      select: { groupId: true, baseEpoch: true },
      where: { groupId: g.id },
    });
    this.logger.log(`[GET_GROUP] groupId=${groupId} found=true`);
    // `createdBy` is internal - it decides the creation bootstrap and nothing a client reads - so it
    // never leaves the service, whoever holds the id.
    // Nor does a GROUP's name: the server answers none (sealed names, slice C) - a DM's key only.
    return visibleGroupRow(g, base?.baseEpoch ?? null);
  }

  /**
   * `POST /mls/group-rows` - the rows of MANY groups in ONE request, each exactly as
   * `GET /mls/groups/:groupId` answers it (an absent id is `{ found: false }`, spelt the same).
   *
   * WHY: every key-distribution group (one per community and private salon) is absent from the
   * user's group list by construction, so a device asked `GET /mls/groups/:id` once per community
   * at EVERY connection - one distinct address each, which the host's crawl protection counts one
   * by one. One body replaces them. It carries the SAME information under the SAME guard as the
   * single read (no membership check, as there), so it discloses nothing the single read did not.
   *
   * A path of its own, never under `mls/groups/`, so no `mls/groups/:groupId` route can match it.
   * Old clients keep the single read.
   */
  @UseGuards(HeaderAuthGuard)
  @Post('mls/group-rows')
  async getGroupRows(
    @Body() body: GroupRowsRequest | undefined
  ): Promise<{ groups: Record<string, unknown> }> {
    const requested: unknown = body?.groupIds;
    if (!Array.isArray(requested)) throw new BadRequestException('groupIds must be an array');
    if (requested.length > GROUP_ROWS_MAX_GROUPS) {
      throw new BadRequestException(`At most ${GROUP_ROWS_MAX_GROUPS} groups per request`);
    }
    const ids = [...new Set(requested.map((g) => sanitizeQueryValue(g, 'groupId')))];
    // The id column is a uuid: the single read's route refuses anything else, so does this one.
    if (ids.some((id) => !UUID_RE.test(id)))
      throw new BadRequestException('groupIds must be uuids');
    const groups: Record<string, unknown> = {};
    if (ids.length === 0) return { groups };
    const rows = await this.groupRepo.find({ where: { id: In(ids) } });
    const bases = await this.groupInfoRepo.find({
      select: { groupId: true, baseEpoch: true },
      where: { groupId: In(ids) },
    });
    const baseOf = new Map(bases.map((b) => [b.groupId, b.baseEpoch]));
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of ids) {
      const g = byId.get(id);
      groups[id] = g ? visibleGroupRow(g, baseOf.get(id) ?? null) : { found: false };
    }
    this.logger.log(`[GET_GROUP_ROWS] asked=${ids.length} found=${byId.size}`);
    return { groups };
  }

  @UseGuards(HeaderAuthGuard)
  @Patch('mls/groups/:groupId/image')
  /**
   * Sets or clears the group's avatar (media-service id). Pass mediaId=null to remove the photo.
   * The caller must be an admitted member of the group.
   */
  async setGroupImage(
    @Param('groupId') groupId: string,
    @Body() body: SetGroupImageBodyDto,
    @Headers('x-user-id') headerUserId?: string
  ) {
    const safeGroupId = sanitizeQueryValue(groupId, 'groupId');
    await this.assertMayEditConversation('SET_GROUP_IMAGE', safeGroupId, headerUserId);
    const mediaId = body?.mediaId ?? null;
    if (mediaId !== null && !/^[a-zA-Z0-9_-]{1,128}$/.test(mediaId)) {
      throw new BadRequestException('Invalid mediaId format');
    }
    // A removal is one act whatever the picture was; only a SET says which kind it is.
    const sealed = mediaId !== null && body?.sealed === true;
    const frame = body?.frame;
    if (
      frame !== undefined &&
      (typeof frame !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(frame))
    ) {
      throw new BadRequestException('Invalid frame');
    }
    if (sealed && frame === undefined) {
      throw new BadRequestException(
        'A sealed picture is stated with the id of the frame that carries it (frame)'
      );
    }
    const previous = await this.groupRepo.findOne({
      select: { id: true, imageMediaId: true, imageSealed: true, imageAt: true },
      where: { id: safeGroupId },
    });
    if (frame !== undefined) {
      // THE DATE IS THE SERVER'S, NEVER THE CALLER'S: it is the receive time of the frame the caller
      // really sent into this group. A statement with no such frame has no date, so it is refused:
      // a member cannot pin the row with a made-up time and outrank every honest statement.
      const at = headerUserId
        ? await readOwnFrameReceivedAt(this.groupRepo.manager, safeGroupId, headerUserId, frame)
        : null;
      if (at === null) {
        this.logger.warn(
          `[SET_GROUP_IMAGE] group=${safeGroupId} refused: no frame ${frame} of the caller in this group`
        );
        throw new ForbiddenException('That statement names no frame of yours in this group');
      }
      return this.setDatedGroupImage(
        safeGroupId,
        mediaId,
        sealed,
        at,
        previous ?? null,
        headerUserId
      );
    }
    // A picture is only ever a picture THE CALLER uploaded (or the one this group already shows):
    // an id is not a secret, and a group that stores someone else's image would later release it.
    //
    // RESERVE BEFORE THE WRITE: the pin is both that ownership check and a durable claim in
    // media-service's index, so no delete is reserved or applied for the id until this call has
    // written the row and released it. Nothing is healed afterwards: the gap does not exist.
    const isNewImage = mediaId !== null && mediaId !== previous?.imageMediaId;
    const pinToken = isNewImage ? crypto.randomUUID() : null;
    const pinStartedAt = performance.now();
    if (isNewImage) {
      if (!headerUserId || !(await pinGroupAvatar(headerUserId, mediaId, pinToken!))) {
        this.logger.warn(
          `[SET_GROUP_IMAGE] group=${safeGroupId} refused: ${mediaId} was not uploaded by the caller`
        );
        throw new ForbiddenException('That image is not yours to use');
      }
    }
    // WHAT THE ROW HELD WHEN THIS WRITE REPLACED IT, read under the row lock in the write's own
    // transaction: the read at the top is stale by now (a pin call and a write later), and the release
    // and the revert below must act on the picture really replaced, never on that one.
    let replaced: LockedPicture | null | undefined;
    try {
      replaced = isNewImage
        ? await writeGroupImageBounded(this.groupRepo.manager, safeGroupId, mediaId, pinStartedAt)
        : // The SAME id again keeps the kind it has (a PATCH that does not say `sealed` must never
          // turn an encrypted picture into a public one the serving paths would then hand out);
          // only a removal clears it, and with it the date.
          await writeGroupImagePlain(this.groupRepo.manager, safeGroupId, mediaId);
    } catch (err) {
      if (isNewImage) await this.releasePinQuietly(mediaId, pinToken!);
      throw err;
    }
    // The picture really replaced (the locked read) wins over the stale first read; a row GONE at
    // lock time (`null`) leaves nothing replaced, so nothing is released from the stale read.
    const held: {
      imageMediaId?: string | null;
      imageSealed?: boolean;
      imageAt?: string | null;
    } | null =
      replaced === undefined
        ? (previous ?? null)
        : replaced
          ? {
              imageMediaId: replaced.id,
              imageSealed: replaced.sealed,
              imageAt: replaced.at === null ? null : String(replaced.at),
            }
          : null;
    this.logger.log(`[SET_GROUP_IMAGE] group=${safeGroupId} mediaId=${mediaId ?? 'null'}`);
    if (isNewImage) {
      // The row now names the id, so the pin is released. A pin that is not held means the object
      // may be gone, so the write is taken back: a TOMBSTONE is the designed case (the uploader was
      // erased mid-request, logged at info), a lost pin on a live object means a timeout bound
      // broke (logged at error). A release that cannot be made takes the write back too (the 503
      // the client retries); the pin it leaves is cleared by the reaper once it is long dead. A
      // revert that fails is logged and never replaces the error being thrown.
      const previousId = held?.imageMediaId ?? null;
      let outcome: 'held' | 'tombstoned' | 'lost';
      try {
        outcome = await releaseAvatarPin(mediaId, pinToken!);
      } catch (err) {
        await this.revertQuietly(
          safeGroupId,
          mediaId,
          previousId,
          held?.imageSealed === true,
          held?.imageAt ?? null
        );
        throw err;
      }
      if (outcome !== 'held') {
        if (outcome === 'tombstoned') {
          this.logger.log(
            `[SET_GROUP_IMAGE] group=${safeGroupId} ${mediaId} was deleted before the write was released (an erasure), the change is taken back`
          );
        } else {
          this.logger.error(
            `[SET_GROUP_IMAGE] DEFECT group=${safeGroupId} the pin of ${mediaId} was gone from a live object before its writer released it (a timeout bound broke), the change is taken back`
          );
        }
        await this.revertQuietly(
          safeGroupId,
          mediaId,
          previousId,
          held?.imageSealed === true,
          held?.imageAt ?? null
        );
        throw new ForbiddenException('That image is not yours to use');
      }
    }
    await this.releasePrevious(safeGroupId, held, mediaId);
    return { status: 'updated', imageMediaId: mediaId };
  }

  /**
   * The replaced (or removed) picture goes to its OWN release, after the change committed: a public
   * one to social-service's delete QUEUE (this service never deletes: the queue's drain reads every
   * reference and decides), a sealed one back to the idle clock ({@link releaseSealedImage}).
   */
  private async releasePrevious(
    groupId: string,
    previous: { imageMediaId?: string | null; imageSealed?: boolean } | null,
    next: string | null
  ): Promise<void> {
    if (previous?.imageSealed === true) {
      await this.releaseSealedUnlessShared(groupId, previous.imageMediaId, next);
    } else {
      await queueAvatarRelease(previous?.imageMediaId, next);
    }
  }

  /**
   * Releases a sealed picture to the idle clock only when NO OTHER group row still names it: the
   * object is the uploader's and a member may state the same upload in two groups, so one group
   * dropping it must never put the other's picture on the sweep. A group that still names it keeps it
   * archived (logged); a failed lookup releases nothing (the safe direction, logged at error).
   */
  private async releaseSealedUnlessShared(
    groupId: string,
    mediaId: string | null | undefined,
    next: string | null
  ): Promise<void> {
    if (!mediaId || mediaId === next) return;
    try {
      const named = (await this.groupRepo.manager.query(
        'SELECT 1 FROM "dm_groups" WHERE "imageMediaId" = $1 AND "id" <> $2 LIMIT 1',
        [mediaId, groupId]
      )) as unknown[];
      if (named.length > 0) {
        this.logger.log(
          `[SET_GROUP_IMAGE] group=${groupId} ${mediaId} is still the picture of another group, it stays archived`
        );
        return;
      }
    } catch (err) {
      this.logger.error(
        `[SET_GROUP_IMAGE] group=${groupId} could not tell whether another group names ${mediaId}, it stays archived (release it by hand if it is orphaned): ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return;
    }
    await releaseSealedImage(mediaId, next);
  }

  /**
   * A DATED PICTURE STATEMENT (2026-12-30): the sealed set and the removal of a client that sends the
   * group frame FIRST. `at` is the server's own receive time of that frame (its receipt, read by the
   * caller's `frame` id, never a number the caller names); the row follows the frame
   * ({@link writeDatedGroupImage}): it is written only now that the frame is delivered, and only when
   * this statement is newer than the one it holds, the rule every device orders by. So, FOR HONEST
   * CLIENTS, the row and the picture the members show name the same object whatever two concurrent
   * setters interleave (a member who names a frame of theirs that carries no picture dates a row
   * statement by it and can make the row and the members differ: the server cannot read frames, and
   * the harm stays that one member's own picture and its release), a frame that never arrived leaves
   * the row alone, and the picture released is always one that no
   * device still shows: the replaced one when this statement wins, THIS call's own when it loses.
   * The server checks the caller uploaded the object and classes it `archive`; it never sees a key.
   * A release that fails leaves the object archived (the safe direction), logged at error with its
   * id for a hand release; nothing re-lists it automatically.
   */
  private async setDatedGroupImage(
    groupId: string,
    mediaId: string | null,
    sealed: boolean,
    at: number,
    previous: { imageMediaId?: string | null; imageSealed?: boolean } | null,
    userId: string | undefined
  ) {
    if (mediaId !== null) {
      const unchanged = previous?.imageSealed === true && previous.imageMediaId === mediaId;
      if (!unchanged) {
        if (!userId || !(await ownsSealedImage(userId, mediaId))) {
          this.logger.warn(
            `[SET_GROUP_IMAGE] group=${groupId} refused: ${mediaId} was not uploaded by the caller`
          );
          throw new ForbiddenException('That image is not yours to use');
        }
        await keepSealedImage(mediaId);
      }
    }
    const written = await writeDatedGroupImage(
      this.groupRepo.manager,
      groupId,
      mediaId,
      sealed,
      at
    );
    if (!written.applied) {
      // Older than the row's statement (or no row): no device keeps this picture, so it goes back
      // (the util logged the decision).
      if (mediaId !== null) {
        await this.releaseSealedUnlessShared(groupId, mediaId, written.previous?.id ?? null);
      }
      return { status: 'stale' };
    }
    await this.releasePrevious(
      groupId,
      written.previous
        ? { imageMediaId: written.previous.id, imageSealed: written.previous.sealed }
        : null,
      mediaId
    );
    return { status: 'updated', imageMediaId: mediaId };
  }

  /** Releases a pin on a path that already fails: a failure of the release is logged, not thrown. */
  private async releasePinQuietly(mediaId: string, token: string): Promise<void> {
    try {
      await releaseAvatarPin(mediaId, token);
    } catch (err) {
      this.logger.error(
        `[SET_GROUP_IMAGE] the pin of ${mediaId} could not be released, the reaper clears it: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  /** {@link revertGroupImage} on a path that already fails: its own failure is logged, not thrown. */
  private async revertQuietly(
    groupId: string,
    written: string,
    previous: string | null,
    previousSealed: boolean,
    previousAt: string | null
  ): Promise<void> {
    try {
      await this.revertGroupImage(groupId, written, previous, previousSealed, previousAt);
    } catch (err) {
      this.logger.error(
        `[SET_GROUP_IMAGE] group=${groupId} the revert of ${written} FAILED, the row still names it: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  /** Takes a group picture write back, only while the row still names the id this call wrote. */
  private async revertGroupImage(
    groupId: string,
    written: string,
    previous: string | null,
    previousSealed: boolean,
    previousAt: string | null
  ): Promise<void> {
    const res = await this.groupRepo.update(
      { id: groupId, imageMediaId: written },
      { imageMediaId: previous, imageSealed: previousSealed, imageAt: previousAt }
    );
    this.logger.warn(
      `[SET_GROUP_IMAGE] group=${groupId} reverted ${written} -> ${previous ?? 'null'} (rows=${res?.affected ?? '?'})`
    );
  }

  @UseGuards(HeaderAuthGuard)
  @Delete('mls/groups/:groupId')
  /**
   * Soft-deletes a group, then hard-deletes everything it owns.
   *
   * THE WHOLE ACT IS {@link tombstoneGroups}, the one way a group ends. This route used to write the
   * tombstone, the sweep and the Redis pass itself - as did both internal routes - and a sequence
   * written three times is a sequence that drifts: it once named four tables by hand and left
   * `mls_commit_log`, `mls_group_info`, `group_invites` and `user_dismissed_groups` behind, which
   * the orphan sweep can never collect because the row deliberately SURVIVES as a tombstone.
   *
   * **ONLY AN ADMITTED MEMBER MAY END IT**, and the check runs before the tombstone. The tombstone
   * purges every seat, so a second delete - a client replaying an exit it still owes - is answered
   * the 403 `NOT_A_MEMBER`, which that replay reads as "already done" and stops owing.
   *
   * **AND ITS CREATOR, WHILE NOBODY HOLDS A SEAT** ({@link isCreatorsUnseatedGroup}): a creation
   * that failed between this service's `POST mls/groups` and the creator's `registerMember` left a
   * live row nobody could end - the client's cleanup delete met the 403, because the creator held
   * no seat yet (backlog, 2026-10-25).
   */
  async deleteGroup(
    @Param('groupId') groupId: string,
    @Headers('x-user-id') headerUserId?: string,
    @Query('kind') statedKind?: string,
    @Query('only') only?: string
  ) {
    const safeGroupId = sanitizeQueryValue(groupId, 'groupId');
    const header = sanitizeOptionalQueryValue(headerUserId, 'x-user-id');
    const caller = header ? canonicalUserId(header) : null;
    const manager = this.groupRepo.manager;
    if (caller && (await this.isCreatorsUnseatedGroup(manager, safeGroupId, caller))) {
      await this.assertSelfKindStated(safeGroupId, caller, statedKind);
      // RE-READ UNDER THE SEAT LOCK, in the transaction that ends it: a seat or a device written
      // since the read above makes this group someone's conversation, and the shortcut is refused.
      const { counts, ended } = await tombstoneGroupsIf(
        manager,
        this.redis,
        [safeGroupId],
        (tx, id) => this.isCreatorsUnseatedGroup(tx, id, caller)
      );
      if (ended.length === 0) {
        throw refuseNotAMember(
          this.logger,
          'DELETE_GROUP',
          safeGroupId,
          caller,
          ' - a seat or a device entered between the creator check and the tombstone'
        );
      }
      this.logger.log(
        `[DELETE_GROUP] ${safeGroupId.slice(0, 8)}… ended by its creator before any seat was written - a failed creation's cleanup, ` +
          `${totalGroupOwnedRows(counts)} row(s) purged: ${JSON.stringify(counts)}`
      );
      return { status: 'deleted' };
    }

    // `?only=unseated` asks for the creator's shortcut ALONE: a group a seat exists in is refused here,
    // never ended through the ordinary member path (a client repairing a stale row must not be able to
    // delete a conversation someone holds).
    if (only === 'unseated') {
      throw refuseNotAMember(
        this.logger,
        'DELETE_GROUP',
        safeGroupId,
        caller ?? 'none',
        ' - only=unseated, and the group is not an unseated creation of the caller'
      );
    }
    await this.assertMayEditConversation('DELETE_GROUP', safeGroupId, headerUserId);
    await this.assertSelfKindStated(safeGroupId, caller, statedKind);
    const counts = await tombstoneGroups(manager, this.redis, [safeGroupId]);

    this.logger.log(
      `[DELETE_GROUP] ${safeGroupId.slice(0, 8)}… soft-deleted, ` +
        `${totalGroupOwnedRows(counts)} row(s) purged: ${JSON.stringify(counts)}`
    );
    return { status: 'deleted' };
  }
}
