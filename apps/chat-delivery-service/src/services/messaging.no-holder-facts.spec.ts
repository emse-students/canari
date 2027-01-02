/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { MessagingService } from './messaging.service';
import { QueuedMessage } from '../entities/queued-message.entity';
import { GroupMember } from '../entities/group-member.entity';
import { Group } from '../entities/group.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { OneTimeKeyPackage } from '../entities/one-time-key-package.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { PushToken } from '../entities/push-token.entity';
import { MlsCommitLog } from '../entities/mls-commit-log.entity';
import { MlsGroupInfo } from '../entities/mls-group-info.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { FURTHER_DEVICE_SELF_JOIN_OPEN } from '../utils/device-seat';
import { In } from 'typeorm';

/** A group id the routes accept: they refuse an id that is not a uuid before any query. */
const G1 = '11111111-1111-4111-8111-111111111111';

/**
 * THE NO-HOLDER FACTS TRAVEL IN THE SAME ANSWER AS THE VERDICT (D5 of
 * docs/wiki/protocols/mls-availability-no-holder.md).
 *
 * A requester shows "this conversation cannot be opened on this device" only on the whole set, read
 * in one answer: no member device online, the stored base absent or behind the group's epoch, and no
 * Welcome queued or Add in flight for it. So a `no_peer_online` answer carries the base's epochs and
 * the requester's seat, and the conversation's base is served with that seat too (D1: a further
 * device lets itself in only when no Add already carries it).
 */
