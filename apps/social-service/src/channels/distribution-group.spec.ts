import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Repository } from 'typeorm';
import { ChannelService } from './channel.service';
import { COMMUNITY_CREATIONS_PER_HOUR, COMMUNITY_OWNED_MAX_DEFAULT } from './community-limits';
import { Workspace } from './entities/workspace.entity';
import { Channel } from './entities/channel.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { SealedStateRecord } from './entities/sealed-state-record.entity';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelMessage } from './entities/channel-message.entity';
import { WorkspaceInvite } from './entities/workspace-invite.entity';
import { RedisService } from '../common/redis';
import { CHANNEL_PERMISSIONS } from './permissions';
import { fakeDepartureManager } from './departure-transaction.fake-spec';

/**
 * Social-service is the ONLY gate in front of a community's Graine key-distribution group: the
 * GroupInfo it hands out is the capability to enter that group and read every seed on it, and
 * community membership - the fact that authorizes it - lives in this service and nowhere else.
 *
 * So what these tests are really pinning down is that no path reaches chat-delivery without the
 * membership check having run first, and that a call this service cannot complete is reported as a
 * failure rather than as an empty answer. That rule used to hold HERE and nowhere else -
 * `userHasMlsDevices` failed open, and the day its URL was wrong it was a constant `true` - which
 * is why the mechanism was extracted to `internal/delivery.client.ts` on 2026-08-19 and both now
 * share it.
 */
