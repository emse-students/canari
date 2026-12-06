/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Logger } from '@nestjs/common';
import { AppController } from './app.controller';
import { QueuedMessage } from './entities/queued-message.entity';
import { KeyPackage } from './entities/key-package.entity';
import { OneTimeKeyPackage } from './entities/one-time-key-package.entity';
import { Group } from './entities/group.entity';
import { GroupMember } from './entities/group-member.entity';
import { DeviceGroupMembership } from './entities/device-group-membership.entity';
import { RevokedDevice } from './entities/revoked-device.entity';
import { PushToken } from './entities/push-token.entity';
import { MlsGroupInfo } from './entities/mls-group-info.entity';
import { MlsCommitLog } from './entities/mls-commit-log.entity';
import { MessagingService } from './services/messaging.service';

/**
 * THE STALE-DEVICE GC PURGES EACH DEVICE IN ITS OWN TRY (second review of #4486): a purge that fails
 * - a busy seat lock rolls it back, nothing done - is accused for that device, and the devices after
 * it are still purged. One failure used to end the whole run.
 */
describe('AppController - cleanupStaleDevices', () => {
  let controller: AppController;
  const purge = jest.fn();
  const builder = {
    select: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    distinct: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getRawMany: jest.fn().mockResolvedValue([]),
  };
  const emptyRepo = () => ({
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn(),
    delete: jest.fn(),
    createQueryBuilder: jest.fn(() => builder),
  });
  const keyPackageRepo = emptyRepo();

  const run = () =>
    (controller as unknown as { cleanupStaleDevices(): Promise<void> }).cleanupStaleDevices();

  beforeEach(async () => {
    jest.clearAllMocks();
    keyPackageRepo.find.mockResolvedValue([
      { userId: 'u1', deviceId: 'd-fails' },
      { userId: 'u2', deviceId: 'd-ok' },
    ]);
    purge.mockImplementation(async (_u: string, d: string) => {
      if (d === 'd-fails') throw new Error('seat lock busy');
      return { groupsCleaned: 1, queuedMessagesDeleted: 0 };
    });
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        { provide: getRepositoryToken(QueuedMessage), useValue: emptyRepo() },
        { provide: getRepositoryToken(KeyPackage), useValue: keyPackageRepo },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: emptyRepo() },
        { provide: getRepositoryToken(Group), useValue: emptyRepo() },
        { provide: getRepositoryToken(GroupMember), useValue: emptyRepo() },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: emptyRepo() },
        { provide: getRepositoryToken(RevokedDevice), useValue: emptyRepo() },
        { provide: getRepositoryToken(PushToken), useValue: emptyRepo() },
        { provide: getRepositoryToken(MlsGroupInfo), useValue: emptyRepo() },
        { provide: getRepositoryToken(MlsCommitLog), useValue: emptyRepo() },
        { provide: 'REDIS_CLIENT', useValue: { srem: jest.fn(), keys: jest.fn() } },
        { provide: MessagingService, useValue: { purgeDeviceFootprint: purge } },
      ],
    }).compile();
    controller = module.get(AppController);
  });

  it('a device whose purge fails is accused, and the next device is still purged', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    await expect(run()).resolves.toBeUndefined();

    expect(purge.mock.calls).toEqual([
      ['u1', 'd-fails'],
      ['u2', 'd-ok'],
    ]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('device=u1:d-fails NOT purged'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('purged 1 of 2 stale device(s)'));
    error.mockRestore();
    log.mockRestore();
  });
});
