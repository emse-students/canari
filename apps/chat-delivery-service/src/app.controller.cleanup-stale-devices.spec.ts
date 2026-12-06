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
import { MessagingService, SeatLockBusy } from './services/messaging.service';

/**
 * THE STALE-DEVICE GC PURGES EACH DEVICE IN ITS OWN TRY (second review of #4486): a purge that fails
 * - its rows rolled back, nothing done - is accused for that device, and the devices after it are
 * still purged. One failure used to end the whole run. The two halves fail differently (fifth
 * review): rows rolled back are found again by the next run; routes left after the rows committed
 * are not, and the run says so rather than "next run retries".
 */
describe('AppController - cleanupStaleDevices', () => {
  let controller: AppController;
  const purge = jest.fn();
  const dropRoutes = jest.fn();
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
      if (d === 'd-fails') throw new Error('connection reset');
      return { groupsCleaned: 1, queuedMessagesDeleted: 0 };
    });
    dropRoutes.mockResolvedValue(1);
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
        {
          provide: MessagingService,
          useValue: { purgeDeviceFootprintRows: purge, dropUnseatedRoutes: dropRoutes },
        },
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
    // Rolled back: its routes are not touched, the next run purges it whole.
    expect(dropRoutes.mock.calls).toEqual([['u2', 'd-ok']]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('purged 1 of 2 stale device(s)'));
    error.mockRestore();
    log.mockRestore();
  });

  it('a contended purge is accused once, where it was refused - not again by the run', async () => {
    purge.mockImplementation(async (_u: string, d: string) => {
      if (d === 'd-fails') throw new SeatLockBusy('g-1');
      return { groupsCleaned: 1, queuedMessagesDeleted: 0 };
    });
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    await run();

    expect(error).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('1 rolled back'));
    error.mockRestore();
    log.mockRestore();
  });

  it('routes that fail to drop after the rows committed are counted as left, never as retried', async () => {
    dropRoutes.mockRejectedValue(new Error('redis down'));
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    await run();

    // The route failure was accused per group inside `dropUnseatedRoutes`; the run counts it.
    expect(error).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('1 with routes left in Redis'));
    error.mockRestore();
    log.mockRestore();
  });
});