describe('ChannelService - the community distribution group', () => {
  const SECRET = 'internal-secret-for-tests';
  const WORKSPACE = 'ws-1';
  const WORKSPACE_NAME = 'Les Canaris';
  const USER = 'u1';

  let fetchMock: jest.Mock;
  let previousSecret: string | undefined;

  /** A fetch answering 200 with `payload`, recording every call for the assertions below. */
  function answerWith(payload: unknown, ok = true): jest.Mock {
    return jest.fn(() =>
      Promise.resolve({
        ok,
        status: ok ? 200 : 500,
        text: () => Promise.resolve(JSON.stringify(payload)),
      } as unknown as Response)
    );
  }

  /** `null` means "the deployment has no INTERNAL_SECRET"; `undefined` would hit the default. */
  function makeService(secret: string | null = SECRET) {
    if (secret === null) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = secret;

    const workspaceRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      find: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn((x: Record<string, unknown>) => x),
      save: jest.fn((x: Record<string, unknown>) => Promise.resolve({ id: WORKSPACE, ...x })),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      manager: {
        // The deletion takes the community removal lock (`query`) and asks its premise again
        // through the member and role repositories.
        transaction: jest.fn((cb: (m: Record<string, unknown>) => Promise<void>) =>
          cb({
            delete: jest.fn().mockResolvedValue({ affected: 1 }),
            query: jest.fn().mockResolvedValue([]),
            getRepository: (entity: unknown) => (entity === ChannelRole ? roleRepo : memberRepo),
          })
        ),
      },
    };
    const channelRepo = {
      maximum: jest.fn().mockResolvedValue(null),
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((x: Record<string, unknown>) => x),
      save: jest.fn((x: Record<string, unknown>) => Promise.resolve({ id: 'c-1', ...x })),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const roleRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      create: jest.fn((x: Record<string, unknown>) => x),
      save: jest.fn((x: Record<string, unknown>) => Promise.resolve({ id: 'r-1', ...x })),
    };
    const memberRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((x: Record<string, unknown>) => x),
      save: jest.fn((x: Record<string, unknown>) => Promise.resolve(x)),
      delete: jest.fn(),
      maximum: jest.fn().mockResolvedValue(null),
    };
    const departures = fakeDepartureManager(() => ({ channelRepo, memberRepo, roleRepo }));
    Object.assign(memberRepo, { manager: departures });
    const messageRepo = { delete: jest.fn(), manager: { transaction: jest.fn() } };
    const inviteRepo = { findOne: jest.fn(), find: jest.fn().mockResolvedValue([]) };
    const redis = { publishChannelEvent: jest.fn(() => Promise.resolve()) };

    const service = new ChannelService(
      workspaceRepo as unknown as Repository<Workspace>,
      channelRepo as unknown as Repository<Channel>,
      roleRepo as unknown as Repository<ChannelRole>,
      memberRepo as unknown as Repository<ChannelMember>,
      messageRepo as unknown as Repository<ChannelMessage>,
      inviteRepo as unknown as Repository<WorkspaceInvite>,
      redis as unknown as RedisService
    );
    jest.spyOn(service['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
    jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);

    return { service, workspaceRepo, channelRepo, roleRepo, memberRepo, redis, departures };
  }

  beforeEach(() => {
    previousSecret = process.env.INTERNAL_SECRET;
    fetchMock = answerWith({ groupId: 'g-1', created: true });
    global.fetch = fetchMock as unknown as typeof fetch;
    // Half these tests drive failure paths on purpose, and every one of them logs at ERROR by
    // design. Silenced at the prototype because the client's logger is module-level: an expected
    // error printed by a passing suite is exactly the line whose successor nobody reads.
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (previousSecret === undefined) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = previousSecret;
  });

  describe('a community is created with its distribution group', () => {
    it('stores the group id chat-delivery minted', async () => {
      const { service, workspaceRepo } = makeService();

      const created = await service.createWorkspace({
        name: 'Test',
        slug: 'test',
        createdBy: USER,
      });

      expect(created.distributionGroupId).toBe('g-1');
      // Saved twice: the row, then the row carrying its group id. The second save is what makes
      // the pointer durable - without it the community would look created and be unusable.
      expect(workspaceRepo.save).toHaveBeenCalledTimes(2);
    });

    it('stores the name trimmed, under the slug asked for', async () => {
      const { service, workspaceRepo } = makeService();

      await service.createWorkspace({
        name: '  Les Canaris 🐤 ',
        slug: 'les-canaris',
        createdBy: USER,
      });

      expect(workspaceRepo.create).toHaveBeenCalledWith({
        name: 'Les Canaris 🐤',
        slug: 'les-canaris',
        createdBy: USER,
      });
    });

    it.each([
      ['no name', { name: '   ', slug: 'test' }],
      ['a name that is not text', { name: { $ne: '' }, slug: 'test' }],
      ['a name of 81 characters', { name: 'a'.repeat(81), slug: 'test' }],
      ['a name holding a line break', { name: 'Les\nCanaris', slug: 'test' }],
      ['no slug', { name: 'Test', slug: '' }],
      ['a slug that is not text', { name: 'Test', slug: ['test'] }],
      ['a slug of 49 characters', { name: 'Test', slug: 'a'.repeat(49) }],
      ['a slug with an uppercase letter', { name: 'Test', slug: 'Test' }],
      ['a slug with a slash', { name: 'Test', slug: 'a/b' }],
      ['a slug ending with a hyphen', { name: 'Test', slug: 'test-' }],
    ])('refuses %s with a 400, and reads and writes nothing', async (_what, body) => {
      const { service, workspaceRepo } = makeService();

      await expect(
        service.createWorkspace({ ...body, createdBy: USER } as never)
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(workspaceRepo.findOne).not.toHaveBeenCalled();
      expect(workspaceRepo.count).not.toHaveBeenCalled();
      expect(workspaceRepo.save).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('logs neither the name nor the slug of the community it creates', async () => {
      const { service } = makeService();

      await service.createWorkspace({
        name: 'Les Canaris Secrets',
        slug: 'les-canaris-secrets',
        createdBy: USER,
      });

      const lines = (service['logger'].log as jest.Mock).mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => l.includes('[WORKSPACE] create'))).toBe(true);
      for (const line of lines) {
        expect(line).not.toContain('Canaris');
        expect(line).not.toContain('canaris');
      }
    });

    it.each([
      ['a name', { name: ' ', slug: 'test' }, 'COMMUNITY_NAME_INVALID'],
      ['a slug', { name: 'Test', slug: 'Te st' }, 'COMMUNITY_SLUG_INVALID'],
    ])('names the refusal of %s by its code', async (_what, body, code) => {
      const { service } = makeService();

      const refusal = await service
        .createWorkspace({ ...body, createdBy: USER })
        .catch((e: unknown) => e);

      expect((refusal as BadRequestException).getResponse()).toMatchObject({ code });
    });

    it('refuses an eleventh community in one hour with a 429, counted from the table', async () => {
      const { service, workspaceRepo } = makeService();
      // The first count asked is the last hour's.
      workspaceRepo.count.mockResolvedValueOnce(COMMUNITY_CREATIONS_PER_HOUR);

      const refusal = (await service
        .createWorkspace({ name: 'Test', slug: 'test', createdBy: USER })
        .catch((e: unknown) => e)) as HttpException;

      expect(refusal.getStatus()).toBe(429);
      expect(refusal.getResponse()).toMatchObject({ code: 'COMMUNITY_CREATION_RATE' });
      const [{ where }] = workspaceRepo.count.mock.calls[0] as [{ where: Record<string, unknown> }];
      expect(where.createdBy).toBe(USER);
      expect(where.createdAt).toBeDefined();
      expect(workspaceRepo.save).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('refuses a community past the twenty one account may hold, with a 403', async () => {
      const { service, workspaceRepo } = makeService();
      workspaceRepo.count
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(COMMUNITY_OWNED_MAX_DEFAULT);

      const refusal = (await service
        .createWorkspace({ name: 'Test', slug: 'test', createdBy: USER })
        .catch((e: unknown) => e)) as HttpException;

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect(refusal.getResponse()).toMatchObject({ code: 'COMMUNITY_OWNED_LIMIT' });
      expect(workspaceRepo.count).toHaveBeenLastCalledWith({ where: { createdBy: USER } });
      expect(workspaceRepo.save).not.toHaveBeenCalled();
    });

    it('creates the twentieth', async () => {
      const { service, workspaceRepo } = makeService();
      workspaceRepo.count
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(COMMUNITY_OWNED_MAX_DEFAULT - 1);

      await service.createWorkspace({ name: 'Test', slug: 'test', createdBy: USER });

      expect(workspaceRepo.save).toHaveBeenCalled();
    });

    it("answers the creator's whole standing, moderation included", async () => {
      const { service } = makeService();

      const created = await service.createWorkspace({
        name: 'Test',
        slug: 'test',
        createdBy: USER,
      });

      // `viewerCanModerate` was missing from this answer, so the client read the creator as a
      // plain member until the next listing: no pin and no poll close until a reload.
      expect(created).toEqual(
        expect.objectContaining({
          viewerCanManage: true,
          viewerCanModerate: true,
          viewerCanManageChannels: true,
        })
      );
    });

    it('unwinds the community when the group cannot be created', async () => {
      const { service, workspaceRepo, channelRepo } = makeService();
      global.fetch = jest.fn(() => Promise.reject(new Error('ECONNREFUSED'))) as unknown as never;

      await expect(
        service.createWorkspace({ name: 'Test', slug: 'test', createdBy: USER })
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      // The row goes, so the slug is not held hostage by a community whose salons could never be
      // encrypted, and nothing downstream of it was created either.
      expect(workspaceRepo.delete).toHaveBeenCalledWith({ id: WORKSPACE });
      expect(channelRepo.save).not.toHaveBeenCalled();
    });

    it('unwinds it just the same when chat-delivery answers a non-2xx', async () => {
      const { service, workspaceRepo } = makeService();
      global.fetch = answerWith({}, false) as unknown as typeof fetch;

      await expect(
        service.createWorkspace({ name: 'Test', slug: 'test', createdBy: USER })
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(workspaceRepo.delete).toHaveBeenCalledWith({ id: WORKSPACE });
    });

    it('refuses to proceed at all when INTERNAL_SECRET is unset', async () => {
      const { service, workspaceRepo } = makeService(null);

      await expect(
        service.createWorkspace({ name: 'Test', slug: 'test', createdBy: USER })
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      // Fails CLOSED: a misconfigured deployment must be visible, not quietly produce communities
      // with no key distribution at all.
      expect(fetchMock).not.toHaveBeenCalled();
      expect(workspaceRepo.delete).toHaveBeenCalledWith({ id: WORKSPACE });
    });
  });

  describe('serving the group to a member', () => {
    it('refuses a user who is not in the community, without asking chat-delivery', async () => {
      const { service, workspaceRepo, memberRepo } = makeService();
      workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE });
      memberRepo.findOne.mockResolvedValue(null);

      await expect(service.getDistributionGroupForMember(WORKSPACE, USER)).rejects.toBeInstanceOf(
        ForbiddenException
      );
      // The check is the point: reaching chat-delivery first would mean the capability had already
      // been fetched for someone with no right to it.
      expect(fetchMock).not.toHaveBeenCalled();
    });

    // It said `archived` until 2026-08-20, and the mock has always returned null - i.e. it was
    // asserting a missing row while claiming to assert a hidden one. The column is gone; the
    // behaviour it named never existed here.
    it('refuses on a community that does not exist', async () => {
      const { service, workspaceRepo } = makeService();
      workspaceRepo.findOne.mockResolvedValue(null);

      await expect(service.getDistributionGroupForMember(WORKSPACE, USER)).rejects.toBeInstanceOf(
        NotFoundException
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('passes an uninitialised group through as a state, not an error', async () => {
      const { service, workspaceRepo, memberRepo } = makeService();
      workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE });
      memberRepo.findOne.mockResolvedValue({ workspaceId: WORKSPACE, userId: USER });
      global.fetch = answerWith({
        groupId: 'g-1',
        groupInfo: null,
        baseEpoch: null,
      }) as unknown as typeof fetch;

      // The caller has to act on this: it is the first member in, and the one that will create the
      // MLS group and publish back. An exception here would leave nobody able to start.
      expect(await service.getDistributionGroupForMember(WORKSPACE, USER)).toEqual({
        groupId: 'g-1',
        groupInfo: null,
        baseEpoch: null,
        activeEpoch: 0,
      });
    });

    it('returns the published GroupInfo to a member', async () => {
      const { service, workspaceRepo, memberRepo } = makeService();
      workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE });
      memberRepo.findOne.mockResolvedValue({ workspaceId: WORKSPACE, userId: USER });
      global.fetch = answerWith({
        groupId: 'g-1',
        groupInfo: 'Z2k=',
        baseEpoch: 3,
      }) as unknown as typeof fetch;

      expect(await service.getDistributionGroupForMember(WORKSPACE, USER)).toEqual({
        groupId: 'g-1',
        groupInfo: 'Z2k=',
        baseEpoch: 3,
        // Absent from the answer -> it reads as the base, never as 0: "nothing known to be stale"
        // is the only safe reading of an older delivery build, because 0 would mark every base
        // ahead of its group and stop every joiner instead of the doomed ones.
        activeEpoch: 3,
      });
    });

    it('carries a base the group has outrun through as TWO epochs', async () => {
      const { service, workspaceRepo, memberRepo } = makeService();
      workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE });
      memberRepo.findOne.mockResolvedValue({ workspaceId: WORKSPACE, userId: USER });
      global.fetch = answerWith({
        groupId: 'g-1',
        groupInfo: 'Z2k=',
        baseEpoch: 3,
        activeEpoch: 5,
      }) as unknown as typeof fetch;

      // COLLAPSING THESE INTO ONE NUMBER IS THE DEFECT (COMM-8, production 2026-08-25). A base at 3
      // under a group at 5 is refused by the commit gate every time, so a client told only "there
      // is a base" builds a tree, submits, is refused, and repeats - for ever, because nothing but
      // a member holding the tree can republish. Both numbers travel, or the client cannot tell
      // "joinable" from "permanently unjoinable" without asking.
      expect(await service.getDistributionGroupForMember(WORKSPACE, USER)).toEqual({
        groupId: 'g-1',
        groupInfo: 'Z2k=',
        baseEpoch: 3,
        activeEpoch: 5,
      });
    });

    describe("the asking device's seat, served with the base", () => {
      // Channel-encryption section 20: a joiner judges the base it builds on against a seat read
      // AFTER that base, in ONE answer, so an Add that stored the base is always seen with its seat.
      const member = () => {
        const made = makeService();
        made.workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE });
        made.memberRepo.findOne.mockResolvedValue({ workspaceId: WORKSPACE, userId: USER });
        return made;
      };

      it('names the device on the delivery read and passes a pending seat through', async () => {
        const { service } = member();
        const fetchSpy = answerWith({
          groupId: 'g-1',
          groupInfo: 'Z2k=',
          baseEpoch: 6,
          seat: { status: 'pending', welcomeQueued: true, addInFlight: false },
        });
        global.fetch = fetchSpy as unknown as typeof fetch;

        const ref = await service.getDistributionGroupForMember(WORKSPACE, USER, 'web-dev-1');

        expect(String((fetchSpy as jest.Mock).mock.calls[0][0])).toContain('&deviceId=web-dev-1');
        expect(ref.seat).toEqual({ status: 'pending', welcomeQueued: true, addInFlight: false });
      });

      it('keeps an unread add lock unknown, never false', async () => {
        const { service } = member();
        global.fetch = answerWith({
          groupId: 'g-1',
          groupInfo: 'Z2k=',
          baseEpoch: 6,
          seat: { status: 'pending', welcomeQueued: false },
        }) as unknown as typeof fetch;

        const ref = await service.getDistributionGroupForMember(WORKSPACE, USER, 'web-dev-1');

        expect(ref.seat).toEqual({ status: 'pending', welcomeQueued: false });
        expect(ref.seat).not.toHaveProperty('addInFlight');
      });

      it('drops a seat it cannot read rather than passing a guess', async () => {
        const { service } = member();
        global.fetch = answerWith({
          groupId: 'g-1',
          groupInfo: 'Z2k=',
          baseEpoch: 6,
          seat: { status: 'pending' },
        }) as unknown as typeof fetch;

        const ref = await service.getDistributionGroupForMember(WORKSPACE, USER, 'web-dev-1');

        expect(ref).not.toHaveProperty('seat');
      });

      it('asks for no seat when no device is named', async () => {
        const { service } = member();
        const fetchSpy = answerWith({
          groupId: 'g-1',
          groupInfo: 'Z2k=',
          baseEpoch: 6,
          seat: { status: 'active' },
        });
        global.fetch = fetchSpy as unknown as typeof fetch;

        const ref = await service.getDistributionGroupForMember(WORKSPACE, USER);

        expect(String((fetchSpy as jest.Mock).mock.calls[0][0])).not.toContain('deviceId');
        expect(ref).not.toHaveProperty('seat');
      });
    });

    it('says loudly that a community has no distribution group at all', async () => {
      const { service, workspaceRepo, memberRepo } = makeService();
      workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE });
      memberRepo.findOne.mockResolvedValue({ workspaceId: WORKSPACE, userId: USER });
      global.fetch = answerWith(null) as unknown as typeof fetch;

      // Carried as a code, never a sentence: the client has to tell this apart from "not a member"
      // and from "delivery is down", and a distinction carried in prose is one no call site makes.
      await expect(service.getDistributionGroupForMember(WORKSPACE, USER)).rejects.toMatchObject({
        response: { code: 'WORKSPACE_HAS_NO_DISTRIBUTION_GROUP' },
      });
    });

    it('reports an unreachable chat-delivery as unavailable, not as an empty community', async () => {
      const { service, workspaceRepo, memberRepo } = makeService();
      workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE });
      memberRepo.findOne.mockResolvedValue({ workspaceId: WORKSPACE, userId: USER });
      global.fetch = jest.fn(() => Promise.reject(new Error('timeout'))) as unknown as never;

      await expect(service.getDistributionGroupForMember(WORKSPACE, USER)).rejects.toBeInstanceOf(
        ServiceUnavailableException
      );
    });
  });

  describe('publishing group info', () => {
    it('refuses a user who is not in the community', async () => {
      const { service, workspaceRepo, memberRepo } = makeService();
      workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE });
      memberRepo.findOne.mockResolvedValue(null);

      await expect(
        service.publishDistributionGroupInfoForMember(WORKSPACE, USER, 'Z2k=', 2, 'web-1')
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('forwards a member GroupInfo and reports what the far side stored', async () => {
      const { service, workspaceRepo, memberRepo } = makeService();
      workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE });
      memberRepo.findOne.mockResolvedValue({ workspaceId: WORKSPACE, userId: USER });
      const fetchSpy = answerWith({ stored: false });
      global.fetch = fetchSpy as unknown as typeof fetch;

      // `stored: false` is the monotonic rule refusing to regress the base epoch - a legitimate
      // outcome the caller must see rather than a failure.
      //
      // `publisherActive: true` FROM AN ANSWER THAT DID NOT MENTION IT, for the reason `activeEpoch`
      // falls back to the base: a delivery build older than 2026-09-14 sends no such field, and it
      // must read as "nothing known to be wrong" rather than as a refusal that never happened.
      expect(
        await service.publishDistributionGroupInfoForMember(WORKSPACE, USER, 'Z2k=', 2, 'web-1')
      ).toEqual({ stored: false, publisherActive: true });
      expect(String(fetchSpy.mock.calls[0][0])).toContain(
        `/api/internal/mls/distribution-groups/workspace/${WORKSPACE}/group-info`
      );
      // THE PUBLISHER TRAVELS WITH THE BASE, because publishing is how the device that created the
      // MLS group gets into the group's delivery roster - nothing else ever writes it one, and
      // without a row it receives nothing on the group it just made.
      expect(JSON.parse(String(fetchSpy.mock.calls[0][1].body))).toEqual({
        groupInfo: 'Z2k=',
        baseEpoch: 2,
        userId: USER,
        deviceId: 'web-1',
      });
    });

    // THE OTHER HALF OF THE SAME CALL, AND IT WAS SILENT. Publishing also puts this device into the
    // group's delivery roster, and delivery can refuse that on its own - a revoked device, or one
    // holding no key package, is never routed to. Until 2026-09-14 the refusal was dropped on the
    // far side and this function returned `stored` alone, so a publisher that may be the ONLY
    // device able to serve the group's first Welcome could be left out of its roster with nothing
    // said anywhere a reader would look.
    it('carries a refused roster write back, without confusing it with the store', async () => {
      const { service, workspaceRepo, memberRepo } = makeService();
      workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE });
      memberRepo.findOne.mockResolvedValue({ workspaceId: WORKSPACE, userId: USER });
      global.fetch = answerWith({
        stored: true,
        publisherActive: false,
      }) as unknown as typeof fetch;

      // The two disagree on purpose: the GroupInfo IS stored, and only the roster half failed.
      expect(
        await service.publishDistributionGroupInfoForMember(WORKSPACE, USER, 'Z2k=', 2, 'web-1')
      ).toEqual({ stored: true, publisherActive: false });
    });

    // The one `stored: false` that names its cause must survive the proxy, typed, so the client can
    // tell a base ahead of the group from a base that was merely not newer.
    it("forwards delivery's refusal of a base ahead of the group, and no word it does not know", async () => {
      const { service, workspaceRepo, memberRepo } = makeService();
      workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE });
      memberRepo.findOne.mockResolvedValue({ workspaceId: WORKSPACE, userId: USER });
      global.fetch = answerWith({
        stored: false,
        refused: 'base_ahead_of_group',
        publisherActive: true,
      }) as unknown as typeof fetch;

      expect(
        await service.publishDistributionGroupInfoForMember(WORKSPACE, USER, 'Z2k=', 9, 'web-1')
      ).toEqual({ stored: false, refused: 'base_ahead_of_group', publisherActive: true });

      global.fetch = answerWith({
        stored: false,
        refused: 'something-else',
        publisherActive: true,
      }) as unknown as typeof fetch;
      expect(
        await service.publishDistributionGroupInfoForMember(WORKSPACE, USER, 'Z2k=', 9, 'web-1')
      ).toEqual({ stored: false, publisherActive: true });
    });
  });

  describe('a community taking its distribution group with it', () => {
    /** An admin of WORKSPACE, so `deleteWorkspace` gets past its permission check. */
    function asAdmin(repos: {
      workspaceRepo: { findOne: jest.Mock };
      roleRepo: { find: jest.Mock };
      memberRepo: { findOne: jest.Mock };
    }) {
      repos.workspaceRepo.findOne.mockResolvedValue({
        id: WORKSPACE,
        name: WORKSPACE_NAME,
        slug: 'test',
      });
      repos.memberRepo.findOne.mockResolvedValue({
        workspaceId: WORKSPACE,
        userId: USER,
        roleIds: ['r-1'],
      });
      repos.roleRepo.find.mockResolvedValue([
        { id: 'r-1', permissions: [CHANNEL_PERMISSIONS.MANAGE_WORKSPACE] },
      ]);
    }

    it('deletes the group before deleting anything', async () => {
      const repos = makeService();
      asAdmin(repos);
      const deleteFetch = answerWith({ deleted: true });
      global.fetch = deleteFetch as unknown as typeof fetch;

      await repos.service.deleteWorkspace(WORKSPACE, USER, WORKSPACE_NAME);

      expect(deleteFetch.mock.calls[0][1]).toMatchObject({ method: 'DELETE' });
      expect(repos.workspaceRepo.manager.transaction).toHaveBeenCalled();
    });

    it("deletes the departure records of the community's group and its salons' groups with it", async () => {
      const repos = makeService();
      asAdmin(repos);
      repos.workspaceRepo.findOne.mockResolvedValue({
        id: WORKSPACE,
        name: WORKSPACE_NAME,
        slug: 'test',
        distributionGroupId: 'g-1',
      });
      repos.channelRepo.find.mockResolvedValue([
        { id: 'c-1', isPrivate: true, distributionGroupId: 'g-chan' },
        { id: 'c-2', isPrivate: false, distributionGroupId: null },
      ]);
      const query = jest.fn().mockResolvedValue([]);
      repos.workspaceRepo.manager.transaction.mockImplementation(
        (cb: (m: Record<string, unknown>) => Promise<void>) =>
          cb({
            delete: jest.fn().mockResolvedValue({ affected: 1 }),
            query,
            getRepository: (entity: unknown) =>
              entity === ChannelRole ? repos.roleRepo : repos.memberRepo,
          })
      );
      global.fetch = answerWith({ deleted: true }) as unknown as typeof fetch;

      await repos.service.deleteWorkspace(WORKSPACE, USER, WORKSPACE_NAME);

      expect(query).toHaveBeenCalledWith(
        expect.stringContaining('DELETE FROM distribution_departures'),
        [['g-1', 'g-chan']]
      );
    });

    it("deletes the community's sealed state records with it (no foreign key cascades)", async () => {
      const repos = makeService();
      asAdmin(repos);
      const mgrDelete = jest.fn().mockResolvedValue({ affected: 1 });
      repos.workspaceRepo.manager.transaction.mockImplementation(
        (cb: (m: Record<string, unknown>) => Promise<void>) =>
          cb({
            delete: mgrDelete,
            query: jest.fn().mockResolvedValue([]),
            getRepository: (entity: unknown) =>
              entity === ChannelRole ? repos.roleRepo : repos.memberRepo,
          })
      );
      global.fetch = answerWith({ deleted: true }) as unknown as typeof fetch;

      await repos.service.deleteWorkspace(WORKSPACE, USER, WORKSPACE_NAME);

      // MUTATION: dropping the delete leaves every record of the community behind.
      expect(mgrDelete).toHaveBeenCalledWith(SealedStateRecord, { workspaceId: WORKSPACE });
    });

    it('leaves the community intact when the group cannot be deleted', async () => {
      const repos = makeService();
      asAdmin(repos);
      global.fetch = jest.fn(() => Promise.reject(new Error('down'))) as unknown as never;

      await expect(
        repos.service.deleteWorkspace(WORKSPACE, USER, WORKSPACE_NAME)
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      // A half-deletion is the state nothing can reconcile afterwards: the community would be gone
      // while its group lived on, named by nobody. Retryable beats orphaned.
      expect(repos.workspaceRepo.manager.transaction).not.toHaveBeenCalled();
      expect(repos.workspaceRepo.save).not.toHaveBeenCalled();
    });

    /**
     * The deletion is irreversible now, so the typed name is a gate and not a formality. It is
     * checked on the server because the fleet still holds clients built when this call archived:
     * they send no name at all, and must be refused rather than obeyed.
     */
    it('refuses a name that does not match, and touches nothing', async () => {
      const repos = makeService();
      asAdmin(repos);
      const deleteFetch = answerWith({ deleted: true });
      global.fetch = deleteFetch as unknown as typeof fetch;

      for (const wrong of ['', 'les canaris', 'Les Canari', 'Les  Canaris']) {
        await expect(repos.service.deleteWorkspace(WORKSPACE, USER, wrong)).rejects.toMatchObject({
          response: { code: 'WORKSPACE_CONFIRMATION_MISMATCH' },
        });
      }

      // Refused BEFORE the distribution group call: that one is not undoable either.
      expect(deleteFetch).not.toHaveBeenCalled();
      expect(repos.workspaceRepo.manager.transaction).not.toHaveBeenCalled();
    });

    it('accepts the name with surrounding whitespace, which a copy carries', async () => {
      const repos = makeService();
      asAdmin(repos);
      global.fetch = answerWith({ deleted: true }) as unknown as typeof fetch;

      await repos.service.deleteWorkspace(WORKSPACE, USER, `  ${WORKSPACE_NAME}\n`);

      expect(repos.workspaceRepo.manager.transaction).toHaveBeenCalled();
    });
  });

  describe('a departure cuts the leaver off the key distribution', () => {
    /** chat-delivery's answer to a first eviction: the departure it began, by name. */
    const begun = (departure: number) => ({
      evicted: true,
      memberships: 1,
      queued: 0,
      routes: 1,
      groupId: 'g-1',
      departure,
    });

    /** A workspace with `member` in it and one other member, so no last-member rule fires. */
    function communityWith(
      memberRepo: { findOne: jest.Mock; find: jest.Mock },
      workspaceRepo: { findOne: jest.Mock }
    ) {
      workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE, name: WORKSPACE_NAME });
      memberRepo.findOne.mockResolvedValue({ workspaceId: WORKSPACE, userId: USER, roleIds: [] });
      memberRepo.find.mockResolvedValue([
        { workspaceId: WORKSPACE, userId: USER, roleIds: [] },
        { workspaceId: WORKSPACE, userId: 'u2', roleIds: [] },
      ]);
    }

    it('evicts the leaver from the distribution group BEFORE dropping their membership row', async () => {
      const { service, memberRepo, workspaceRepo } = makeService();
      communityWith(memberRepo, workspaceRepo);
      global.fetch = answerWith({ evicted: true, memberships: 2, queued: 5, routes: 2 }) as never;

      await expect(service.leaveWorkspace(WORKSPACE, USER)).resolves.toEqual({ success: true });

      const [url, init] = (global.fetch as unknown as jest.Mock).mock.calls[0];
      expect(String(url)).toContain(
        `internal/mls/distribution-groups/workspace/${WORKSPACE}/members/${USER}`
      );
      expect(init.method).toBe('DELETE');
      expect(memberRepo.delete).toHaveBeenCalledWith({ workspaceId: WORKSPACE, userId: USER });
    });

    it('names each of the three stores it cut, rather than one of them twice', async () => {
      // The line used to print `routes=` and pass `memberships`. On a one-device leaver the two
      // agree, so it read as correct for as long as it could not be wrong - which is why the
      // counts here are deliberately all different. Three stores are cut and none stands in for
      // the others.
      const { service, memberRepo, workspaceRepo } = makeService();
      communityWith(memberRepo, workspaceRepo);
      global.fetch = answerWith({ evicted: true, memberships: 3, queued: 5, routes: 2 }) as never;

      await service.leaveWorkspace(WORKSPACE, USER);

      const line = (service['logger'].log as jest.Mock).mock.calls
        .map((c) => String(c[0]))
        .find((l) => l.includes('key distribution cut'));
      expect(line).toContain('memberships=3');
      expect(line).toContain('routes=2');
      expect(line).toContain('queued=5');
    });

    it('says a community has no distribution group instead of reporting three zeros', async () => {
      // `evicted: false` is the only thing separating "there was nothing to cut off" from "it was
      // cut off clean", and both answer with zeros. The flag is known on the delivery side and the
      // decision is made here, so it travels rather than being inferred.
      const { service, memberRepo, workspaceRepo } = makeService();
      communityWith(memberRepo, workspaceRepo);
      global.fetch = answerWith({ evicted: false, memberships: 0, queued: 0, routes: 0 }) as never;

      await expect(service.leaveWorkspace(WORKSPACE, USER)).resolves.toEqual({ success: true });

      expect(
        (service['logger'].warn as jest.Mock).mock.calls.map((c) => String(c[0]))
      ).toContainEqual(expect.stringContaining('no distribution group to cut'));
      expect(
        (service['logger'].log as jest.Mock).mock.calls
          .map((c) => String(c[0]))
          .filter((l) => l.includes('key distribution cut'))
      ).toEqual([]);
    });

    it('does not remove the member when the eviction could not be completed', async () => {
      // The two halves of a departure are not symmetric: the MLS commit lands whenever a remaining
      // member next loads the community, but nothing ever comes back for a routing row left behind.
      // Failing here leaves them a member and the whole departure retryable.
      const { service, memberRepo, workspaceRepo, redis } = makeService();
      communityWith(memberRepo, workspaceRepo);
      global.fetch = jest.fn(() => Promise.reject(new Error('ECONNREFUSED'))) as unknown as never;

      await expect(service.leaveWorkspace(WORKSPACE, USER)).rejects.toBeInstanceOf(
        ServiceUnavailableException
      );

      expect(memberRepo.delete).not.toHaveBeenCalled();
      expect(redis.publishChannelEvent).not.toHaveBeenCalled();
    });

    it('cuts a kicked member off through the very same seam', async () => {
      const { service, memberRepo, workspaceRepo, roleRepo } = makeService();
      workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE, name: WORKSPACE_NAME });
      const rows = [
        { workspaceId: WORKSPACE, userId: USER, roleIds: ['r-admin'] },
        { workspaceId: WORKSPACE, userId: 'u2', roleIds: [] },
      ];
      // By user id: the removal bound reads the actor and the target twice, early and under the lock.
      memberRepo.findOne.mockImplementation(({ where }: { where: { userId: string } }) =>
        Promise.resolve(rows.find((r) => r.userId === where.userId) ?? null)
      );
      memberRepo.find.mockResolvedValue(rows);
      roleRepo.find.mockResolvedValue([
        { id: 'r-admin', permissions: [CHANNEL_PERMISSIONS.MANAGE_WORKSPACE], priority: 10 },
      ]);
      global.fetch = answerWith({ evicted: true, memberships: 1, queued: 0, routes: 1 }) as never;

      await expect(service.kickFromWorkspace(WORKSPACE, 'u2', USER)).resolves.toEqual({
        success: true,
      });

      const [url] = (global.fetch as unknown as jest.Mock).mock.calls[0];
      expect(String(url)).toContain(
        `internal/mls/distribution-groups/workspace/${WORKSPACE}/members/u2`
      );
      expect(memberRepo.delete).toHaveBeenCalledWith({ workspaceId: WORKSPACE, userId: 'u2' });
    });

    /**
     * AND EVICTS AGAIN ONCE THE ROSTER ROW IS GONE. Between the first eviction and the roster write
     * the leaver is still entitled, so an external commit read in that gap is activated; the second
     * eviction is the one chat-delivery orders that activation against (its seat lock).
     */
    it.each([
      ['leaving', 'left', (s: ChannelService) => s.leaveWorkspace(WORKSPACE, USER), USER],
      [
        'being kicked',
        'kicked',
        (s: ChannelService) => s.kickFromWorkspace(WORKSPACE, 'u2', USER),
        'u2',
      ],
    ])(
      'evicts a second time AFTER the roster row is gone, on %s',
      async (_n, _reason, depart, leaver) => {
        const { service, memberRepo, workspaceRepo, roleRepo } = makeService();
        workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE, name: WORKSPACE_NAME });
        memberRepo.findOne.mockImplementation(async ({ where }: { where: { userId: string } }) => ({
          workspaceId: WORKSPACE,
          userId: where.userId,
          roleIds: where.userId === USER ? ['r-admin'] : [],
        }));
        memberRepo.find.mockResolvedValue([
          { workspaceId: WORKSPACE, userId: USER, roleIds: ['r-admin'] },
          { workspaceId: WORKSPACE, userId: 'u2', roleIds: [] },
          { workspaceId: WORKSPACE, userId: 'u3', roleIds: ['r-admin'] },
        ]);
        roleRepo.find.mockResolvedValue([
          { id: 'r-admin', permissions: [CHANNEL_PERMISSIONS.MANAGE_WORKSPACE], priority: 10 },
        ]);
        const order: string[] = [];
        global.fetch = jest.fn(async (url: unknown, init?: { method?: string }) => {
          if (init?.method === 'DELETE' && String(url).includes('/members/')) order.push('evict');
          return new Response(JSON.stringify(begun(7)), { status: 200 });
        }) as never;
        memberRepo.delete.mockImplementation(async () => {
          order.push('roster');
          return { affected: 1 };
        });

        await expect(depart(service)).resolves.toEqual({ success: true });

        expect(order).toEqual(['evict', 'roster', 'evict']);
        const evictions = (global.fetch as unknown as jest.Mock).mock.calls.filter(
          ([, init]) => String(init?.method) === 'DELETE'
        );
        for (const [url] of evictions) {
          expect(String(url)).toContain(
            `internal/mls/distribution-groups/workspace/${WORKSPACE}/members/${leaver}`
          );
        }
        // The first begins the departure on chat-delivery and answers its name; the second, after
        // the roster write, settles THAT departure - told apart by their phase, not their order.
        expect(String(evictions[0][0])).not.toContain('phase=');
        expect(String(evictions[1][0])).toContain('?phase=after_roster_write&departure=7');
      }
    );

    it('records the departure by its name in the roster write, and an erasure leaves the same way', async () => {
      const { service, memberRepo, workspaceRepo, roleRepo, departures } = makeService();
      workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE, name: WORKSPACE_NAME });
      memberRepo.find.mockImplementation(async ({ where }: { where: { userId?: string } }) =>
        where.userId
          ? [{ workspaceId: WORKSPACE, userId: USER }]
          : [
              { workspaceId: WORKSPACE, userId: USER, roleIds: [] },
              { workspaceId: WORKSPACE, userId: 'u2', roleIds: ['r-admin'] },
            ]
      );
      roleRepo.find.mockResolvedValue([
        { id: 'r-admin', permissions: [CHANNEL_PERMISSIONS.MANAGE_WORKSPACE], priority: 10 },
      ]);
      global.fetch = jest.fn(
        async () => new Response(JSON.stringify(begun(4)), { status: 200 })
      ) as never;

      await expect(service.removeAccountFromWorkspaces(USER)).resolves.toBe(1);

      // The community's own key group is cut, like any other departure.
      const evictions = (global.fetch as unknown as jest.Mock).mock.calls.map(([url]) =>
        String(url)
      );
      expect(evictions[0]).toContain(`distribution-groups/workspace/${WORKSPACE}/members/${USER}`);
      expect(evictions[1]).toContain('?phase=after_roster_write&departure=4');
      expect(memberRepo.delete).toHaveBeenCalledWith({ workspaceId: WORKSPACE, userId: USER });
      expect(departures.decided.get(`g-1:${USER}:4`)).toBe('departed');
    });

    /**
     * AN ABANDONED DEPARTURE IS SETTLED AT ONCE. The race against the drain itself (first writer
     * wins on `distribution_departures`) is proven on PostgreSQL in
     * `distribution-departure.integration.spec.ts`; these pin the error path's own steps.
     */
    describe('abandoned before its roster write committed', () => {
      /** Every call chat-delivery received, as `METHOD path`. */
      const calls = () =>
        (global.fetch as unknown as jest.Mock).mock.calls.map(
          ([url, init]) =>
            `${String(init?.method)} ${new URL(String(url)).pathname}${new URL(String(url)).search}`
        );

      it('a roster write that fails cancels the departure it began and tells chat-delivery', async () => {
        const { service, memberRepo, workspaceRepo, departures } = makeService();
        communityWith(memberRepo, workspaceRepo);
        global.fetch = jest.fn(async (url: unknown) =>
          String(url).endsWith('/cancel')
            ? new Response(JSON.stringify({ settled: true }), { status: 200 })
            : new Response(JSON.stringify(begun(7)), { status: 200 })
        ) as never;
        memberRepo.delete.mockRejectedValue(new Error('roster write failed'));

        await expect(service.leaveWorkspace(WORKSPACE, USER)).rejects.toThrow(
          'roster write failed'
        );

        expect(departures.decided.get(`g-1:${USER}:7`)).toBe('cancelled');
        // The roster write ran, and failed, under the community's removal lock.
        expect(departures.locks).toEqual([`community_removal:${WORKSPACE}`]);
        expect(calls()[1]).toBe(
          `POST /api/internal/mls/distribution-groups/workspace/${WORKSPACE}/members/${USER}/departures/7/cancel`
        );
        expect(calls()).toHaveLength(2);
      });

      it('a later first eviction that fails settles the one already begun', async () => {
        const { service, memberRepo, workspaceRepo, channelRepo, roleRepo, departures } =
          makeService();
        channelRepo.find.mockResolvedValue([
          {
            id: 'c-secret',
            workspaceId: WORKSPACE,
            isPrivate: true,
            allowedUsers: [USER],
            distributionGroupId: 'g-chan',
          },
        ]);
        workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE });
        memberRepo.findOne.mockResolvedValue({ workspaceId: WORKSPACE, userId: USER });
        memberRepo.find.mockResolvedValue([
          { workspaceId: WORKSPACE, userId: USER, roleIds: ['r-admin'] },
          { workspaceId: WORKSPACE, userId: 'u2', roleIds: ['r-admin'] },
        ]);
        roleRepo.find.mockResolvedValue([
          { id: 'r-admin', permissions: [CHANNEL_PERMISSIONS.MANAGE_WORKSPACE], priority: 10 },
        ]);
        global.fetch = jest.fn(async (url: unknown) => {
          if (String(url).includes('/channel/')) throw new Error('ECONNREFUSED');
          if (String(url).endsWith('/cancel'))
            return new Response(JSON.stringify({ settled: true }), { status: 200 });
          return new Response(JSON.stringify(begun(3)), { status: 200 });
        }) as never;

        await expect(service.leaveWorkspace(WORKSPACE, USER)).rejects.toBeInstanceOf(
          ServiceUnavailableException
        );

        expect(memberRepo.delete).not.toHaveBeenCalled();
        expect(departures.decided.get(`g-1:${USER}:3`)).toBe('cancelled');
        expect(calls().slice(-1)[0]).toBe(
          `POST /api/internal/mls/distribution-groups/workspace/${WORKSPACE}/members/${USER}/departures/3/cancel`
        );
      });

      it('a departure the drain already cancelled is refused, settled, and the person stays', async () => {
        const { service, memberRepo, workspaceRepo, departures } = makeService();
        communityWith(memberRepo, workspaceRepo);
        departures.decided.set(`g-1:${USER}:7`, 'cancelled');
        global.fetch = jest.fn(async (url: unknown) =>
          String(url).endsWith('/cancel')
            ? new Response(JSON.stringify({ settled: false }), { status: 200 })
            : new Response(JSON.stringify(begun(7)), { status: 200 })
        ) as never;

        await expect(service.leaveWorkspace(WORKSPACE, USER)).rejects.toMatchObject({
          response: { code: 'DEPARTURE_SUPERSEDED' },
        });
        expect(memberRepo.delete).not.toHaveBeenCalled();
        expect(calls().slice(-1)[0]).toContain('/departures/7/cancel');
      });

      it('a settlement that cannot reach chat-delivery is logged and the first error still surfaces', async () => {
        const { service, memberRepo, workspaceRepo } = makeService();
        communityWith(memberRepo, workspaceRepo);
        global.fetch = jest.fn(async (url: unknown) => {
          if (String(url).endsWith('/cancel')) throw new Error('ECONNREFUSED');
          return new Response(JSON.stringify(begun(7)), { status: 200 });
        }) as never;
        memberRepo.delete.mockRejectedValue(new Error('roster write failed'));

        await expect(service.leaveWorkspace(WORKSPACE, USER)).rejects.toThrow(
          'roster write failed'
        );
        expect(
          (service['logger'].error as jest.Mock).mock.calls.map((c) => String(c[0]))
        ).toContainEqual(expect.stringContaining('abandoned departure NOT settled'));
      });
    });

    describe('how a departure ended, asked by name', () => {
      it('records cancelled for a member whose departure never reached its roster write, for good', async () => {
        const { service, memberRepo, workspaceRepo, departures } = makeService();
        communityWith(memberRepo, workspaceRepo);

        await expect(service.decideDistributionDeparture('g-1', USER, 9)).resolves.toBe(
          'cancelled'
        );
        await expect(service.decideDistributionDeparture('g-1', USER, 9)).resolves.toBe(
          'cancelled'
        );
        expect(departures.decided.get(`g-1:${USER}:9`)).toBe('cancelled');
      });

      it('answers departed and records nothing for a person no longer entitled', async () => {
        // Off the roster by another departure, the scope's end or an account erasure: nothing can
        // restore them under this name, and no row naming them is written after their erasure.
        const { service, workspaceRepo, departures } = makeService();
        workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE });

        await expect(service.decideDistributionDeparture('g-1', USER, 9)).resolves.toBe('departed');
        expect(departures.decided.size).toBe(0);
        expect(departures.query).not.toHaveBeenCalledWith(
          expect.stringContaining('INSERT'),
          expect.anything()
        );
      });

      it('answers what was recorded, even once the person is off the roster', async () => {
        const { service, workspaceRepo, departures } = makeService();
        workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE });
        departures.decided.set(`g-1:${USER}:9`, 'cancelled');

        await expect(service.decideDistributionDeparture('g-1', USER, 9)).resolves.toBe(
          'cancelled'
        );
      });
    });

    it('follows an unnamed first eviction with a plain one after the roster write', async () => {
      // An older chat-delivery during a rolling deploy answers no departure name.
      const { service, memberRepo, workspaceRepo } = makeService();
      communityWith(memberRepo, workspaceRepo);
      const order: string[] = [];
      global.fetch = jest.fn(async (url: unknown) => {
        order.push(String(url).includes('phase=') ? 'named' : 'evict');
        return new Response(
          JSON.stringify({ evicted: true, memberships: 1, queued: 0, routes: 1 }),
          { status: 200 }
        );
      }) as never;
      memberRepo.delete.mockImplementation(async () => {
        order.push('roster');
        return { affected: 1 };
      });

      await expect(service.leaveWorkspace(WORKSPACE, USER)).resolves.toEqual({ success: true });
      expect(order).toEqual(['evict', 'roster', 'evict']);
      expect(
        (service['logger'].warn as jest.Mock).mock.calls.map((c) => String(c[0]))
      ).toContainEqual(expect.stringContaining('first eviction named NO departure'));
    });

    it('logs a failed second eviction at error and completes the departure it cannot undo', async () => {
      const { service, memberRepo, workspaceRepo } = makeService();
      communityWith(memberRepo, workspaceRepo);
      let calls = 0;
      global.fetch = jest.fn(async () => {
        calls++;
        if (calls === 1) return new Response(JSON.stringify(begun(7)), { status: 200 });
        throw new Error('ECONNREFUSED');
      }) as never;

      await expect(service.leaveWorkspace(WORKSPACE, USER)).resolves.toEqual({ success: true });

      expect(memberRepo.delete).toHaveBeenCalledWith({ workspaceId: WORKSPACE, userId: USER });
      expect(
        (service['logger'].error as jest.Mock).mock.calls.map((c) => String(c[0]))
      ).toContainEqual(expect.stringContaining('second eviction FAILED'));
    });

    it('refuses the last admin before it cuts anything off', async () => {
      // Order matters: a removal that is going to be refused must not have already revoked the
      // key distribution of somebody who stays.
      const { service, memberRepo, workspaceRepo, roleRepo } = makeService();
      workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE, name: WORKSPACE_NAME });
      memberRepo.findOne.mockResolvedValue({
        workspaceId: WORKSPACE,
        userId: USER,
        roleIds: ['r-admin'],
      });
      memberRepo.find.mockResolvedValue([
        { workspaceId: WORKSPACE, userId: USER, roleIds: ['r-admin'] },
        { workspaceId: WORKSPACE, userId: 'u2', roleIds: [] },
      ]);
      roleRepo.find.mockResolvedValue([
        { id: 'r-admin', permissions: [CHANNEL_PERMISSIONS.MANAGE_WORKSPACE], priority: 10 },
      ]);

      await expect(service.leaveWorkspace(WORKSPACE, USER)).rejects.toBeDefined();
      expect(global.fetch).not.toHaveBeenCalled();
      expect(memberRepo.delete).not.toHaveBeenCalled();
    });
  });
  /**
   * A PRIVATE SALON HAS ITS OWN GROUP, and that is the whole point of the scope.
   *
   * Before this, section 4.3 gave a community exactly one distribution group, so every member held
   * every private salon's seeds and the only thing keeping them out was the server refusing to
   * serve the ciphertext. These tests pin the two halves that make the guarantee cryptographic
   * instead: the seeds go to a group whose roster is the salon's, and no path reaches that group's
   * GroupInfo without `canAccessChannel` having said yes first.
   */
  describe('a private salon and its own distribution group', () => {
    const CHANNEL = 'c-secret';

    /** A private salon `allowedUsers` names, in a community `USER` belongs to. */
    function arrangePrivateSalon(
      repos: ReturnType<typeof makeService>,
      overrides: Record<string, unknown> = {}
    ) {
      const channel = {
        id: CHANNEL,
        workspaceId: WORKSPACE,
        name: 'direction',
        isPrivate: true,
        allowedUsers: [USER],
        distributionGroupId: 'g-chan',
        writePolicy: 'everyone',
        ...overrides,
      };
      repos.channelRepo.findOne.mockResolvedValue(channel);
      repos.memberRepo.findOne.mockResolvedValue({
        workspaceId: WORKSPACE,
        userId: USER,
        roleIds: [],
      });
      return channel;
    }

    /** An actor holding exactly `permissions` in the community. */
    function arrangeActorRole(repos: ReturnType<typeof makeService>, permissions: string[]) {
      const actor = { id: 'm-actor', workspaceId: WORKSPACE, userId: USER, roleIds: ['r-admin'] };
      repos.memberRepo.findOne.mockResolvedValue(actor);
      // The community as a locked read sees it: the actor is a member, so a flip that grants them
      // passes the grantee check (`assertGranteesAreMembers`).
      repos.memberRepo.find.mockResolvedValue([actor]);
      repos.roleRepo.find.mockResolvedValue([{ id: 'r-admin', permissions, priority: 10 }]);
    }

    it('mints the salon its own group, under the CHANNEL scope', async () => {
      const repos = makeService();
      repos.workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE, name: WORKSPACE_NAME });
      arrangeActorRole(repos, [CHANNEL_PERMISSIONS.MANAGE_CHANNEL]);

      await repos.service.createChannel({
        workspaceId: WORKSPACE,
        name: 'direction',
        actorUserId: USER,
        visibility: 'private',
      });

      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url)).toContain('internal/mls/distribution-groups');
      // The scope IS the roster. Creating it under the community's scope would be the same group
      // under another name - the exact sharing this column exists to end.
      expect(JSON.parse(String((init as RequestInit).body))).toEqual({
        scope: 'channel',
        scopeId: 'c-1',
      });
    });

    it('unwinds the salon when its group cannot be minted', async () => {
      const repos = makeService();
      repos.workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE, name: WORKSPACE_NAME });
      arrangeActorRole(repos, [CHANNEL_PERMISSIONS.MANAGE_CHANNEL]);
      global.fetch = jest.fn(() => Promise.reject(new Error('ECONNREFUSED'))) as unknown as never;

      await expect(
        repos.service.createChannel({
          workspaceId: WORKSPACE,
          name: 'direction',
          actorUserId: USER,
          visibility: 'private',
        })
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      // A salon marked private with no group of its own is a salon whose seeds have nowhere to go,
      // and the row would sit there looking usable.
      expect(repos.channelRepo.delete).toHaveBeenCalledWith({ id: 'c-1' });
    });

    it('serves the GroupInfo to someone the roster names', async () => {
      const repos = makeService();
      arrangePrivateSalon(repos);
      global.fetch = answerWith({
        groupId: 'g-chan',
        groupInfo: 'Z2k=',
        baseEpoch: 3,
      }) as unknown as typeof fetch;

      await expect(
        repos.service.getChannelDistributionGroupForMember(CHANNEL, USER)
      ).resolves.toEqual({ groupId: 'g-chan', groupInfo: 'Z2k=', baseEpoch: 3, activeEpoch: 3 });
      expect(String((global.fetch as jest.Mock).mock.calls[0][0])).toContain(
        'distribution-groups/channel/' + CHANNEL
      );
    });

    it('refuses an ADMIN who has not joined - which is what makes the roster finite', async () => {
      const repos = makeService();
      arrangePrivateSalon(repos, { allowedUsers: ['someone-else'] });
      arrangeActorRole(repos, [CHANNEL_PERMISSIONS.MANAGE_WORKSPACE]);

      // MANAGE_WORKSPACE used to be a silent bypass, which made the roster "allowedUsers plus
      // whoever holds an admin role right now" - a set that changes without anyone touching the
      // salon, and therefore a set no MLS group can be sealed to.
      await expect(
        repos.service.getChannelDistributionGroupForMember(CHANNEL, USER)
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('serves that same admin once they have joined explicitly', async () => {
      const repos = makeService();
      const channel = arrangePrivateSalon(repos, { allowedUsers: [] });
      arrangeActorRole(repos, [CHANNEL_PERMISSIONS.MANAGE_WORKSPACE]);

      await expect(repos.service.joinPrivateChannelAsAdmin(CHANNEL, USER)).resolves.toEqual({
        success: true,
        alreadyMember: false,
      });

      // In the member list, and nowhere else: no system message is written, on the user's decision
      // of 2026-08-19.
      expect(channel.allowedUsers).toEqual([USER]);
      expect(repos.redis.publishChannelEvent).toHaveBeenCalledWith(
        'channel.member.joined',
        expect.objectContaining({ channelId: CHANNEL, joinedBy: USER }),
        expect.any(Array)
      );
      // The salon's past is history to them, not a badge (owner, 2026-11-16): the grant raises
      // their private unread floor in its own transaction, on a row it locked `FOR UPDATE`.
      expect(repos.departures.floors).toEqual([{ channelId: CHANNEL, memberIds: ['m-actor'] }]);
      expect(repos.memberRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ lock: { mode: 'pessimistic_write' } })
      );
    });

    it('refuses to join a public salon as an admin, rather than granting nothing', async () => {
      const repos = makeService();
      arrangePrivateSalon(repos, { isPrivate: false, distributionGroupId: null });
      arrangeActorRole(repos, [CHANNEL_PERMISSIONS.MANAGE_WORKSPACE]);

      await expect(repos.service.joinPrivateChannelAsAdmin(CHANNEL, USER)).rejects.toMatchObject({
        response: { code: 'CHANNEL_IS_PUBLIC' },
      });
    });

    it('refuses a PUBLIC salon its own group instead of answering with the community one', async () => {
      const repos = makeService();
      arrangePrivateSalon(repos, { isPrivate: false, distributionGroupId: null });

      // Answering with the community's group would let a client believe a per-salon roster exists
      // where none does - the confusion this scope was added to end.
      await expect(
        repos.service.getChannelDistributionGroupForMember(CHANNEL, USER)
      ).rejects.toMatchObject({ response: { code: 'CHANNEL_HAS_NO_DISTRIBUTION_GROUP' } });
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('cuts a community leaver off EVERY private salon, roster included', async () => {
      const repos = makeService();
      const salon = {
        id: CHANNEL,
        workspaceId: WORKSPACE,
        isPrivate: true,
        allowedUsers: [USER, 'u2'],
        distributionGroupId: 'g-chan',
      };
      repos.channelRepo.find.mockResolvedValue([salon]);
      // The roster write re-reads the salon under its row lock.
      repos.channelRepo.findOne.mockResolvedValue(salon);
      repos.workspaceRepo.findOne.mockResolvedValue({ id: WORKSPACE });
      repos.memberRepo.findOne.mockResolvedValue({ workspaceId: WORKSPACE, userId: USER });
      repos.memberRepo.find.mockResolvedValue([
        { workspaceId: WORKSPACE, userId: USER, roleIds: ['r-admin'] },
        { workspaceId: WORKSPACE, userId: 'u2', roleIds: ['r-admin'] },
      ]);
      repos.roleRepo.find.mockResolvedValue([
        { id: 'r-admin', permissions: [CHANNEL_PERMISSIONS.MANAGE_WORKSPACE], priority: 10 },
      ]);

      await repos.service.leaveWorkspace(WORKSPACE, USER);

      const evictions = (global.fetch as jest.Mock).mock.calls
        .map(([url]: [unknown]) => String(url))
        .filter((u: string) => u.includes('/members/'));
      expect(evictions.some((u: string) => u.includes('channel/' + CHANNEL + '/members/'))).toBe(
        true
      );
      // The roster goes too: `reconcileDistributionGroupRoster` diffs the MLS tree against exactly
      // this list, so a leaver still named here keeps a leaf authorised at every reconciliation.
      expect(salon.allowedUsers).toEqual(['u2']);
    });

    it('retires the salon group when the salon becomes public', async () => {
      const repos = makeService();
      const channel = arrangePrivateSalon(repos);
      arrangeActorRole(repos, [CHANNEL_PERMISSIONS.MANAGE_CHANNEL]);
      global.fetch = answerWith({ deleted: true }) as unknown as typeof fetch;

      await repos.service.updateChannelAccess(CHANNEL, USER, false, []);

      const deletes = (global.fetch as jest.Mock).mock.calls.filter(
        ([, init]: [unknown, RequestInit]) => init?.method === 'DELETE'
      );
      expect(deletes.length).toBe(1);
      expect(String(deletes[0][0])).toContain('distribution-groups/channel/' + CHANNEL);
      expect(channel.distributionGroupId).toBeNull();
      // Its departure records go with it.
      expect(repos.departures.query).toHaveBeenCalledWith(
        expect.stringContaining('DELETE FROM distribution_departures'),
        [['g-chan']]
      );
    });

    it('keeps the group when the salon went private again before the retirement ran', async () => {
      // THE RETIREMENT RUNS AFTER THE COMMIT: another admin may have made the salon private again.
      // It locks the row, reads it private, and sends no delete: the private salon keeps its group.
      const repos = makeService();
      const channel = arrangePrivateSalon(repos);
      arrangeActorRole(repos, [CHANNEL_PERMISSIONS.MANAGE_CHANNEL]);
      repos.departures.retirement.row.isPrivate = true;
      global.fetch = answerWith({ deleted: true }) as unknown as typeof fetch;

      await repos.service.updateChannelAccess(CHANNEL, USER, false, []);

      const deletes = (global.fetch as jest.Mock).mock.calls.filter(
        ([, init]: [unknown, RequestInit]) => init?.method === 'DELETE'
      );
      expect(deletes).toHaveLength(0);
      expect(repos.departures.retirement.row.distributionGroupId).toBe('g-chan');
      expect(channel.distributionGroupId).toBe('g-chan');
      expect(repos.departures.query).not.toHaveBeenCalledWith(
        expect.stringContaining('DELETE FROM distribution_departures'),
        expect.anything()
      );
    });

    it('says no group was minted when the flip is refused before the mint (stale revision)', async () => {
      const repos = makeService();
      const channel = arrangePrivateSalon(repos, {
        isPrivate: false,
        allowedUsers: [],
        distributionGroupId: null,
        accessRevision: 0,
      });
      arrangeActorRole(repos, [CHANNEL_PERMISSIONS.MANAGE_CHANNEL]);
      // The caller read revision 0; another write moved the locked row to 5 before this one locked.
      repos.channelRepo.findOne
        .mockResolvedValueOnce({ ...channel })
        .mockResolvedValue({ ...channel, accessRevision: 5 });
      global.fetch = answerWith({ groupId: 'g-new', created: true }) as unknown as typeof fetch;
      const warn = jest.spyOn(repos.service['logger'], 'warn');

      await expect(
        repos.service.updateChannelAccess(CHANNEL, USER, true, [])
      ).rejects.toBeDefined();

      const posts = (global.fetch as jest.Mock).mock.calls.filter(
        ([, init]: [unknown, RequestInit]) => init?.method === 'POST'
      );
      expect(posts).toHaveLength(0);
      const lines = warn.mock.calls.map(([line]) => String(line));
      expect(lines.some((l) => l.includes('refused before any group was minted'))).toBe(true);
      expect(lines.some((l) => l.includes('minted group kept'))).toBe(false);
    });

    /**
     * THE RETIREMENT AND THE FLIP TO PRIVATE SERIALISE ON THE SALON ROW, whichever comes first. The
     * fake runs every transaction one at a time (`exclusive`), as the one row lock does, and the
     * group service's answers are gated so each side is held mid-flight while the other is started.
     *
     * WHAT THE FAKE DOES NOT PROVE: that `FOR UPDATE` on the salon row gives that exclusion, and that
     * the retirement reads what the flip committed (the second test sets `retirement.row` by hand).
     * Both are proved on PostgreSQL in `salon-group-flip-retire.integration.spec.ts`.
     */
    describe('a retirement and a flip to private never interleave', () => {
      const deferred = () => {
        let release!: () => void;
        const promise = new Promise<void>((resolve) => (release = resolve));
        return { promise, release };
      };
      const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

      function arrange(gate: 'DELETE' | 'POST') {
        const repos = makeService();
        const channel = arrangePrivateSalon(repos, {
          isPrivate: false,
          allowedUsers: [],
          distributionGroupId: null,
        });
        arrangeActorRole(repos, [CHANNEL_PERMISSIONS.MANAGE_CHANNEL]);
        repos.departures.retirement.exclusive = true;
        const held = deferred();
        const calls: string[] = [];
        global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
          const method = init?.method ?? 'GET';
          calls.push(method);
          if (method === gate) await held.promise;
          return {
            ok: true,
            status: 200,
            text: () => Promise.resolve(JSON.stringify({ groupId: 'g-new', created: true })),
          } as unknown as Response;
        }) as unknown as typeof fetch;
        const retire = () =>
          (
            repos.service as unknown as {
              retireChannelDistributionGroup: (c: unknown, reason: string) => Promise<void>;
            }
          ).retireChannelDistributionGroup(
            { id: CHANNEL, distributionGroupId: 'g-chan' },
            'made_public'
          );
        return { repos, channel, held, calls, retire };
      }

      it('a retirement that locks first deletes the group BEFORE the flip mints its own', async () => {
        const { repos, channel, held, calls, retire } = arrange('DELETE');
        const retiring = retire();
        await tick();
        const flipping = repos.service.updateChannelAccess(CHANNEL, USER, true, []);
        await tick();
        // The flip waits for the row: it has minted nothing while the delete is in flight. Minted
        // before the lock, its group could be the one this delete removes.
        expect(calls).toEqual(['DELETE']);
        held.release();
        await Promise.all([retiring, flipping]);
        expect(calls).toEqual(['DELETE', 'POST']);
        expect(channel.isPrivate).toBe(true);
        expect(channel.distributionGroupId).toBe('g-new');
      });

      it('a flip that locks first commits private, and the retirement then keeps the group', async () => {
        const { repos, channel, held, calls, retire } = arrange('POST');
        const flipping = repos.service.updateChannelAccess(CHANNEL, USER, true, []);
        await tick();
        const retiring = retire();
        await tick();
        // The retirement waits for the row: nothing is deleted while the flip is mid-mint.
        expect(calls).toEqual(['POST']);
        // The flip's commit: what the retirement reads once the row is free.
        repos.departures.retirement.row = { isPrivate: true, distributionGroupId: 'g-chan' };
        held.release();
        await Promise.all([flipping, retiring]);
        expect(calls).toEqual(['POST']);
        expect(channel.distributionGroupId).toBe('g-new');
      });
    });

    it('mints a group when a PUBLIC salon becomes private, which the row cannot yet say', async () => {
      // THE GUARD USED TO READ THE ROW AND REFUSED EVERY SALON ON THIS PATH. The mint has to happen
      // BEFORE the save - that is what lets a salon whose group cannot be created stay public
      // rather than become a private salon with nowhere to put its seeds - so `channel.isPrivate`
      // is still false when it runs, and a guard consulting it threw
      // "called for public channel" for the only two callers there are. Found on production
      // 2026-08-20 by flipping a real salon; every unit test passed throughout.
      const repos = makeService();
      const channel = arrangePrivateSalon(repos, {
        isPrivate: false,
        allowedUsers: [],
        distributionGroupId: null,
      });
      arrangeActorRole(repos, [CHANNEL_PERMISSIONS.MANAGE_CHANNEL]);
      global.fetch = answerWith({ groupId: 'g-new', created: true }) as unknown as typeof fetch;

      // The toggle's request: a public salon's panel holds no list; the flipper is granted.
      await repos.service.updateChannelAccess(CHANNEL, USER, true, []);

      const posts = (global.fetch as jest.Mock).mock.calls.filter(
        ([url, init]: [unknown, RequestInit]) =>
          init?.method === 'POST' && String(url).includes('distribution-groups')
      );
      expect(posts.length).toBe(1);
      expect(JSON.parse(String(posts[0][1].body))).toEqual({ scope: 'channel', scopeId: CHANNEL });
      expect(channel.distributionGroupId).toBe('g-new');
      expect(channel.isPrivate).toBe(true);
    });
  });
  /**
   * THE QUESTION CHAT-DELIVERY'S JOIN GATE ASKS (WP-KEYGROUP-JOIN-GATE), answered by the same
   * predicates as the routes that serve the group's GroupInfo - so a commit is accepted exactly when
   * its base could have been served to its author. The repositories answer by `where`.
   */
  describe('isDistributionGroupEntitled', () => {
    type Row = Record<string, unknown>;
    const hit = (rows: Row[], where: Row) =>
      rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) ?? null;

    function world(t: { workspaces?: Row[]; channels?: Row[]; members?: Row[] }) {
      const made = makeService();
      made.workspaceRepo.findOne.mockImplementation(async ({ where }: { where: Row }) =>
        hit(t.workspaces ?? [], where)
      );
      made.channelRepo.findOne.mockImplementation(async ({ where }: { where: Row }) =>
        hit(t.channels ?? [], where)
      );
      made.memberRepo.findOne.mockImplementation(async ({ where }: { where: Row }) =>
        hit(t.members ?? [], where)
      );
      return made;
    }
    const salon = { id: 'ch-1', workspaceId: WORKSPACE, isPrivate: true, allowedUsers: [USER] };

    it('entitles a member of the community to its group, asking by workspace and user', async () => {
      const { service, memberRepo } = world({
        workspaces: [{ id: WORKSPACE }],
        members: [{ workspaceId: WORKSPACE, userId: USER }],
      });

      await expect(service.isDistributionGroupEntitled('workspace', WORKSPACE, USER)).resolves.toBe(
        true
      );
      expect(memberRepo.findOne).toHaveBeenCalledWith({
        where: { workspaceId: WORKSPACE, userId: USER },
      });
    });

    it.each([
      ['a non-member', { workspaces: [{ id: WORKSPACE }], members: [] }],
      [
        'a member of a community that no longer exists',
        { workspaces: [], members: [{ workspaceId: WORKSPACE, userId: USER }] },
      ],
      [
        'a member of ANOTHER community',
        { workspaces: [{ id: WORKSPACE }], members: [{ workspaceId: 'ws-2', userId: USER }] },
      ],
    ])("does not entitle %s to a community's group", async (_name, t) => {
      const { service } = world(t);

      await expect(service.isDistributionGroupEntitled('workspace', WORKSPACE, USER)).resolves.toBe(
        false
      );
    });

    it("entitles a private salon's reader, who is a member of its community", async () => {
      const { service } = world({
        channels: [salon],
        members: [{ workspaceId: WORKSPACE, userId: USER }],
      });

      await expect(service.isDistributionGroupEntitled('channel', 'ch-1', USER)).resolves.toBe(
        true
      );
    });

    it.each([
      [
        'a community member the salon does not admit',
        { channels: [{ ...salon, allowedUsers: ['someone-else'] }] },
      ],
      ['an admitted user who left the community', { channels: [salon], members: [] }],
      ['anyone, once the salon is public', { channels: [{ ...salon, isPrivate: false }] }],
      ['anyone, for a salon that no longer exists', { channels: [] }],
    ])("does not entitle %s to a private salon's group", async (_name, t) => {
      const { service } = world({ members: [{ workspaceId: WORKSPACE, userId: USER }], ...t });

      await expect(service.isDistributionGroupEntitled('channel', 'ch-1', USER)).resolves.toBe(
        false
      );
    });

    /** The reader question of `mls/notify-reaction`: a PUBLIC salon reads too, unlike the entitlement. */
    describe('isReaderOfChannel', () => {
      it.each([
        ["a private salon's reader", { channels: [salon] }],
        ["a public salon's community member", { channels: [{ ...salon, isPrivate: false }] }],
      ])('answers true for %s', async (_name, t) => {
        const { service } = world({ members: [{ workspaceId: WORKSPACE, userId: USER }], ...t });

        await expect(service.isReaderOfChannel('ch-1', USER)).resolves.toBe(true);
      });

      it.each([
        [
          'a stranger to the community',
          { channels: [{ ...salon, isPrivate: false }], members: [] },
        ],
        [
          'a community member the private salon does not admit',
          { channels: [{ ...salon, allowedUsers: ['someone-else'] }] },
        ],
        ['anyone, for a salon that no longer exists', { channels: [] }],
      ])('answers false for %s', async (_name, t) => {
        const { service } = world({ members: [{ workspaceId: WORKSPACE, userId: USER }], ...t });

        await expect(service.isReaderOfChannel('ch-1', USER)).resolves.toBe(false);
      });
    });
  });
});
