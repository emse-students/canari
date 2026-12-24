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

const fcmSend = jest.fn();
jest.mock('firebase-admin/app', () => ({ getApps: jest.fn(() => [{}]) }));
jest.mock('firebase-admin/messaging', () => ({
  getMessaging: jest.fn(() => ({ send: fcmSend })),
}));

/**
 * A GONE TOKEN'S DELETE THAT THROWS MUST NOT LOSE THE PUSHES THE PROVIDER ACCEPTED.
 *
 * `sendFcmWelcomeRequestPending` prunes a token the provider called gone. That delete used to sit
 * inside the `Promise.all` of the sends, so its failure rejected the whole send after another device
 * was woken: the stale-Add re-notification then read a failure, released its claim and reported
 * nobody woken. The delete has its own try; the accepted count survives it.
 */
describe('MessagingService - sendFcmWelcomeRequestPending with a gone token whose delete fails', () => {
  let service: MessagingService;
  const groupId = '00000000-0000-4000-8000-00000000c0a5';
  const tokenRepo = {
    find: jest.fn(),
    delete: jest.fn(),
  };
  const emptyRepo = () => ({ find: jest.fn().mockResolvedValue([]), findOne: jest.fn() });
  const send = (only?: Set<string>) =>
    (
      service as unknown as {
        sendFcmWelcomeRequestPending: (...a: unknown[]) => Promise<number>;
      }
    ).sendFcmWelcomeRequestPending(groupId, ['uA:dA', 'uB:dB'], 'uNew:dNew', 't', only);

  beforeEach(async () => {
    jest.clearAllMocks();
    tokenRepo.find.mockResolvedValue([
      { id: 'a', userId: 'uA', deviceId: 'dA', platform: 'android', token: 'tokA' },
      { id: 'b', userId: 'uB', deviceId: 'dB', platform: 'android', token: 'tokB' },
    ]);
    // dA is accepted; dB's token is gone, and deleting it fails.
    fcmSend.mockImplementation(async (m: { token: string }) => {
      if (m.token === 'tokB') {
        throw Object.assign(new Error('gone'), {
          code: 'messaging/registration-token-not-registered',
        });
      }
      return 'ok';
    });
    tokenRepo.delete.mockRejectedValue(new Error('db down'));
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MessagingService,
        { provide: getRepositoryToken(QueuedMessage), useValue: emptyRepo() },
        { provide: getRepositoryToken(GroupMember), useValue: emptyRepo() },
        { provide: getRepositoryToken(Group), useValue: emptyRepo() },
        { provide: getRepositoryToken(KeyPackage), useValue: emptyRepo() },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: emptyRepo() },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: emptyRepo() },
        { provide: getRepositoryToken(PushToken), useValue: tokenRepo },
        { provide: getRepositoryToken(MlsCommitLog), useValue: emptyRepo() },
        { provide: getRepositoryToken(MlsGroupInfo), useValue: emptyRepo() },
        { provide: getRepositoryToken(RevokedDevice), useValue: emptyRepo() },
        { provide: 'REDIS_CLIENT', useValue: {} },
      ],
    }).compile();
    service = module.get(MessagingService);
    const logger = (service as unknown as { logger: Record<string, () => void> }).logger;
    jest.spyOn(logger, 'log').mockImplementation(() => {});
    jest.spyOn(logger, 'debug').mockImplementation(() => {});
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
  });

  it('still returns the accepted count, and says the failed delete at WARN', async () => {
    const warn = (service as unknown as { logger: { warn: jest.Mock } }).logger.warn;

    await expect(send()).resolves.toBe(1);

    expect(tokenRepo.delete).toHaveBeenCalledWith({ id: 'b', token: 'tokB' });
    expect(warn.mock.calls.map(([m]) => String(m)).join('\n')).toContain(
      'could not delete the gone token'
    );
  });

  it('keeps the stale-Add claim: the wake that reached a device is not released', async () => {
    const claims = new Map<string, number>();
    const redis = {
      eval: jest.fn(async (script: string, _n: number, key: string, epoch: string) => {
        if (script.includes("redis.call('del'")) {
          claims.delete(key);
          return 1;
        }
        claims.set(key, Number(epoch));
        return 1;
      }),
      sismember: jest.fn().mockResolvedValue(1),
    };
    Object.assign(service as unknown as { redis: unknown }, { redis });
    const deviceGroupRepo = (service as unknown as { deviceGroupRepo: { find: jest.Mock } })
      .deviceGroupRepo;
    deviceGroupRepo.find.mockResolvedValue([
      { userId: 'uA', deviceId: 'dA' },
      { userId: 'uB', deviceId: 'dB' },
    ]);
    jest
      .spyOn(service, 'queuedFrameEpochsOf')
      .mockResolvedValue({ count: 0, epochs: [], unreadable: 0 });
    jest
      .spyOn(
        service as unknown as { askAlreadyAnswered: () => Promise<null> },
        'askAlreadyAnswered'
      )
      .mockResolvedValue(null);

    const res = await service.renotifyCurrentMembersOfStaleAdd(
      groupId,
      { userId: 'uStale', deviceId: 'dStale' },
      { userId: 'uNew', deviceId: 'dNew' },
      12,
      't'
    );

    expect(res).toEqual({ woken: 1, reason: 'woken' });
    expect(claims.size).toBe(1);
  });
});
