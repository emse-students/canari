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
 * still purged. One failure used to end the whole run. Its routes are not dropped per device: each
 * purge owes them by a `device_routes_owed` row written with its rows, and EVERY run then walks
 * the routing sets ONCE for every row left - this run's, a ban's, a PIN reset's - and retires those
 * whose routes are all gone (`retireOwedRoutes`), even when there is nothing stale to purge.
 */
describe('AppController - cleanupStaleDevices', () => {
  let controller: AppController;
  const purge = jest.fn();
  const drain = jest.fn();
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
      return { purge: { groupsCleaned: 1, queuedMessagesDeleted: 0 }, owed: { id: `o-${d}` } };
    });
    drain.mockResolvedValue({ retired: 1, stillOwed: 0 });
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
          useValue: { purgeDeviceFootprintRows: purge, retireOwedRoutes: drain },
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
    // The purged one says what happened: its rows, its routes owed - never "purged" whole.
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('rows purged device=u2:d-ok groups=1 queued=0 - routes owed')
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining('purged 1 of 2 stale device(s)'));
    // Then ONE walk retiring every owed row, all accounts.
    expect(drain.mock.calls).toEqual([[]]);
    error.mockRestore();
    log.mockRestore();
  });

  it('a contended purge is accused once, where it was refused - not again by the run', async () => {
    purge.mockImplementation(async (_u: string, d: string) => {
      if (d === 'd-fails') throw new SeatLockBusy('g-1');
      return { purge: { groupsCleaned: 1, queuedMessagesDeleted: 0 }, owed: { id: `o-${d}` } };
    });
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    await run();

    expect(error).not.toHaveBeenCalled();
    // Not accused again, but said with the DEVICE, which the refusal's accusation names by group.
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('device=u1:d-fails contended (group=g-1)')
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining('1 rolled back'));
    error.mockRestore();
    log.mockRestore();
  });

  it('walks every owed row even when nothing is stale - the walk a failed ban relies on', async () => {
    keyPackageRepo.find.mockResolvedValue([]);

    await run();

    expect(purge).not.toHaveBeenCalled();
    expect(drain.mock.calls).toEqual([[]]);
  });

  it('walks even when the purge half throws, and the purge failure still surfaces', async () => {
    keyPackageRepo.find.mockRejectedValue(new Error('db down'));

    await expect(run()).rejects.toThrow('db down');
    expect(drain).toHaveBeenCalledTimes(1);
  });

  it('when both halves throw, the purge error is logged before the walk error replaces it', async () => {
    keyPackageRepo.find.mockRejectedValue(new Error('db down'));
    drain.mockRejectedValue(new Error('redis down'));
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(run()).rejects.toThrow('redis down');
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("the purge's error: Error: db down")
    );
    error.mockRestore();
  });
});