describe('MessagingService - the facts a no-holder answer carries', () => {
  let service: MessagingService;

  const pipelineCalls: { op: string; args: unknown[] }[] = [];
  /** An in-memory Redis behind the pipeline: sets and lists, applied in call order at `exec`. */
  const sets = new Map<string, Set<string>>();
  const lists = new Map<string, string[]>();
  const apply = (op: string, args: unknown[]) => {
    const key = String(args[0]);
    if (op === 'sadd') (sets.get(key) ?? sets.set(key, new Set()).get(key)!).add(String(args[1]));
    if (op === 'srem') sets.get(key)?.delete(String(args[1]));
    if (op === 'rpush') (lists.get(key) ?? lists.set(key, []).get(key)!).push(String(args[1]));
    if (op === 'lrem')
      lists.set(
        key,
        (lists.get(key) ?? []).filter((v) => v !== args[2])
      );
  };
  const pipe = () => {
    const p: Record<string, unknown> = {};
    const queued: { op: string; args: unknown[] }[] = [];
    for (const op of ['sadd', 'srem', 'rpush', 'lrem', 'expire']) {
      p[op] = jest.fn((...args: unknown[]) => {
        pipelineCalls.push({ op, args });
        queued.push({ op, args });
        return p;
      });
    }
    p.exec = jest.fn(async () => {
      for (const q of queued) apply(q.op, q.args);
      return [];
    });
    return p;
  };
  const redis = {
    smembers: jest.fn(),
    exists: jest.fn(),
    mget: jest.fn(),
    sadd: jest.fn().mockResolvedValue(1),
    publish: jest.fn().mockResolvedValue(1),
    del: jest.fn().mockResolvedValue(1),
    set: jest.fn().mockResolvedValue('OK'),
    pipeline: jest.fn(pipe),
    multi: jest.fn(pipe),
  };
  const repo = () => ({
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    save: jest.fn().mockImplementation(async (e: unknown) => e),
    delete: jest.fn().mockResolvedValue({ affected: 0 }),
    create: jest.fn().mockImplementation((e: unknown) => e),
    count: jest.fn().mockResolvedValue(0),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    query: jest.fn().mockResolvedValue([]),
  });
  let groupMemberRepo: ReturnType<typeof repo>;
  let groupRepo: ReturnType<typeof repo>;
  let groupInfoRepo: ReturnType<typeof repo>;
  let deviceGroupRepo: ReturnType<typeof repo>;
  let queuedMessageRepo: ReturnType<typeof repo>;
  let keyPackageRepo: ReturnType<typeof repo>;
  let fcmWake: jest.SpyInstance;
  /** The group's device rows: the requester's pending seat, a member's live device by default. */
  let deviceRows: {
    userId: string;
    deviceId: string;
    status: string;
    admittedAtEpoch?: number | null;
    kickedAt?: Date | null;
  }[];
  /** The devices with a KeyPackage inside the retention window. */
  let liveKeyPackages: { userId: string; deviceId: string }[];
  const openTheDoor = () =>
    ((service as unknown as { furtherDeviceSelfJoinOpen: boolean }).furtherDeviceSelfJoinOpen =
      true);

  const body = { groupId: G1, requesterUserId: 'requ', requesterDeviceId: 'reqd' };

  beforeEach(async () => {
    jest.clearAllMocks();
    groupMemberRepo = repo();
    groupRepo = repo();
    groupInfoRepo = repo();
    deviceGroupRepo = repo();
    queuedMessageRepo = repo();
    keyPackageRepo = repo();
    pipelineCalls.length = 0;
    sets.clear();
    lists.clear();
    deviceRows = [
      { userId: 'requ', deviceId: 'reqd', status: 'pending' },
      { userId: 'ua', deviceId: 'da', status: 'active' },
    ];
    liveKeyPackages = [{ userId: 'ua', deviceId: 'da' }];
    // A member's device and the requester's, nobody online.
    redis.smembers.mockResolvedValue(['ua:da', 'requ:reqd']);
    redis.exists.mockResolvedValue(0);
    redis.mget.mockResolvedValue([null]);
    groupMemberRepo.findOne.mockResolvedValue({ id: 'seat-1', awaitingAdmission: false });
    groupRepo.findOne.mockResolvedValue({ id: G1, activeEpoch: 7 });
    deviceGroupRepo.find.mockImplementation(
      async ({ where }: { where: { userId?: string; status?: string } }) =>
        deviceRows.filter(
          (r) =>
            (where.userId === undefined || r.userId === where.userId) &&
            (where.status === undefined || r.status === where.status)
        )
    );
    keyPackageRepo.find.mockImplementation(async () => liveKeyPackages);
    // The seat and the mailbox the ask route reads as advice (`redundantAdmissions`).
    (groupRepo as unknown as { manager: unknown }).manager = {
      // The seat lock of a self-join claim: a transaction over the same repositories.
      query: jest.fn().mockResolvedValue([]),
      async transaction(fn: (m: unknown) => Promise<unknown>) {
        return fn(this);
      },
      getRepository: (entity: unknown) =>
        entity === DeviceGroupMembership
          ? deviceGroupRepo
          : entity === QueuedMessage
            ? queuedMessageRepo
            : repo(),
    };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MessagingService,
        { provide: getRepositoryToken(QueuedMessage), useValue: queuedMessageRepo },
        { provide: getRepositoryToken(GroupMember), useValue: groupMemberRepo },
        { provide: getRepositoryToken(Group), useValue: groupRepo },
        { provide: getRepositoryToken(KeyPackage), useValue: keyPackageRepo },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: repo() },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: deviceGroupRepo },
        { provide: getRepositoryToken(PushToken), useValue: repo() },
        { provide: getRepositoryToken(MlsCommitLog), useValue: repo() },
        { provide: getRepositoryToken(MlsGroupInfo), useValue: groupInfoRepo },
        { provide: getRepositoryToken(RevokedDevice), useValue: repo() },
        { provide: 'REDIS_CLIENT', useValue: redis },
      ],
    }).compile();
    service = module.get(MessagingService);
    const logger = (service as unknown as { logger: Record<string, (m: string) => void> }).logger;
    jest.spyOn(logger, 'log').mockImplementation(() => {});
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    fcmWake = jest
      .spyOn(
        service as unknown as { sendFcmWelcomeRequestPending: () => Promise<void> },
        'sendFcmWelcomeRequestPending'
      )
      .mockResolvedValue(undefined);
  });

  it('answers a welcome request nobody can take with the base epochs and the seat', async () => {
    groupInfoRepo.findOne.mockResolvedValue({ groupId: G1, groupInfo: 'AAA', baseEpoch: 5 });

    const res = await service.notifyWelcomeRequest('requ', body);

    expect(res).toEqual({
      status: 'no_peer_online',
      facts: {
        base: { baseEpoch: 5, activeEpoch: 7 },
        seat: { status: 'pending', welcomeQueued: false, addInFlight: false },
        holders: { liveHolderDevices: 1, wakeSent: true },
      },
      selfJoin: false,
    });
  });

  it('says there is no base when none was ever published', async () => {
    const res = await service.notifyWelcomeRequest('requ', body);
    expect(res.facts?.base).toBeNull();
  });

  it('carries a queued Welcome and an Add in flight, so the requester keeps waiting', async () => {
    queuedMessageRepo.find.mockResolvedValue([{ groupId: G1 }]);
    redis.mget.mockResolvedValue(['held']);

    const res = await service.notifyWelcomeRequest('requ', body);

    expect(res.facts?.seat).toEqual({ status: 'pending', welcomeQueued: true, addInFlight: true });
  });

  it('answers an unread add lock as unknown, never as no Add', async () => {
    redis.mget.mockRejectedValue(new Error('redis down'));

    const res = await service.notifyWelcomeRequest('requ', body);

    expect(res.facts?.seat).toEqual({ status: 'pending', welcomeQueued: false });
  });

  it('THE GATE IS SHUT IN THIS BUILD - removed only by the pull request that lifts it', () => {
    // `FURTHER_DEVICE_SELF_JOIN_OPEN` opens D1 for every member client, and its lift condition is a
    // client floor (`docs/wiki/legacy-compatibility.md`). A flip that slips into an unrelated change
    // fails here; the lifting pull request deletes this case on purpose.
    expect(FURTHER_DEVICE_SELF_JOIN_OPEN).toBe(false);
  });

  it('reads a flagged seat with an active device under it as admitted, as the base does', async () => {
    // `seatAwaitsAdmission`: the flag alone is not the answer - a Welcome that reached a device past
    // the lift makes the person a member, and the base is served to them, so the facts are too.
    groupMemberRepo.findOne.mockResolvedValue({ id: 'seat-1', awaitingAdmission: true });
    deviceGroupRepo.count.mockResolvedValue(1);
    const logger = (service as unknown as { logger: Record<string, (m: string) => void> }).logger;
    jest.spyOn(logger, 'error').mockImplementation(() => {});
    const res = await service.notifyWelcomeRequest('requ', body);
    expect(res.facts).toBeDefined();
  });

  it('tells a link ask nothing about the group (D4)', async () => {
    groupMemberRepo.findOne.mockResolvedValue({ id: 'seat-1', awaitingAdmission: true });
    const res = await service.notifyWelcomeRequest('requ', body);
    expect(res.facts).toBeUndefined();
  });

  it('tells a caller with no seat nothing about the group: the route refuses it first', async () => {
    // Since the membership gate of the base-refresh route, a caller with no seat is the 403
    // `NOT_A_MEMBER` before any election - no facts, no "nobody", nothing about the group.
    groupMemberRepo.findOne.mockResolvedValue(null);
    await expect(service.notifyBaseRefreshRequest('requ', body)).rejects.toThrow(
      'Caller is not a member of this group'
    );
    await expect(service.notifyWelcomeRequest('requ', body)).rejects.toThrow(
      'Caller is not a member of this group'
    );
  });

  it('answers a base refresh nobody can take with the same facts', async () => {
    groupInfoRepo.findOne.mockResolvedValue({ groupId: G1, groupInfo: 'AAA', baseEpoch: 6 });

    const res = await service.notifyBaseRefreshRequest('requ', body);

    expect(res.facts).toEqual({
      base: { baseEpoch: 6, activeEpoch: 7 },
      seat: { status: 'pending', welcomeQueued: false, addInFlight: false },
      holders: { liveHolderDevices: 1, wakeSent: false },
    });
  });

  describe('whether a member could still answer (D5 liveness)', () => {
    it('counts every active device with a KeyPackage inside the retention window but the asking one', async () => {
      deviceRows.push(
        { userId: 'requ', deviceId: 'old-phone', status: 'active' },
        { userId: 'ub', deviceId: 'db', status: 'active' },
        { userId: 'uc', deviceId: 'dc', status: 'removed' }
      );
      liveKeyPackages = [
        { userId: 'ua', deviceId: 'da' },
        { userId: 'requ', deviceId: 'old-phone' },
        { userId: 'requ', deviceId: 'reqd' },
      ];

      const res = await service.notifyBaseRefreshRequest('requ', body);

      expect(res.facts?.holders).toEqual({ liveHolderDevices: 2, wakeSent: false });
    });

    it("counts the user's OWN other device when it is the only live holder, so no banner shows", async () => {
      deviceRows = [
        { userId: 'requ', deviceId: 'reqd', status: 'pending' },
        { userId: 'requ', deviceId: 'old-phone', status: 'active' },
        { userId: 'ua', deviceId: 'da', status: 'active' },
      ];
      liveKeyPackages = [{ userId: 'requ', deviceId: 'old-phone' }];

      const res = await service.notifyBaseRefreshRequest('requ', body);

      expect(res.facts?.holders.liveHolderDevices).toBe(1);
    });

    it('reads zero when every other holder is gone past the window', async () => {
      liveKeyPackages = [];
      const res = await service.notifyBaseRefreshRequest('requ', body);
      expect(res.facts?.holders.liveHolderDevices).toBe(0);
    });
  });

  describe('the further-device door is gated on D2/D3 having reached every member client', () => {
    it('serves no seat while the door is shut, so the client reads seat_unreadable', async () => {
      groupInfoRepo.findOne.mockResolvedValue({ groupId: G1, groupInfo: 'AAA', baseEpoch: 7 });
      jest
        .spyOn(
          service as unknown as { assertMayReadExternalBase: () => Promise<void> },
          'assertMayReadExternalBase'
        )
        .mockResolvedValue(undefined);

      const res = await service.getGroupInfo(G1, 'requ', 'reqd');

      expect(res).not.toHaveProperty('seat');
    });

    it('stores and wakes an ask carrying selfJoinIfNobody like any other while the door is shut', async () => {
      const res = await service.notifyWelcomeRequest('requ', { ...body, selfJoinIfNobody: true });

      expect(res.status).toBe('no_peer_online');
      // The answer says the door is shut, so the client waits for a member's Add without a second
      // join attempt (re-review of #2832, N2).
      expect(res.selfJoin).toBe(false);
      expect(fcmWake).toHaveBeenCalledTimes(1);
      expect(pipelineCalls.some((c) => c.op === 'sadd')).toBe(true);
    });
  });

  describe('a further device records its ask on its pending seat (furtherDeviceAskedAt)', () => {
    it('stamps the pending seat of an ask carrying selfJoinIfNobody', async () => {
      await service.notifyWelcomeRequest('requ', { ...body, selfJoinIfNobody: true });

      const stamps = deviceGroupRepo.update.mock.calls.filter(
        (c) => 'furtherDeviceAskedAt' in (c[1] as Record<string, unknown>)
      );
      expect(stamps).toHaveLength(1);
      const [where, set] = stamps[0];
      expect(where).toEqual(
        expect.objectContaining({ deviceId: 'reqd', groupId: G1, status: 'pending' })
      );
      expect(set.furtherDeviceAskedAt).toBeInstanceOf(Date);
    });

    it('writes no further-device record for an ask that is not one', async () => {
      await service.notifyWelcomeRequest('requ', body);

      expect(
        deviceGroupRepo.update.mock.calls.filter(
          (c) => 'furtherDeviceAskedAt' in (c[1] as Record<string, unknown>)
        )
      ).toEqual([]);
    });

    it('still answers the ask when the record cannot be written', async () => {
      deviceGroupRepo.update.mockImplementation(async (_where: unknown, set: object) => {
        if ('furtherDeviceAskedAt' in set) throw new Error('db down');
        return { affected: 0 };
      });

      const res = await service.notifyWelcomeRequest('requ', { ...body, selfJoinIfNobody: true });

      expect(res.status).toBe('no_peer_online');
    });
  });

  describe('one door per answer (D1): a further device that joins by itself', () => {
    beforeEach(() => {
      openTheDoor();
      groupInfoRepo.findOne.mockResolvedValue({ groupId: G1, groupInfo: 'AAA', baseEpoch: 7 });
      // The further device's own seat, which the one door is claimed on.
      deviceGroupRepo.findOne.mockResolvedValue({
        userId: 'requ',
        deviceId: 'reqd',
        status: 'pending',
        admittedAtEpoch: null,
        kickedAt: null,
      });
    });

    it('keeps the stored ask as the one door when the base is stale - the device cannot join on it', async () => {
      groupInfoRepo.findOne.mockResolvedValue({ groupId: G1, groupInfo: 'AAA', baseEpoch: 5 });

      const res = await service.notifyWelcomeRequest('requ', { ...body, selfJoinIfNobody: true });

      expect(res.facts?.holders.wakeSent).toBe(true);
      expect(fcmWake).toHaveBeenCalledTimes(1);
      expect(pipelineCalls.some((c) => c.op === 'srem')).toBe(false);
    });

    it('stores, queues and wakes nothing, and withdraws an ask an earlier pass stored', async () => {
      const res = await service.notifyWelcomeRequest('requ', { ...body, selfJoinIfNobody: true });

      expect(res.status).toBe('no_peer_online');
      expect(res.selfJoin).toBe(true);
      expect(res.facts?.holders).toEqual({ liveHolderDevices: 1, wakeSent: false });
      expect(fcmWake).not.toHaveBeenCalled();
      expect(redis.sadd).not.toHaveBeenCalled();
      expect(pipelineCalls.filter((c) => c.op === 'sadd' || c.op === 'rpush')).toEqual([]);
      expect(pipelineCalls).toContainEqual({
        op: 'srem',
        args: [`pending_welcome:${G1}`, 'requ:reqd'],
      });
      expect(pipelineCalls).toContainEqual({
        op: 'lrem',
        args: [
          'pending_welcome_notify:ua',
          0,
          JSON.stringify({
            type: 'welcome_request',
            groupId: G1,
            requesterUserId: 'requ',
            requesterDeviceId: 'reqd',
          }),
        ],
      });
    });

    it('withdraws exactly the bytes the store path pushed: an earlier stored ask leaves nothing behind', async () => {
      await service.notifyWelcomeRequest('requ', body);
      expect(sets.get(`pending_welcome:${G1}`)?.has('requ:reqd')).toBe(true);
      expect(lists.get('pending_welcome_notify:ua')).toHaveLength(1);

      await service.notifyWelcomeRequest('requ', { ...body, selfJoinIfNobody: true });

      expect(sets.get(`pending_welcome:${G1}`)?.has('requ:reqd')).toBe(false);
      expect(lists.get('pending_welcome_notify:ua')).toEqual([]);
    });

    const seat = (over: Record<string, unknown> = {}) => ({
      userId: 'requ',
      deviceId: 'reqd',
      status: 'pending',
      admittedAtEpoch: null,
      kickedAt: null,
      ...over,
    });
    const claimed = () =>
      deviceGroupRepo.update.mock.calls.filter(
        (c) => (c[1] as Record<string, unknown>).selfJoinClaimedAt instanceof Date
      );

    it('claims the door on the pending seat before telling the device to join by itself', async () => {
      deviceGroupRepo.findOne.mockResolvedValue(seat());
      const res = await service.notifyWelcomeRequest('requ', { ...body, selfJoinIfNobody: true });

      expect(res.selfJoin).toBe(true);
      expect(claimed()).toHaveLength(1);
    });

    it('keeps the Add as the one door when an Add admitted the seat already', async () => {
      deviceGroupRepo.findOne.mockResolvedValue(seat({ admittedAtEpoch: 7 }));
      await service.notifyWelcomeRequest('requ', { ...body, selfJoinIfNobody: true });

      expect(claimed()).toHaveLength(0);
      // The ordinary store path ran instead of the one-door withdrawal.
      expect(sets.get(`pending_welcome:${G1}`)?.has('requ:reqd')).toBe(true);
    });

    const released = [
      expect.objectContaining({ userId: 'requ', deviceId: 'reqd', groupId: G1 }),
      { selfJoinClaimedAt: null },
    ] as const;

    it.each([
      ['a plain ask', {}],
      ['a further-device ask forwarded to an online member', { selfJoinIfNobody: true }],
    ])('gives the claim back on %s, BEFORE the ask is relayed', async (_label, extra) => {
      redis.exists.mockResolvedValue(1);
      const res = await service.notifyWelcomeRequest('requ', { ...body, ...extra });

      expect(res.status).toBe('forwarded');
      expect(deviceGroupRepo.update).toHaveBeenCalledWith(...released);
      expect(deviceGroupRepo.update.mock.invocationCallOrder[0]).toBeLessThan(
        redis.publish.mock.invocationCallOrder[0]
      );
      expect(claimed()).toHaveLength(0);
    });

    it('gives the claim back with the switch off too', async () => {
      (service as unknown as { furtherDeviceSelfJoinOpen: boolean }).furtherDeviceSelfJoinOpen =
        false;
      await service.notifyWelcomeRequest('requ', body);

      expect(deviceGroupRepo.update).toHaveBeenCalledWith(...released);
    });

    it.each([
      ['no seat', null],
      ['a kicked seat', seat({ kickedAt: new Date() })],
    ])('offers no self-join to a device with %s: the Add stays its door', async (_label, held) => {
      deviceGroupRepo.findOne.mockResolvedValue(held);
      await service.notifyWelcomeRequest('requ', { ...body, selfJoinIfNobody: true });

      expect(claimed()).toHaveLength(0);
      expect(sets.get(`pending_welcome:${G1}`)?.has('requ:reqd')).toBe(true);
    });

    it('still stores and wakes an ask without the intent', async () => {
      const res = await service.notifyWelcomeRequest('requ', body);
      expect(res.facts?.holders.wakeSent).toBe(true);
      expect(fcmWake).toHaveBeenCalledTimes(1);
    });

    it('forwards to an online member whatever the intent', async () => {
      redis.exists.mockResolvedValue(1);
      const res = await service.notifyWelcomeRequest('requ', { ...body, selfJoinIfNobody: true });
      expect(res.status).toBe('forwarded');
    });
  });

  describe("a new person's ask (asANewPerson, slice 3 of the admission fix-forward)", () => {
    it('is stored for every member, and wakes no phone: only a member app answers it', async () => {
      const res = await service.notifyWelcomeRequest('requ', { ...body, asANewPerson: true });

      expect(res.status).toBe('no_peer_online');
      expect(fcmWake).not.toHaveBeenCalled();
      expect(res.facts?.holders.wakeSent).toBe(false);
      expect(sets.get(`pending_welcome:${G1}`)?.has('requ:reqd')).toBe(true);
      expect(lists.get('pending_welcome_notify:ua')).toHaveLength(1);
    });

    it('keeps ONE queued copy per member however often it is put again', async () => {
      for (let i = 0; i < 3; i++) {
        await service.notifyWelcomeRequest('requ', { ...body, asANewPerson: true });
      }
      expect(lists.get('pending_welcome_notify:ua')).toHaveLength(1);
    });

    it('removes the queued copy BEFORE pushing it, in one transaction', async () => {
      await service.notifyWelcomeRequest('requ', { ...body, asANewPerson: true });
      // MULTI/EXEC, never a bare pipeline: two racing asks cannot interleave their LREM and RPUSH.
      expect(redis.multi).toHaveBeenCalled();
      const onKey = pipelineCalls
        .filter((c) => c.args[0] === 'pending_welcome_notify:ua')
        .map((c) => c.op);
      expect(onKey).toEqual(['lrem', 'rpush', 'expire']);
    });

    it('is never read as a further device that joins by itself', async () => {
      openTheDoor();
      groupInfoRepo.findOne.mockResolvedValue({ groupId: G1, groupInfo: 'AAA', baseEpoch: 7 });
      await service.notifyWelcomeRequest('requ', {
        ...body,
        asANewPerson: true,
        selfJoinIfNobody: true,
      });
      expect(sets.get(`pending_welcome:${G1}`)?.has('requ:reqd')).toBe(true);
    });

    it('is forwarded to an online member as any ask', async () => {
      redis.exists.mockResolvedValue(1);
      const res = await service.notifyWelcomeRequest('requ', { ...body, asANewPerson: true });
      expect(res.status).toBe('forwarded');
    });
  });

  describe('an ask naming the Welcome its device spent without joining (spentWelcomeId)', () => {
    const SPENT = '22222222-2222-4222-8222-222222222222';

    it('acknowledges THAT Welcome of this device in this group BEFORE any member can see the ask', async () => {
      redis.exists.mockResolvedValue(1);
      const order: string[] = [];
      queuedMessageRepo.delete.mockImplementation(async () => {
        order.push('ack');
        return { affected: 1 };
      });
      redis.publish.mockImplementation(async () => {
        order.push('forward');
        return 1;
      });

      const res = await service.notifyWelcomeRequest('requ', { ...body, spentWelcomeId: SPENT });

      expect(res.status).toBe('forwarded');
      expect(queuedMessageRepo.delete).toHaveBeenCalledWith({
        id: SPENT,
        groupId: G1,
        recipientId: In(['requ']),
        deviceId: 'reqd',
        isWelcome: true,
      });
      expect(order[0]).toBe('ack');
    });

    it('acknowledges nothing for an id that is not a queue row id, and still puts the ask', async () => {
      const res = await service.notifyWelcomeRequest('requ', {
        ...body,
        spentWelcomeId: 'not-a-row',
      });
      expect(queuedMessageRepo.delete).not.toHaveBeenCalled();
      expect(res.status).toBe('no_peer_online');
    });

    it('acknowledges nothing for an ask that names no spent Welcome', async () => {
      await service.notifyWelcomeRequest('requ', body);
      expect(queuedMessageRepo.delete).not.toHaveBeenCalled();
    });

    it('matches the requester in the spelling it sent AND the canonical one, nobody else', async () => {
      await service.notifyWelcomeRequest('requ', {
        ...body,
        requesterUserId: 'Requ',
        spentWelcomeId: SPENT,
      });
      expect(queuedMessageRepo.delete).toHaveBeenCalledWith(
        expect.objectContaining({ recipientId: In(['Requ', 'requ']), deviceId: 'reqd' })
      );
    });

    it("an admitted seat whose spent Welcome it names is ASKED for, not answered 'welcome_queued'", async () => {
      // The row the acknowledgement deletes is the only one: none is left for the advisory read.
      let queued = 1;
      queuedMessageRepo.delete.mockImplementation(async () => {
        queued = 0;
        return { affected: 1 };
      });
      queuedMessageRepo.count.mockImplementation(async () => queued);
      const res = await service.notifyWelcomeRequest('requ', {
        ...body,
        seatAnswers: true,
        spentWelcomeId: SPENT,
      });
      expect(res.status).toBe('no_peer_online');
    });
  });

  describe('a live ask whose seat already holds its answer is answered, never put to a member', () => {
    const asks = { ...body, seatAnswers: true };
    const activeSeat = (stamp = '1733150000123456') =>
      deviceGroupRepo.query.mockResolvedValue([{ status: 'active', stamp }]);

    it("an ACTIVE seat: answered 'active' with its stamp, nothing forwarded, stored or woken, old copies withdrawn", async () => {
      activeSeat();
      redis.exists.mockResolvedValue(1);
      sets.set(`pending_welcome:${G1}`, new Set(['requ:reqd']));

      const res = await service.notifyWelcomeRequest('requ', asks);

      expect(res).toEqual({ status: 'answered', cause: 'active', seatStamp: '1733150000123456' });
      expect(redis.publish).not.toHaveBeenCalled();
      expect(fcmWake).not.toHaveBeenCalled();
      expect(sets.get(`pending_welcome:${G1}`)?.has('requ:reqd')).toBe(false);
      // The stamp is read and compared in SQL - never through a JS Date, which keeps milliseconds.
      expect(String(deviceGroupRepo.query.mock.calls[0][0])).toContain(
        'extract(epoch from "updatedAt")'
      );
    });

    it("a queued Welcome answers 'welcome_queued' WHATEVER THE SEAT SAYS - an active seat included (MF2)", async () => {
      activeSeat();
      queuedMessageRepo.count.mockResolvedValue(1);

      const res = await service.notifyWelcomeRequest('requ', asks);

      expect(res).toEqual({ status: 'answered', cause: 'welcome_queued' });
      expect(deviceGroupRepo.query).not.toHaveBeenCalled();
      expect(redis.publish).not.toHaveBeenCalled();
    });

    it('an ask WITHOUT the capability (an older build) is relayed as before, whatever the seat (MF3)', async () => {
      activeSeat();
      queuedMessageRepo.count.mockResolvedValue(1);
      redis.exists.mockResolvedValue(1);

      const res = await service.notifyWelcomeRequest('requ', body);

      expect(res.status).toBe('forwarded');
      expect(deviceGroupRepo.query).not.toHaveBeenCalled();
      expect(queuedMessageRepo.count).not.toHaveBeenCalled();
    });

    it('a seat that could not be read: the ask is put as any other, and the gate judges the Add', async () => {
      deviceGroupRepo.query.mockRejectedValueOnce(new Error('db down'));
      const res = await service.notifyWelcomeRequest('requ', asks);
      expect(res.status).toBe('no_peer_online');
    });

    it('a pending seat with no Welcome queued is asked for', async () => {
      deviceGroupRepo.query.mockResolvedValue([{ status: 'pending', stamp: '1' }]);
      const res = await service.notifyWelcomeRequest('requ', asks);
      expect(res.status).toBe('no_peer_online');
    });
  });

  it('an ordinary ask put again keeps one queued copy per member too, and still wakes', async () => {
    await service.notifyWelcomeRequest('requ', body);
    await service.notifyWelcomeRequest('requ', body);
    expect(lists.get('pending_welcome_notify:ua')).toHaveLength(1);
    expect(fcmWake).toHaveBeenCalledTimes(2);
  });

  it('carries no facts when a member device is online', async () => {
    redis.exists.mockResolvedValue(1);
    const res = await service.notifyWelcomeRequest('requ', body);
    expect(res.status).toBe('forwarded');
    expect(res.facts).toBeUndefined();
  });

  it("serves a conversation's base with the asking device's seat, read after it", async () => {
    openTheDoor();
    groupInfoRepo.findOne.mockResolvedValue({ groupId: G1, groupInfo: 'AAA', baseEpoch: 7 });
    jest
      .spyOn(
        service as unknown as { assertMayReadExternalBase: () => Promise<void> },
        'assertMayReadExternalBase'
      )
      .mockResolvedValue(undefined);

    const withSeat = await service.getGroupInfo(G1, 'requ', 'reqd');
    const without = await service.getGroupInfo(G1, 'requ');

    expect(withSeat?.seat).toEqual({ status: 'pending', welcomeQueued: false, addInFlight: false });
    expect(without).not.toHaveProperty('seat');
    expect(groupInfoRepo.findOne.mock.invocationCallOrder[0]).toBeLessThan(
      deviceGroupRepo.find.mock.invocationCallOrder[0]
    );
  });
});
