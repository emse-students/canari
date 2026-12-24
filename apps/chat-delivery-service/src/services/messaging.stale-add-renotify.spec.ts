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

/**
 * A REFUSED STALE BACKGROUND ADD RE-WAKES THE CURRENT MEMBERS, ONCE PER EPOCH.
 *
 * The claim is a compare-and-set on the server epoch held in the store (never a clock), so the Redis
 * double below implements exactly that script's contract with a Map.
 */
describe('MessagingService - renotifyCurrentMembersOfStaleAdd', () => {
  let service: MessagingService;
  let wake: jest.SpyInstance;
  const groupId = '00000000-0000-4000-8000-00000000c0a5';
  const refuser = { userId: 'uStale', deviceId: 'dStale' };
  const requester = { userId: 'uNew', deviceId: 'dNew' };

  const claims = new Map<string, number>();
  const redis = {
    eval: jest.fn(async (_s: string, _n: number, key: string, epoch: string) => {
      const cur = claims.get(key);
      if (cur !== undefined && cur >= Number(epoch)) return 0;
      claims.set(key, Number(epoch));
      return 1;
    }),
  };
  const deviceRepo = { find: jest.fn() };
  const queueRepo = { find: jest.fn() };
  const emptyRepo = () => ({ find: jest.fn().mockResolvedValue([]), findOne: jest.fn() });

  beforeEach(async () => {
    jest.clearAllMocks();
    claims.clear();
    deviceRepo.find.mockResolvedValue([
      { ...refuser },
      { ...requester },
      { userId: 'uCurrent', deviceId: 'dCurrent' },
      { userId: 'uBehind', deviceId: 'dBehind' },
    ]);
    // dBehind still has an undelivered commit of the group: its epoch is behind.
    queueRepo.find.mockResolvedValue([{ recipientId: 'uBehind', deviceId: 'dBehind' }]);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MessagingService,
        { provide: getRepositoryToken(QueuedMessage), useValue: queueRepo },
        { provide: getRepositoryToken(GroupMember), useValue: emptyRepo() },
        { provide: getRepositoryToken(Group), useValue: emptyRepo() },
        { provide: getRepositoryToken(KeyPackage), useValue: emptyRepo() },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: emptyRepo() },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: deviceRepo },
        { provide: getRepositoryToken(PushToken), useValue: emptyRepo() },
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
    wake = jest
      .spyOn(
        service as unknown as { sendFcmWelcomeRequestPending: () => Promise<void> },
        'sendFcmWelcomeRequestPending'
      )
      .mockResolvedValue(undefined);
  });

  it('wakes the current device only: not the refuser, not the requester, not a device behind', async () => {
    const res = await service.renotifyCurrentMembersOfStaleAdd(
      groupId,
      refuser,
      requester,
      12,
      't1'
    );

    expect(res).toEqual({ woken: 1, reason: 'woken' });
    expect(wake).toHaveBeenCalledTimes(1);
    const [g, members, requesterKey, , only] = wake.mock.calls[0] as [
      string,
      string[],
      string,
      string,
      Set<string>,
    ];
    expect(g).toBe(groupId);
    expect(members).toEqual(['uCurrent:dCurrent']);
    expect(requesterKey).toBe('uNew:dNew');
    expect([...only]).toEqual(['ucurrent:dCurrent']);
  });

  it('does not storm: the same refusal repeated at the same epoch wakes nobody again', async () => {
    await service.renotifyCurrentMembersOfStaleAdd(groupId, refuser, requester, 12, 't1');
    const again = await service.renotifyCurrentMembersOfStaleAdd(
      groupId,
      refuser,
      requester,
      12,
      't2'
    );
    // Even another stale device refusing the same requester at the same epoch is answered once.
    const other = await service.renotifyCurrentMembersOfStaleAdd(
      groupId,
      { userId: 'uBehind', deviceId: 'dBehind' },
      requester,
      12,
      't3'
    );

    expect(again).toEqual({ woken: 0, reason: 'already-claimed' });
    expect(other).toEqual({ woken: 0, reason: 'already-claimed' });
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('wakes again once the group has moved on (a higher epoch), and not for a lower one', async () => {
    await service.renotifyCurrentMembersOfStaleAdd(groupId, refuser, requester, 12, 't1');
    const moved = await service.renotifyCurrentMembersOfStaleAdd(
      groupId,
      refuser,
      requester,
      13,
      't2'
    );
    const lower = await service.renotifyCurrentMembersOfStaleAdd(
      groupId,
      refuser,
      requester,
      11,
      't3'
    );

    expect(moved.woken).toBe(1);
    expect(lower.reason).toBe('already-claimed');
    expect(wake).toHaveBeenCalledTimes(2);
  });

  it('wakes nobody when no device is current, and says so', async () => {
    queueRepo.find.mockResolvedValue([
      { recipientId: 'uCurrent', deviceId: 'dCurrent' },
      { recipientId: 'uBehind', deviceId: 'dBehind' },
    ]);

    const res = await service.renotifyCurrentMembersOfStaleAdd(
      groupId,
      refuser,
      requester,
      12,
      't1'
    );

    expect(res).toEqual({ woken: 0, reason: 'no-current-device' });
    expect(wake).not.toHaveBeenCalled();
  });

  it('never rejects: a failing store is logged and the refusal stands', async () => {
    deviceRepo.find.mockRejectedValue(new Error('db down'));

    await expect(
      service.renotifyCurrentMembersOfStaleAdd(groupId, refuser, requester, 12, 't1')
    ).resolves.toEqual({ woken: 0, reason: 'failed' });
  });

  it('wakes nobody when the refusal carried no server epoch', async () => {
    const res = await service.renotifyCurrentMembersOfStaleAdd(
      groupId,
      refuser,
      requester,
      undefined,
      't1'
    );
    expect(res.reason).toBe('no-epoch');
    expect(redis.eval).not.toHaveBeenCalled();
  });
});
