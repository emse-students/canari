/// <reference types="jest" />

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { In } from 'typeorm';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { InternalController } from './internal.controller';
import { PushToken } from '../entities/push-token.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { OneTimeKeyPackage } from '../entities/one-time-key-package.entity';
import { Group } from '../entities/group.entity';
import { GroupMember } from '../entities/group-member.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import { QueuedPayload } from '../entities/queued-payload.entity';
import { PinVerifier } from '../entities/pin-verifier.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { GroupInvite } from '../entities/group-invite.entity';
import { GroupMembershipInterval } from '../entities/group-membership-interval.entity';
import { SeatEviction } from '../entities/seat-eviction.entity';
import { JoinAskPush } from '../entities/join-ask-push.entity';
import { RevokedDeviceGroup } from '../entities/revoked-device-group.entity';
import { SentFrameReceipt } from '../entities/sent-frame-receipt.entity';
import { UninvitedEntry } from '../entities/uninvited-entry.entity';
import { GroupLastMessage } from '../entities/group-last-message.entity';
import { GroupDeparture } from '../entities/group-departure.entity';
import { MlsCommitLog } from '../entities/mls-commit-log.entity';
import { MlsGroupInfo } from '../entities/mls-group-info.entity';
import { UserDismissedGroup } from '../entities/user-dismissed-group.entity';
import { MessagingService } from '../services/messaging.service';

/**
 * The four internal routes a community's Graine key-distribution group is handled through.
 *
 * What is being protected here is not the happy path but two invariants the WP-20 enumeration audit
 * rests on: creating one writes NO `dm_group_members` and NO `DeviceGroupMembership` row. Every
 * conclusion in that audit - that account deletion, device registration and the sidebar can never
 * reach a distribution group - is void the day this stops holding, and nothing else would notice.
 *
 * CREATION is not PUBLISHING, and only the first of the two is empty. Publishing writes exactly one
 * device row, for the publisher itself, because the roster is otherwise written only by the commit
 * fan-out and the device that creates a group sends no commit. The audit is unaffected: that row
 * names a device that already holds the group, and `dm_group_members` is still never touched.
 */
