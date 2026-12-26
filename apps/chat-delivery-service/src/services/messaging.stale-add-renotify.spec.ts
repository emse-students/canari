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
import { canonicalUserId } from '../utils/sanitize';
import { RENOTIFY_MAX_DEVICES } from '../utils/stale-add-renotify';

/**
 * A REFUSED STALE BACKGROUND ADD RE-WAKES THE CURRENT MEMBERS, ONCE PER EPOCH, WHILE THE ASK IS OPEN.
 *
 * The claim is a Lua compare-and-set on the server epoch (never a clock). Jest has no Lua engine, so
 * the Redis double below re-implements the two scripts' contract with a Map. The REAL scripts were run
 * against `redis:7-alpine` once (claim at 12, 12, 11, 13 answers 1, 0, 0, 1; a release at the wrong
 * epoch keeps the key, at the right one deletes it and the claim is takeable again), 2026-12-24.
 *
 * The repositories honour `where` (a single object or an array, `In(...)` included), so a test that
 * forgets to put a row in the right device list fails instead of passing on a mock that ignores it.
 */
describe('MessagingService - renotifyCurrentMembersOfStaleAdd', () => {
  let service: MessagingService;
  let wake: jest.SpyInstance;
  const groupId = '00000000-0000-4000-8000-00000000c0a5';
  const refuser = { userId: 'uStale', deviceId: 'dStale' };
  const requester = { userId: 'uNew', deviceId: 'dNew' };

  const claims = new Map<string, number>();
  const pending = new Set<string>();
  const redis = {
    eval: jest.fn(async (script: string, _n: number, key: string, epoch: string) => {
      if (script.includes("redis.call('del'")) {
        if (claims.get(key) === Number(epoch)) {
          claims.delete(key);
          return 1;
        }
        return 0;
      }
      const cur = claims.get(key);
      if (cur !== undefined && cur >= Number(epoch)) return 0;
      claims.set(key, Number(epoch));
      return 1;
    }),
    sismember: jest.fn(async (_set: string, member: string) => (pending.has(member) ? 1 : 0)),
  };

  /** The `In(...)` marker typeorm builds: `{ _type: 'in', _value: [...] }`. */
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => {
      const spec = v as { _type?: string; _value?: unknown[] };
      return spec && spec._type === 'in' ? spec._value!.includes(row[k]) : row[k] === v;
    });
  const honouring = (rows: () => Record<string, unknown>[]) => ({
    find: jest.fn(
      async ({ where }: { where: Record<string, unknown> | Record<string, unknown>[] }) =>
        rows().filter((r) => (Array.isArray(where) ? where : [where]).some((w) => matches(r, w)))
    ),
    count: jest.fn().mockResolvedValue(0),
    findOne: jest.fn(),
    query: jest.fn().mockResolvedValue([]),
  });

  let roster: Record<string, unknown>[];
  let queue: Record<string, unknown>[];
  let tokens: Record<string, unknown>[];
  const deviceRepo = honouring(() => roster);
  const queueRepo = honouring(() => queue);
  const tokenRepo = honouring(() => tokens);
  const emptyRepo = () => ({ find: jest.fn().mockResolvedValue([]), findOne: jest.fn() });

  /** The claim key of the requester, under the canonical spelling of its user id. */
  const claimKey = `welcome_renotify:${groupId}:${canonicalUserId('uNew')}:dNew`;

  const run = (epoch: number | undefined = 12, by = refuser, req = requester) =>
    service.renotifyCurrentMembersOfStaleAdd(groupId, by, req, epoch, 't');

  beforeEach(async () => {
    jest.clearAllMocks();
    claims.clear();
    queueRepo.count.mockResolvedValue(0);
    deviceRepo.query.mockResolvedValue([]);
    pending.clear();
    pending.add('uNew:dNew');
    roster = [
      { groupId, status: 'active', ...refuser },
      { groupId, status: 'active', ...requester },
      { groupId, status: 'active', userId: 'uStale', deviceId: 'dSibling' },
      { groupId, status: 'active', userId: 'uCurrent', deviceId: 'dCurrent' },
      { groupId, status: 'active', userId: 'uBehind', deviceId: 'dBehind' },
      { groupId, status: 'active', userId: 'uWeb', deviceId: 'dWeb' },
    ];
    // dBehind still has an undelivered commit of the group; another group's row must be ignored.
    queue = [
      { groupId, recipientId: 'uBehind', deviceId: 'dBehind', isCommit: true },
      { groupId: 'other', recipientId: 'uCurrent', deviceId: 'dCurrent', isCommit: true },
    ];
    const android = (userId: string, deviceId: string) => ({
      userId,
      deviceId,
      platform: 'android',
    });
    tokens = [
      android('uCurrent', 'dCurrent'),
      android('uBehind', 'dBehind'),
      android('uStale', 'dSibling'),
      android('uStale', 'dStale'),
      android('uNew', 'dNew'),
      { userId: 'uWeb', deviceId: 'dWeb', platform: 'ios' },
    ];
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MessagingService,
        { provide: getRepositoryToken(QueuedMessage), useValue: queueRepo },
        { provide: getRepositoryToken(GroupMember), useValue: emptyRepo() },
        { provide: getRepositoryToken(Group), useValue: emptyRepo() },
        { provide: getRepositoryToken(KeyPackage), useValue: emptyRepo() },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: emptyRepo() },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: deviceRepo },
        { provide: getRepositoryToken(PushToken), useValue: tokenRepo },
        { provide: getRepositoryToken(MlsCommitLog), useValue: emptyRepo() },
        { provide: getRepositoryToken(MlsGroupInfo), useValue: emptyRepo() },
        { provide: getRepositoryToken(RevokedDevice), useValue: emptyRepo() },
        { provide: 'REDIS_CLIENT', useValue: redis },
      ],
    }).compile();
    service = module.get(MessagingService);
    const logger = (service as unknown as { logger: Record<string, () => void> }).logger;
    jest.spyOn(logger, 'log').mockImplementation(() => {});
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    jest.spyOn(logger, 'debug').mockImplementation(() => {});
    // No candidate has anything queued unless a test says so (the queue read is a query builder).
    jest
      .spyOn(service, 'queuedFrameEpochsOf')
      .mockResolvedValue({ count: 0, epochs: [], unreadable: 0 });
    // The provider accepts one push per woken device.
    wake = jest
      .spyOn(
        service as unknown as { sendFcmWelcomeRequestPending: () => Promise<number> },
        'sendFcmWelcomeRequestPending'
      )
      .mockImplementation((async (_g: string, members: string[]) => members.length) as never);
  });

  it('wakes the current Android devices only: not the refuser, requester, a device behind or a non-Android seat', async () => {
    const res = await run();

    // The refuser's SIBLING (same account, another device) is a legitimate target.
    expect(res).toEqual({ woken: 2, reason: 'woken' });
    expect(wake).toHaveBeenCalledTimes(1);
    const [g, members, requesterKey, , only] = wake.mock.calls[0] as [
      string,
      string[],
      string,
      string,
      Set<string>,
    ];
    expect(g).toBe(groupId);
    expect(members).toEqual(['uCurrent:dCurrent', 'uStale:dSibling']);
    expect(requesterKey).toBe('uNew:dNew');
    expect([...only].sort()).toEqual(['ucurrent:dCurrent', 'ustale:dSibling']);
    expect([...only]).not.toContain('ustale:dStale');
  });

  it('does not storm: the same refusal repeated at the same epoch wakes nobody again', async () => {
    await run();
    const again = await run();
    const other = await run(12, { userId: 'uBehind', deviceId: 'dBehind' });

    expect(again).toEqual({ woken: 0, reason: 'already-claimed' });
    expect(other).toEqual({ woken: 0, reason: 'already-claimed' });
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('keys the claim on the canonical user id: another spelling of the requester is the same ask', async () => {
    pending.add('UNew:dNew');
    await run(12, refuser, { userId: 'UNew', deviceId: 'dNew' });
    const again = await run(12, refuser, requester);

    expect(again.reason).toBe('already-claimed');
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('wakes again once the group has moved on (a higher epoch), and not for a lower one', async () => {
    await run(12);
    const moved = await run(13);
    const lower = await run(11);

    expect(moved.woken).toBe(2);
    expect(lower.reason).toBe('already-claimed');
    expect(wake).toHaveBeenCalledTimes(2);
  });

  it('wakes nobody for an ask that is no longer pending (withdrawn, or already admitted)', async () => {
    pending.clear();

    const res = await run();

    expect(res).toEqual({ woken: 0, reason: 'ask-not-pending' });
    expect(wake).not.toHaveBeenCalled();
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it('wakes nobody when the requester is already admitted (an active seat), whatever the pending set says', async () => {
    deviceRepo.query.mockResolvedValue([{ status: 'active', stamp: '1' }]);

    const res = await run();

    expect(res).toEqual({ woken: 0, reason: 'ask-answered' });
    expect(wake).not.toHaveBeenCalled();
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it("wakes nobody when the requester's Welcome is already queued", async () => {
    queueRepo.count.mockResolvedValue(1);

    expect(await run()).toEqual({ woken: 0, reason: 'ask-answered' });
    expect(wake).not.toHaveBeenCalled();
  });

  it('does not burn the claim when no device is current: a later refusal at the same epoch still wakes', async () => {
    const saved = queue;
    queue = [
      { groupId, recipientId: 'uCurrent', deviceId: 'dCurrent', isCommit: true },
      { groupId, recipientId: 'uStale', deviceId: 'dSibling', isWelcome: true },
      ...saved,
    ];
    const first = await run();
    expect(first).toEqual({ woken: 0, reason: 'no-current-device' });
    expect(claims.size).toBe(0);

    queue = saved;
    const retry = await run();
    expect(retry.reason).toBe('woken');
  });

  it('does not burn the claim when the provider reached nobody (no token accepted), then retries', async () => {
    wake.mockResolvedValueOnce(0 as never);

    const first = await run();
    expect(first).toEqual({ woken: 0, reason: 'not-delivered' });
    expect(claims.size).toBe(0);

    const retry = await run();
    expect(retry).toEqual({ woken: 2, reason: 'woken' });
  });

  it('does not burn the claim on a failed read, then retries; the refusal still stands', async () => {
    deviceRepo.find.mockRejectedValueOnce(new Error('db down'));

    const first = await run();
    expect(first).toEqual({ woken: 0, reason: 'failed' });
    expect(claims.size).toBe(0);

    expect((await run()).reason).toBe('woken');
  });

  it('reports what the provider accepted, not the candidates', async () => {
    wake.mockResolvedValueOnce(1 as never);

    const res = await run();

    expect(res).toEqual({ woken: 1, reason: 'woken' });
    expect(claims.get(claimKey)).toBe(12);
  });

  it('keeps a claim another refusal raised meanwhile when releasing its own', async () => {
    wake.mockImplementationOnce((async () => {
      claims.set(claimKey, 20);
      return 0;
    }) as never);

    await run(12);

    expect(claims.get(claimKey)).toBe(20);
  });

  it('caps the wake on ANDROID devices: web and iOS seats do not eat the cap', async () => {
    const extra = Array.from(
      { length: RENOTIFY_MAX_DEVICES + 3 },
      (_, i) => `x${String(i).padStart(2, '0')}`
    );
    // Five seats sorting first have no Android token.
    const noToken = Array.from({ length: 5 }, (_, i) => `a${i}`);
    roster.push(
      ...[...extra, ...noToken].map((u) => ({
        groupId,
        status: 'active',
        userId: u,
        deviceId: 'd',
      }))
    );
    tokens.push(...extra.map((u) => ({ userId: u, deviceId: 'd', platform: 'android' })));

    const res = await run();

    expect(res.woken).toBe(RENOTIFY_MAX_DEVICES);
    const members = wake.mock.calls[0][1] as string[];
    expect(members).toHaveLength(RENOTIFY_MAX_DEVICES);
    expect(members.some((m) => m.startsWith('a'))).toBe(false);
  });

  it('skips a candidate whose own Add would strand its queue (the gate refuses it since #5267)', async () => {
    const strand = (service.queuedFrameEpochsOf as jest.Mock).mockImplementation(
      async (_g: string, u: string) =>
        u === 'uCurrent'
          ? { count: 1, epochs: [10], unreadable: 0 }
          : { count: 0, epochs: [], unreadable: 0 }
    );

    const res = await run(12);

    expect(strand).toHaveBeenCalled();
    expect(wake.mock.calls[0][1] as string[]).toEqual(['uStale:dSibling']);
    expect(res.woken).toBe(1);
  });

  it('reads candidate queues quietly and names how many were unreadable in the summary', async () => {
    const queued = service.queuedFrameEpochsOf as jest.Mock;
    queued.mockImplementation(async (_g: string, u: string) =>
      u === 'uCurrent'
        ? { count: 200, epochs: [], unreadable: 200 }
        : { count: 0, epochs: [], unreadable: 0 }
    );
    const log = (service as unknown as { logger: { log: jest.Mock } }).logger.log;

    await run(12);

    // Every renotify read passes quiet: the gate keeps its warn, this caller says it once below.
    expect(queued.mock.calls.length).toBeGreaterThan(0);
    for (const call of queued.mock.calls) expect(call[4]).toEqual({ quiet: true });
    const summary = log.mock.calls.map(([m]) => String(m)).find((m) => m.includes('wouldStrand='));
    expect(summary).toContain('wouldStrand=1 (queue unreadable=1)');
  });

  it('wakes nobody when the refusal carried no server epoch', async () => {
    const res = await service.renotifyCurrentMembersOfStaleAdd(
      groupId,
      refuser,
      requester,
      undefined,
      't'
    );
    expect(res.reason).toBe('no-epoch');
    expect(redis.eval).not.toHaveBeenCalled();
  });

  describe('renotifyAfterPhoneRefusal (a refusal only the phone saw)', () => {
    const groupRepo = () => (service as unknown as { groupRepo: { findOne: jest.Mock } }).groupRepo;

    it('wakes the current devices at the epoch READ from the group row, once', async () => {
      groupRepo().findOne.mockResolvedValue({ id: groupId, activeEpoch: 12 });

      const first = await service.renotifyAfterPhoneRefusal(groupId, refuser, requester, 't');
      const again = await service.renotifyAfterPhoneRefusal(groupId, refuser, requester, 't');

      expect(first).toEqual({ woken: 2, reason: 'woken' });
      expect(again.reason).toBe('already-claimed');
      expect(claims.get(claimKey)).toBe(12);
      expect(wake).toHaveBeenCalledTimes(1);
    });

    it('wakes again once the group has moved on', async () => {
      groupRepo().findOne.mockResolvedValue({ id: groupId, activeEpoch: 12 });
      await service.renotifyAfterPhoneRefusal(groupId, refuser, requester, 't');
      groupRepo().findOne.mockResolvedValue({ id: groupId, activeEpoch: 13 });

      const moved = await service.renotifyAfterPhoneRefusal(groupId, refuser, requester, 't');

      expect(moved.woken).toBe(2);
    });

    it('wakes nobody for an ask that is no longer pending', async () => {
      groupRepo().findOne.mockResolvedValue({ id: groupId, activeEpoch: 12 });
      pending.clear();

      const res = await service.renotifyAfterPhoneRefusal(groupId, refuser, requester, 't');

      expect(res).toEqual({ woken: 0, reason: 'ask-not-pending' });
      expect(wake).not.toHaveBeenCalled();
    });

    it('says an unknown group and a failed read, waking nobody', async () => {
      groupRepo().findOne.mockResolvedValue(null);
      expect(
        (await service.renotifyAfterPhoneRefusal(groupId, refuser, requester, 't')).reason
      ).toBe('no-group');
      groupRepo().findOne.mockRejectedValue(new Error('db down'));
      expect(
        (await service.renotifyAfterPhoneRefusal(groupId, refuser, requester, 't')).reason
      ).toBe('failed');
      expect(wake).not.toHaveBeenCalled();
    });
  });
});