describe('InternalController - the community distribution group', () => {
  const SECRET = 'internal-secret-for-tests';
  const WORKSPACE = 'ws-1';
  // The device that published, which is the device that created the MLS group.
  const PUBLISHER = { userId: 'alice@example.test', deviceId: 'web-alice-1' };

  let controller: InternalController;
  let groupRepo: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
    manager: { transaction: jest.Mock };
  };
  /** Every entity the delete route asked to purge, in the order it asked, `Group` excluded. */
  let purged: unknown[];
  let groupMemberRepo: { save: jest.Mock };
  let deviceGroupRepo: { save: jest.Mock; upsert: jest.Mock; delete: jest.Mock };
  let queuedMessageRepo: { delete: jest.Mock };
  let redis: { smembers: jest.Mock; srem: jest.Mock; del: jest.Mock };
  let messagingService: {
    readGroupInfo: jest.Mock;
    storeRefreshedGroupInfo: jest.Mock;
    activateDeviceMembership: jest.Mock;
    claimSeat: jest.Mock;
    evictSeats: jest.Mock;
  };
  let previousSecret: string | undefined;
  let seatLockQueries: string[];

  beforeEach(async () => {
    previousSecret = process.env.INTERNAL_SECRET;
    process.env.INTERNAL_SECRET = SECRET;

    purged = [];
    // The tombstone and the sweep of what the group owns share ONE transaction, so the fake runs the
    // callback with a manager that hands `Group` back to this very repo - which is what keeps the
    // assertions on `groupRepo.update` measuring the real write - and every other entity to a
    // counting fake, so a table dropped from the sweep shows up as a missing name.
    // The eviction runs in the same kind of transaction (under the seat lock), and its two deletes
    // land on the very repos the assertions below read.
    seatLockQueries = [];
    const transactionalManager = {
      query: jest.fn((sql: string, params: unknown[]) => {
        seatLockQueries.push(`${sql} ${JSON.stringify(params)}`);
        // The eviction's record answers generation 4, and a settlement finds its departure owed.
        if (sql.includes('INSERT INTO dm_seat_evictions') || sql.includes('"owedDeparture" = NULL'))
          return Promise.resolve([{ generation: 4 }]);
        return Promise.resolve([]);
      }),
      getRepository: jest.fn((entity: unknown) => {
        if (entity === Group) return groupRepo;
        purged.push(entity);
        if (entity === DeviceGroupMembership) return deviceGroupRepo;
        if (entity === QueuedMessage) return queuedMessageRepo;
        return { delete: jest.fn().mockResolvedValue({ affected: 1 }) };
      }),
    };
    groupRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((x: unknown) => x),
      save: jest.fn((x: Record<string, unknown>) => Promise.resolve({ ...x, id: 'g-new' })),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      manager: {
        transaction: jest.fn((cb: (m: unknown) => Promise<unknown>) => cb(transactionalManager)),
      },
    };
    groupMemberRepo = { save: jest.fn() };
    deviceGroupRepo = {
      save: jest.fn(),
      upsert: jest.fn(),
      delete: jest.fn().mockResolvedValue({ affected: 2 }),
    };
    queuedMessageRepo = { delete: jest.fn().mockResolvedValue({ affected: 5 }) };
    redis = {
      smembers: jest.fn().mockResolvedValue([]),
      srem: jest.fn().mockResolvedValue(1),
      del: jest.fn().mockResolvedValue(1),
    };
    messagingService = {
      readGroupInfo: jest.fn().mockResolvedValue(null),
      storeRefreshedGroupInfo: jest.fn().mockResolvedValue({ stored: true }),
      activateDeviceMembership: jest.fn().mockResolvedValue({ ok: true }),
      claimSeat: jest.fn(async (groupId: string, userId: string) => ({
        groupId,
        userId,
        generation: 0,
        owed: false,
      })),
      // The REAL eviction, run against this file's fakes: what the route deletes is the subject.
      evictSeats: jest.fn((groupId: string, userId: string, departure: unknown) =>
        (
          MessagingService.prototype.evictSeats as (
            this: unknown,
            g: string,
            u: string,
            d: unknown
          ) => Promise<unknown>
        ).call(
          {
            groupRepo,
            redis,
            deleteSeats: (MessagingService.prototype as unknown as { deleteSeats: unknown })
              .deleteSeats,
            removeRoutesOf: (MessagingService.prototype as unknown as { removeRoutesOf: unknown })
              .removeRoutesOf,
          },
          groupId,
          userId,
          departure
        )
      ),
    };
    // The publisher's entitlement is asked of social-service after its claim; entitled unless a
    // case says otherwise.
    jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        async () => new Response(JSON.stringify({ entitled: true }), { status: 200 })
      );

    const module: TestingModule = await Test.createTestingModule({
      controllers: [InternalController],
      providers: [
        { provide: getRepositoryToken(PushToken), useValue: {} },
        { provide: getRepositoryToken(KeyPackage), useValue: {} },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: {} },
        { provide: getRepositoryToken(Group), useValue: groupRepo },
        { provide: getRepositoryToken(GroupMember), useValue: groupMemberRepo },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: deviceGroupRepo },
        { provide: getRepositoryToken(QueuedMessage), useValue: queuedMessageRepo },
        { provide: getRepositoryToken(PinVerifier), useValue: {} },
        { provide: getRepositoryToken(RevokedDevice), useValue: {} },
        { provide: getRepositoryToken(RevokedDeviceGroup), useValue: {} },
        { provide: getRepositoryToken(GroupInvite), useValue: {} },
        { provide: getRepositoryToken(GroupMembershipInterval), useValue: {} },
        { provide: 'REDIS_CLIENT', useValue: redis },
        { provide: MessagingService, useValue: messagingService },
      ],
    }).compile();

    controller = module.get(InternalController);
    jest.spyOn(controller['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(controller['logger'], 'warn').mockImplementation(() => undefined);
    jest.spyOn(controller['logger'], 'error').mockImplementation(() => undefined);
    // The secret is read into a field at construction, so it has to be set before the module is
    // built; re-assert it here so a later mutation cannot silently disarm the guard tests.
    Object.defineProperty(controller, 'secret', { value: SECRET, writable: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (previousSecret === undefined) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = previousSecret;
  });

  describe('creation', () => {
    it('creates the group and writes NEITHER a membership row NOR a device membership', async () => {
      const got = await controller.createDistributionGroup(SECRET, {
        scope: 'workspace',
        scopeId: WORKSPACE,
      });

      expect(got).toEqual({ groupId: 'g-new', created: true });
      expect(groupRepo.create).toHaveBeenCalledWith({
        isGroup: true,
        distributionWorkspaceId: WORKSPACE,
      });
      // The two absences the WP-20 audit is built on. Asserted as absences because nothing else
      // in the system would ever complain about their presence.
      expect(groupMemberRepo.save).not.toHaveBeenCalled();
      expect(deviceGroupRepo.save).not.toHaveBeenCalled();
      expect(deviceGroupRepo.upsert).not.toHaveBeenCalled();
    });

    it('returns the existing group rather than a second one', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-existing' });

      const got = await controller.createDistributionGroup(SECRET, {
        scope: 'workspace',
        scopeId: WORKSPACE,
      });

      expect(got).toEqual({ groupId: 'g-existing', created: false });
      expect(groupRepo.save).not.toHaveBeenCalled();
    });

    it('re-reads the winner when the unique index rejects a concurrent insert', async () => {
      groupRepo.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'g-winner' });
      groupRepo.save.mockRejectedValue(new Error('duplicate key value violates unique constraint'));

      const got = await controller.createDistributionGroup(SECRET, {
        scope: 'workspace',
        scopeId: WORKSPACE,
      });

      // The caller asked for "the distribution group of this community" and there is exactly one:
      // a conflict it cannot act on would be a worse answer than the winner's id.
      expect(got).toEqual({ groupId: 'g-winner', created: false });
    });

    it('propagates a failure that is not the race, instead of inventing an id', async () => {
      groupRepo.save.mockRejectedValue(new Error('connection terminated'));

      await expect(
        controller.createDistributionGroup(SECRET, { scope: 'workspace', scopeId: WORKSPACE })
      ).rejects.toThrow('connection terminated');
    });

    it('refuses a call without the internal secret', async () => {
      await expect(
        controller.createDistributionGroup('wrong', { scope: 'workspace', scopeId: WORKSPACE })
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(groupRepo.save).not.toHaveBeenCalled();
    });

    it('refuses a call with no community', async () => {
      await expect(
        controller.createDistributionGroup(SECRET, { scope: 'workspace', scopeId: '  ' })
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('reading', () => {
    it('reports a group with nothing published as a group, not as an absence', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1', activeEpoch: 0 });

      const got = await controller.getDistributionGroup('workspace', WORKSPACE, SECRET);

      // The distinction the caller acts on: this community has a group and is waiting for its
      // first member to initialise the MLS state, which is not the same as having no group at all.
      expect(got).toEqual({ groupId: 'g-1', groupInfo: null, baseEpoch: null, activeEpoch: 0 });
    });

    it('returns the published GroupInfo when there is one', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1', activeEpoch: 4 });
      messagingService.readGroupInfo.mockResolvedValue({
        groupInfo: 'Z2k=',
        baseEpoch: 4,
        activeEpoch: 4,
      });

      expect(await controller.getDistributionGroup('workspace', WORKSPACE, SECRET)).toEqual({
        groupId: 'g-1',
        groupInfo: 'Z2k=',
        baseEpoch: 4,
        activeEpoch: 4,
      });
    });

    // WHAT `published` COULD NOT SAY (COMM-8, production 2026-08-25). The base is minted by a
    // fire-and-forget follow-up from the device whose commit was just accepted, and nothing else
    // ever mints one; lose it and the group's epoch advances while the base stays behind, so the
    // commit gate refuses every join built on it, for ever. A client told only "there is a base"
    // discovers that by being refused - and a distribution group has no Welcome fallback, so the
    // device is locked out of a salon it is entitled to until a HOLDER republishes.
    it('serves the group epoch beside the base, so a stale base is visible without a commit', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1', activeEpoch: 6 });
      messagingService.readGroupInfo.mockResolvedValue({
        groupInfo: 'Z2k=',
        baseEpoch: 3,
        activeEpoch: 6,
      });

      expect(await controller.getDistributionGroup('workspace', WORKSPACE, SECRET)).toEqual({
        groupId: 'g-1',
        groupInfo: 'Z2k=',
        baseEpoch: 3,
        activeEpoch: 6,
      });
    });

    // The group row is the authority for the ACTIVE epoch, not the GroupInfo row: with nothing
    // published there is no GroupInfo row to ask, and that is exactly the state where a caller
    // must still be able to tell "waiting for its first member" from "outrun".
    it('reads the active epoch from the group even when nothing is published', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1', activeEpoch: 6 });

      expect(await controller.getDistributionGroup('workspace', WORKSPACE, SECRET)).toEqual({
        groupId: 'g-1',
        groupInfo: null,
        baseEpoch: null,
        activeEpoch: 6,
      });
    });

    it('answers null for a community that has no group', async () => {
      expect(await controller.getDistributionGroup('workspace', WORKSPACE, SECRET)).toBeNull();
    });

    // ONE DOOR AT A TIME, SERVED WITH THE BASE (channel-encryption section 20). The asking device's
    // seat is read AFTER the base, so a base an Add stored is never served without that Add's seat.
    describe("the asking device's seat", () => {
      const order: string[] = [];
      const seatFixture = (
        rows: Array<{ deviceId: string; status: 'pending' | 'active' }>,
        welcomeQueued: boolean,
        lock: string | null | Error
      ) => {
        order.length = 0;
        groupRepo.findOne.mockResolvedValue({ id: 'g-1', activeEpoch: 4 });
        messagingService.readGroupInfo.mockImplementation(async () => {
          order.push('base');
          return { groupInfo: 'Z2k=', baseEpoch: 4, activeEpoch: 4 };
        });
        Object.assign(deviceGroupRepo, {
          find: jest.fn(async () => {
            order.push('seat');
            return rows;
          }),
        });
        Object.assign(queuedMessageRepo, {
          find: jest.fn(async () => (welcomeQueued ? [{ groupId: 'g-1' }] : [])),
        });
        Object.assign(redis, {
          mget: jest.fn(async () => {
            if (lock instanceof Error) throw lock;
            return [lock];
          }),
        });
      };
      const read = () =>
        controller.getDistributionGroup('workspace', WORKSPACE, SECRET, 'u-reader', 'web-1');

      it('serves a pending seat with an Add in flight, read after the base', async () => {
        seatFixture([{ deviceId: 'web-1', status: 'pending' }], false, 'u:d#t');

        expect((await read())?.seat).toEqual({
          status: 'pending',
          welcomeQueued: false,
          addInFlight: true,
        });
        expect(order).toEqual(['base', 'seat']);
      });

      it('serves a queued Welcome, an active seat, and no seat at all', async () => {
        seatFixture([{ deviceId: 'web-1', status: 'pending' }], true, null);
        expect((await read())?.seat).toEqual({
          status: 'pending',
          welcomeQueued: true,
          addInFlight: false,
        });

        seatFixture([{ deviceId: 'web-1', status: 'active' }], false, null);
        expect((await read())?.seat).toEqual({ status: 'active' });

        seatFixture([{ deviceId: 'tauri-1', status: 'pending' }], false, null);
        const got = await read();
        expect(got?.seat).toEqual({ status: 'none' });
        expect(got?.memberDevices).toEqual(['tauri-1']);
      });

      it('leaves addInFlight out when the add lock could not be read - unknown, never false', async () => {
        seatFixture([{ deviceId: 'web-1', status: 'pending' }], false, new Error('ECONNRESET'));

        expect((await read())?.seat).toEqual({ status: 'pending', welcomeQueued: false });
      });

      it('serves no seat when no device asked', async () => {
        seatFixture([{ deviceId: 'web-1', status: 'pending' }], false, null);

        const got = await controller.getDistributionGroup(
          'workspace',
          WORKSPACE,
          SECRET,
          'u-reader'
        );
        expect(got?.seat).toBeUndefined();
        expect(got?.memberDevices).toEqual(['web-1']);
      });
    });

    it('refuses a call without the internal secret', async () => {
      await expect(
        controller.getDistributionGroup('workspace', WORKSPACE, 'wrong')
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('publishing group info', () => {
    it("carries delivery's typed refusal of a base ahead of the group in the route's answer", async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1' });
      messagingService.storeRefreshedGroupInfo.mockResolvedValueOnce({
        stored: false,
        refused: 'base_ahead_of_group',
      });

      const got = await controller.publishDistributionGroupInfo('workspace', WORKSPACE, SECRET, {
        groupInfo: 'Z2k=',
        baseEpoch: 9,
        userId: PUBLISHER.userId,
        deviceId: PUBLISHER.deviceId,
      });

      expect(got).toEqual({ stored: false, refused: 'base_ahead_of_group', publisherActive: true });
    });

    it('routes to the same monotonic upsert the public route uses', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1' });

      const got = await controller.publishDistributionGroupInfo('workspace', WORKSPACE, SECRET, {
        groupInfo: 'Z2k=',
        baseEpoch: 7,
        userId: PUBLISHER.userId,
        deviceId: PUBLISHER.deviceId,
      });

      expect(got).toEqual({ stored: true, publisherActive: true });
      expect(messagingService.storeRefreshedGroupInfo).toHaveBeenCalledWith(
        'g-1',
        'Z2k=',
        7,
        'DISTRIBUTION_GROUP'
      );
    });

    // THE REGRESSION THIS FILE EXISTS TO HOLD. The roster is written by the commit fan-out, whose
    // activating device is the commit SENDER - so the device that CREATED the group sent no commit,
    // held no row, and was sent nothing on its own group: not the next member's external-join
    // commit, and not their request for the seed it alone could answer. Publishing is the only
    // moment the server learns which device that was, so it is the only place the row can be
    // written. Found on production 2026-08-20.
    it('puts the publishing device on the delivery roster, since nothing else ever will', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1' });

      await controller.publishDistributionGroupInfo('workspace', WORKSPACE, SECRET, {
        groupInfo: 'Z2k=',
        baseEpoch: 7,
        userId: PUBLISHER.userId,
        deviceId: PUBLISHER.deviceId,
      });

      expect(messagingService.activateDeviceMembership).toHaveBeenCalledWith(
        PUBLISHER.userId,
        PUBLISHER.deviceId,
        'g-1',
        {
          tag: 'DISTRIBUTION_PUBLISHER',
          authority: 'distribution_publisher',
          claim: { groupId: 'g-1', userId: PUBLISHER.userId, generation: 0, owed: false },
          // The publisher sends no commit: it HOLDS the published epoch 7, so it is recorded at
          // the base leading there, 6 - a frame a peer seals at 7 is one it can read. Recorded
          // only on a seat no commit admitted, which is not only the creator's: past the creation
          // (epoch 0) the publisher may have been in the tree long before, so the floor is
          // INFERRED and never withholds a frame.
          admittedByBaseEpoch: 6,
          admissionInferred: true,
        }
      );
    });

    it("records the CREATION's publish (epoch 0) as an admission, the creator path", async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1' });

      await controller.publishDistributionGroupInfo('workspace', WORKSPACE, SECRET, {
        groupInfo: 'Z2k=',
        baseEpoch: 0,
        userId: PUBLISHER.userId,
        deviceId: PUBLISHER.deviceId,
      });

      expect(messagingService.activateDeviceMembership).toHaveBeenCalledWith(
        PUBLISHER.userId,
        PUBLISHER.deviceId,
        'g-1',
        expect.objectContaining({ admittedByBaseEpoch: 0, admissionInferred: false })
      );
    });

    // THE CLAIM IS TAKEN BEFORE THE ENTITLEMENT IS ASKED, and both before anything is stored: the
    // seat is then written under the seat lock only if no eviction overtook the claim.
    it('claims the seat, then asks the entitlement, before it stores or activates anything', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1', distributionWorkspaceId: WORKSPACE });
      const order: string[] = [];
      messagingService.claimSeat.mockImplementation(async (groupId: string, userId: string) => {
        order.push('claim');
        return { groupId, userId, generation: 0, owed: false };
      });
      jest.mocked(globalThis.fetch).mockImplementation(async () => {
        order.push('entitlement');
        return new Response(JSON.stringify({ entitled: true }), { status: 200 });
      });
      messagingService.storeRefreshedGroupInfo.mockImplementation(async () => {
        order.push('store');
        return { stored: true };
      });
      messagingService.activateDeviceMembership.mockImplementation(async () => {
        order.push('activate');
        return { ok: true };
      });

      await controller.publishDistributionGroupInfo('workspace', WORKSPACE, SECRET, {
        groupInfo: 'Z2k=',
        baseEpoch: 7,
        userId: PUBLISHER.userId,
        deviceId: PUBLISHER.deviceId,
      });

      expect(order).toEqual(['claim', 'entitlement', 'store', 'activate']);
    });

    it('activates no publisher social-service no longer entitles - a departure raced the publish', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1', distributionWorkspaceId: WORKSPACE });
      jest
        .mocked(globalThis.fetch)
        .mockImplementation(
          async () => new Response(JSON.stringify({ entitled: false }), { status: 200 })
        );

      const got = await controller.publishDistributionGroupInfo('workspace', WORKSPACE, SECRET, {
        groupInfo: 'Z2k=',
        baseEpoch: 7,
        userId: PUBLISHER.userId,
        deviceId: PUBLISHER.deviceId,
      });

      expect(got).toEqual({ stored: true, publisherActive: false });
      expect(messagingService.activateDeviceMembership).not.toHaveBeenCalled();
    });

    it('stores nothing when the entitlement goes unanswered - a 503, never an acceptance', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1', distributionWorkspaceId: WORKSPACE });
      jest.mocked(globalThis.fetch).mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(
        controller.publishDistributionGroupInfo('workspace', WORKSPACE, SECRET, {
          groupInfo: 'Z2k=',
          baseEpoch: 7,
          userId: PUBLISHER.userId,
          deviceId: PUBLISHER.deviceId,
        })
      ).rejects.toMatchObject({ status: 503 });
      expect(messagingService.storeRefreshedGroupInfo).not.toHaveBeenCalled();
      expect(messagingService.activateDeviceMembership).not.toHaveBeenCalled();
    });

    // THE REFUSAL USED TO GO NOWHERE. The writer can refuse this device - revoked, or holding no
    // key package - and this door dropped the outcome, so a publisher excluded from the roster of
    // the group it had just made looked exactly like one that joined it. That publisher may be the
    // only device able to serve the group's first Welcome, so "nobody said anything" is the whole
    // cost: the group has no server and no reader learns why.
    it('carries the roster refusal in the answer, without claiming the GroupInfo failed', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1' });
      messagingService.activateDeviceMembership.mockResolvedValue({ ok: false, reason: 'revoked' });

      const got = await controller.publishDistributionGroupInfo('workspace', WORKSPACE, SECRET, {
        groupInfo: 'Z2k=',
        baseEpoch: 7,
        userId: PUBLISHER.userId,
        deviceId: PUBLISHER.deviceId,
      });

      // BOTH halves, and they disagree on purpose: the store happened, the roster write did not.
      // A throw here would report a failure that did not occur and invite a retry of finished work.
      expect(got).toEqual({ stored: true, publisherActive: false });
      expect(messagingService.storeRefreshedGroupInfo).toHaveBeenCalled();
    });

    // This door handed both fields to the one writer untouched - not even the shape allowlist every
    // other door applies - so the 2026-08-27 placeholder had a second road to a membership row.
    it("refuses the client's unresolved-identity placeholder, which it did not even shape-check", async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1' });

      await expect(
        controller.publishDistributionGroupInfo('workspace', WORKSPACE, SECRET, {
          groupInfo: 'Z2k=',
          baseEpoch: 7,
          userId: 'unknown',
          deviceId: PUBLISHER.deviceId,
        })
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(messagingService.activateDeviceMembership).not.toHaveBeenCalled();
    });

    it('refuses a body missing either field', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1' });

      await expect(
        controller.publishDistributionGroupInfo('workspace', WORKSPACE, SECRET, {
          groupInfo: 'Z2k=',
          ...PUBLISHER,
        })
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        controller.publishDistributionGroupInfo('workspace', WORKSPACE, SECRET, {
          baseEpoch: 1,
          ...PUBLISHER,
        })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(messagingService.storeRefreshedGroupInfo).not.toHaveBeenCalled();
    });

    // A publish that does not say WHO published is a group whose creator is on no roster - the
    // defect above, silently. It is refused rather than stored, because storing it would leave the
    // group looking healthy while nobody can be sent anything on it.
    it('refuses a publish that does not name the publishing device', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1' });

      await expect(
        controller.publishDistributionGroupInfo('workspace', WORKSPACE, SECRET, {
          groupInfo: 'Z2k=',
          baseEpoch: 1,
          userId: PUBLISHER.userId,
        })
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        controller.publishDistributionGroupInfo('workspace', WORKSPACE, SECRET, {
          groupInfo: 'Z2k=',
          baseEpoch: 1,
          deviceId: PUBLISHER.deviceId,
        })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(messagingService.storeRefreshedGroupInfo).not.toHaveBeenCalled();
      expect(messagingService.activateDeviceMembership).not.toHaveBeenCalled();
    });

    it('refuses to publish for a community with no group', async () => {
      await expect(
        controller.publishDistributionGroupInfo('workspace', WORKSPACE, SECRET, {
          groupInfo: 'Z2k=',
          baseEpoch: 1,
          ...PUBLISHER,
        })
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('deletion', () => {
    it('tombstones the group the same way every other group dies', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1' });

      expect(await controller.deleteDistributionGroup('workspace', WORKSPACE, SECRET)).toEqual({
        deleted: true,
      });
      // `In([id])` rather than the bare id: one group and many end the same way, through
      // `tombstoneGroups`, and the shape of the clause is that function's business - what this case
      // is about is that the scope columns are cleared with the tombstone, in one write.
      expect(groupRepo.update).toHaveBeenCalledWith(
        { id: In(['g-1']) },
        {
          deletedAt: expect.any(Date),
          distributionWorkspaceId: null,
          distributionChannelId: null,
          imageMediaId: null,
          imageSealed: false,
        }
      );
    });

    it('takes everything the group owns with it, through the one allowlist', async () => {
      // THIS ROUTE USED TO WRITE THE TOMBSTONE AND SWEEP NOTHING - no members, no device
      // memberships, no queued frames, no Redis keys. And because the row deliberately SURVIVES as a
      // tombstone, the orphan sweep could never collect what was left: that sweep only finds groups
      // with NO row at all. The residue was therefore permanent until the 90-day reaper. Measured on
      // production 2026-08-21: seven `queued_message` rows for one device, addressed to a community
      // distribution group this route had tombstoned five hours earlier, redelivered on every
      // connection since - each one a frame the device can neither decrypt nor ACK.
      groupRepo.findOne.mockResolvedValue({ id: 'g-1' });

      await controller.deleteDistributionGroup('workspace', WORKSPACE, SECRET);

      // The list is spelled out rather than imported: the point is that this route uses the SAME
      // definition of ownership as every other death, and a hand-written subset here is exactly the
      // defect. `Group` is absent because the tombstone is the one row that stays.
      //
      // AND `UserDismissedGroup` IS ABSENT FOR A DIFFERENT REASON ENTIRELY - it is a fact about a
      // PERSON, not about this group, and it is designed to outlive the group row (see its entity,
      // and `deleteGroupOwnedRows`'s `groupRowSurvives`). This is a SOFT delete: the tombstone
      // remains, discovery still runs against it, and the marker still answers a live question.
      // Dropping it would show a deleted banner to the one person who had asked for silence.
      expect(purged).toEqual([
        GroupMember,
        QueuedMessage,
        QueuedPayload,
        DeviceGroupMembership,
        MlsCommitLog,
        MlsGroupInfo,
        GroupInvite,
        GroupMembershipInterval,
        SeatEviction,
        JoinAskPush,
        RevokedDeviceGroup,
        SentFrameReceipt,
        UninvitedEntry,
        GroupLastMessage,
        GroupDeparture,
      ]);
      expect(purged).not.toContain(UserDismissedGroup);
      // In one unit of work with the tombstone: two statements outside a transaction leave a window
      // where the group is dead and its rows are not.
      expect(groupRepo.manager.transaction).toHaveBeenCalledTimes(1);
      // And the Redis keys, after the commit - `history:` above all, or the stream outlives the
      // group and answers reads it should not.
      expect(redis.del).toHaveBeenCalledWith(
        'history:g-1',
        'group:members:g-1',
        'pending_welcome:g-1',
        'group:parting:g-1'
      );
    });

    it('releases the scope in the same write, so the scope can be occupied again', async () => {
      // WITHOUT THIS THE ROW STAYS THE SCOPE'S GROUP AFTER IT DIES. `deletedAt` is a plain column,
      // not a `@DeleteDateColumn`, so the reuse read in `createDistributionGroup` still finds a
      // tombstone - and the scope's partial unique index does not exclude one either. Turning a
      // private salon public and private again therefore handed it back the very group it had just
      // retired, tombstone and old MLS tree included. Found on production 2026-08-20.
      groupRepo.findOne.mockResolvedValue({ id: 'g-chan', distributionChannelId: 'c-1' });

      await controller.deleteDistributionGroup('channel', 'c-1', SECRET);

      const calls = groupRepo.update.mock.calls;
      const [, patch] = calls[calls.length - 1];
      expect(patch.distributionChannelId).toBeNull();
      expect(patch.distributionWorkspaceId).toBeNull();
    });

    it('reports nothing to delete rather than failing', async () => {
      expect(await controller.deleteDistributionGroup('workspace', WORKSPACE, SECRET)).toEqual({
        deleted: false,
      });
      expect(groupRepo.update).not.toHaveBeenCalled();
    });

    it('refuses a call without the internal secret', async () => {
      await expect(
        controller.deleteDistributionGroup('workspace', WORKSPACE, 'wrong')
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(groupRepo.update).not.toHaveBeenCalled();
    });
  });

  describe('evicting one member', () => {
    const USER = 'u-departed';

    it('drops their routing rows, their queued frames and their live fanout entries', async () => {
      // Three stores, all keyed by the group, and none stands in for the others: the rows are what
      // a reconnect reads, the Redis set is what a live fanout reads, and the queue holds frames
      // already sealed for a device that was offline.
      groupRepo.findOne.mockResolvedValue({ id: 'g-1', distributionWorkspaceId: WORKSPACE });
      redis.smembers.mockResolvedValue([`${USER}:web-1`, `${USER}:tauri-1`, 'u-stays:web-1']);
      // The deletes join the lock's statements, so their order against it is one list.
      queuedMessageRepo.delete.mockImplementationOnce(async () => {
        seatLockQueries.push('queued-deleted');
        return { affected: 5 };
      });
      deviceGroupRepo.delete.mockImplementationOnce(async () => {
        seatLockQueries.push('devices-deleted');
        return { affected: 2 };
      });

      const result = await controller.evictFromDistributionGroup(
        'workspace',
        WORKSPACE,
        USER,
        SECRET
      );

      // The departure it begins is answered by its name, for social-service to record with its
      // roster write.
      expect(result).toEqual({
        evicted: true,
        memberships: 2,
        queued: 5,
        routes: 2,
        groupId: 'g-1',
        departure: 4,
      });
      // Under the group's seat lock, the one every claimed activation also takes, and RECORDED
      // there as a departure in progress (the call before social-service's roster write).
      // THE ONE ORDER (`utils/seat-eviction.ts`): the lock, the group's seat generation, the queue,
      // the device rows, then the record - the order a group's end and a removal take too, so none
      // waits on another's.
      expect(seatLockQueries[0]).toBe(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0)) ["seat:g-1"]'
      );
      expect(seatLockQueries[1]).toContain('UPDATE dm_groups SET "seatGeneration"');
      expect(seatLockQueries[1]).toContain('["g-1"]');
      expect(seatLockQueries[2]).toBe('queued-deleted');
      expect(seatLockQueries[3]).toBe('devices-deleted');
      expect(seatLockQueries[4]).toContain('INSERT INTO dm_seat_evictions');
      expect(seatLockQueries[4]).toContain(`["g-1","${USER}",true]`);
      expect(deviceGroupRepo.delete).toHaveBeenCalledWith({ groupId: 'g-1', userId: USER });
      expect(queuedMessageRepo.delete).toHaveBeenCalledWith({
        groupId: 'g-1',
        recipientId: USER,
      });
      expect(redis.srem).toHaveBeenCalledWith(
        'group:members:g-1',
        `${USER}:web-1`,
        `${USER}:tauri-1`
      );
    });

    it('settles the departure it names on the call made after the roster write', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1', distributionWorkspaceId: WORKSPACE });

      const result = await controller.evictFromDistributionGroup(
        'workspace',
        WORKSPACE,
        USER,
        SECRET,
        'after_roster_write',
        '3'
      );

      expect(seatLockQueries[1]).toContain('UPDATE dm_groups SET "seatGeneration"');
      expect(seatLockQueries[2]).toContain(`["g-1","${USER}",false]`);
      expect(seatLockQueries[3]).toContain('"owedDeparture" = NULL');
      expect(seatLockQueries[3]).toContain(`["g-1","${USER}",3]`);
      // And it cuts again: whatever a racing activation wrote before it is deleted.
      expect(deviceGroupRepo.delete).toHaveBeenCalledWith({ groupId: 'g-1', userId: USER });
      // It begins nothing, so it names nothing.
      expect(result).not.toHaveProperty('departure');
    });

    it.each([
      ['a phase it does not know', 'later', undefined],
      ['a settlement naming no departure', 'after_roster_write', undefined],
      ['a settlement naming no integer', 'after_roster_write', 'two'],
      ['a departure named without the phase', undefined, '3'],
    ])('refuses %s rather than guessing which call this is', async (_n, phase, departure) => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1', distributionWorkspaceId: WORKSPACE });

      await expect(
        controller.evictFromDistributionGroup(
          'workspace',
          WORKSPACE,
          USER,
          SECRET,
          phase,
          departure
        )
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(deviceGroupRepo.delete).not.toHaveBeenCalled();
    });

    it('touches nobody else in the fanout set', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1', distributionWorkspaceId: WORKSPACE });
      redis.smembers.mockResolvedValue(['u-stays:web-1']);

      const result = await controller.evictFromDistributionGroup(
        'workspace',
        WORKSPACE,
        USER,
        SECRET
      );

      expect(result.routes).toBe(0);
      expect(redis.srem).not.toHaveBeenCalled();
    });

    it('answers plainly for a community that has no distribution group', async () => {
      // A community created before Graine, or one whose group was already reaped. Not an error:
      // failing here would fail a departure that has otherwise completed.
      groupRepo.findOne.mockResolvedValue(null);

      await expect(
        controller.evictFromDistributionGroup('workspace', WORKSPACE, USER, SECRET)
      ).resolves.toEqual({ evicted: false, memberships: 0, queued: 0, routes: 0 });
      expect(deviceGroupRepo.delete).not.toHaveBeenCalled();
      expect(queuedMessageRepo.delete).not.toHaveBeenCalled();
    });

    it('refuses a call carrying the wrong internal secret', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1', distributionWorkspaceId: WORKSPACE });

      await expect(
        controller.evictFromDistributionGroup('workspace', WORKSPACE, USER, 'not-the-secret')
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(deviceGroupRepo.delete).not.toHaveBeenCalled();
      expect(queuedMessageRepo.delete).not.toHaveBeenCalled();
    });
  });

  describe('cancelling a departure social-service abandoned', () => {
    const USER = 'u-stays';
    /** The REAL settlement, against this file's fakes, with its log line silenced. */
    const realSettlement = () => {
      (
        messagingService as unknown as { settleCancelledDeparture: unknown }
      ).settleCancelledDeparture = (g: string, u: string, d: number) =>
        (
          MessagingService.prototype.settleCancelledDeparture as (
            this: unknown,
            g: string,
            u: string,
            d: number
          ) => Promise<boolean>
        ).call({ groupRepo, logger: { log: () => undefined } }, g, u, d);
    };

    it('settles that departure under the seat lock, and evicts nothing', async () => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1', distributionWorkspaceId: WORKSPACE });
      realSettlement();

      await expect(
        controller.cancelDistributionDeparture('workspace', WORKSPACE, USER, '3', SECRET)
      ).resolves.toEqual({ settled: true });
      expect(seatLockQueries[0]).toBe(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0)) ["seat:g-1"]'
      );
      expect(seatLockQueries[1]).toContain('"owedDeparture" = NULL');
      expect(seatLockQueries[1]).toContain(`["g-1","${USER}",3]`);
      expect(seatLockQueries).toHaveLength(2);
      expect(deviceGroupRepo.delete).not.toHaveBeenCalled();
      expect(redis.srem).not.toHaveBeenCalled();
    });

    it.each([['0'], ['two'], ['1.5']])('refuses a departure named %s', async (departure) => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-1', distributionWorkspaceId: WORKSPACE });
      realSettlement();

      await expect(
        controller.cancelDistributionDeparture('workspace', WORKSPACE, USER, departure, SECRET)
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(seatLockQueries).toHaveLength(0);
    });

    it('answers plainly for a scope with no group, and refuses the wrong secret', async () => {
      realSettlement();
      await expect(
        controller.cancelDistributionDeparture('workspace', WORKSPACE, USER, '3', SECRET)
      ).resolves.toEqual({ settled: false });
      await expect(
        controller.cancelDistributionDeparture('workspace', WORKSPACE, USER, '3', 'nope')
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(seatLockQueries).toHaveLength(0);
    });
  });

  describe('the scope, which decides which roster is served', () => {
    const CHANNEL = 'c-private';

    it('selects a private salon by its OWN column, never the community one', async () => {
      await controller.createDistributionGroup(SECRET, { scope: 'channel', scopeId: CHANNEL });

      // The whole point of the scope: a salon's group must be findable by nothing but the salon.
      // Creating it under `distributionWorkspaceId` would make it the community's group under a
      // different name, i.e. exactly the sharing this column was added to end.
      expect(groupRepo.create).toHaveBeenCalledWith({
        isGroup: true,
        distributionChannelId: CHANNEL,
      });
    });

    it.each([
      ['read', () => controller.getDistributionGroup('channel', CHANNEL, SECRET)],
      ['evict', () => controller.evictFromDistributionGroup('channel', CHANNEL, 'u-out', SECRET)],
      ['delete', () => controller.deleteDistributionGroup('channel', CHANNEL, SECRET)],
    ])('looks a salon up by its own column on %s', async (_name, call) => {
      groupRepo.findOne.mockResolvedValue({ id: 'g-chan', distributionChannelId: CHANNEL });

      await call();

      expect(groupRepo.findOne).toHaveBeenCalledWith({
        where: { distributionChannelId: CHANNEL },
      });
    });

    it.each([
      [
        'create',
        (scope: string) => controller.createDistributionGroup(SECRET, { scope, scopeId: 'x' }),
      ],
      ['read', (scope: string) => controller.getDistributionGroup(scope, 'x', SECRET)],
      ['evict', (scope: string) => controller.evictFromDistributionGroup(scope, 'x', 'u', SECRET)],
      ['delete', (scope: string) => controller.deleteDistributionGroup(scope, 'x', SECRET)],
    ])(
      'refuses an unknown scope on %s rather than defaulting to the community',
      async (_n, call) => {
        // A default would serve a private salon's caller the community's group - a silent
        // downgrade to the exact sharing this scope removes. Refusing is the only safe answer.
        for (const bad of ['', 'workspaces', 'user', undefined as unknown as string]) {
          await expect(call(bad)).rejects.toBeInstanceOf(BadRequestException);
        }
        expect(groupRepo.save).not.toHaveBeenCalled();
        expect(groupRepo.update).not.toHaveBeenCalled();
      }
    );
  });
});
