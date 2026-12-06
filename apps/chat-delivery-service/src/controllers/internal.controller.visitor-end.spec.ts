/// <reference types="jest" />

import { ConflictException, ForbiddenException } from '@nestjs/common';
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
import { PinVerifier } from '../entities/pin-verifier.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { GroupInvite } from '../entities/group-invite.entity';
import { GroupMembershipInterval } from '../entities/group-membership-interval.entity';
import { MessagingService, SeatLockBusy } from '../services/messaging.service';
import { RefusalCode } from '../utils/refusal-codes';

/**
 * The server half of "a sign-out ends the device's push registration": when core-service ends a
 * session, the push token row THAT session registered - its destination and its push secret - goes,
 * and a row a newer session of the same device wrote stays.
 */
/**
 * A passing-computer session's end retires its device (owner decision of 2026-12-03,
 * docs/wiki/visitor-sign-in.md): core-service's outbox calls this route, and it runs THE SAME sequence
 * as an owner's device delete - purge, ban, signal - with the cause `retired`.
 */
describe('InternalController - a passing-computer session ends its device', () => {
  const SECRET = 'internal-secret-for-tests';

  let controller: InternalController;
  let messaging: {
    purgeDeviceFootprintRows: jest.Mock;
    dropUnseatedRoutes: jest.Mock;
    notifyDeviceRevoked: jest.Mock;
  };
  let revokedQuery: jest.Mock;
  let previousSecret: string | undefined;

  beforeEach(async () => {
    previousSecret = process.env.INTERNAL_SECRET;
    process.env.INTERNAL_SECRET = SECRET;
    messaging = {
      purgeDeviceFootprintRows: jest.fn().mockResolvedValue({
        groupsCleaned: 3,
        keyPackagesDeleted: 1,
        oneTimeKeyPackagesDeleted: 50,
        queuedMessagesDeleted: 120,
        keyGroupsRecorded: 2,
      }),
      dropUnseatedRoutes: jest.fn().mockResolvedValue(3),
      notifyDeviceRevoked: jest.fn().mockResolvedValue(false),
    };
    revokedQuery = jest.fn().mockResolvedValue([{ reason: 'retired' }]);

    const module: TestingModule = await Test.createTestingModule({
      controllers: [InternalController],
      providers: [
        { provide: getRepositoryToken(PushToken), useValue: {} },
        { provide: getRepositoryToken(KeyPackage), useValue: {} },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: {} },
        { provide: getRepositoryToken(Group), useValue: {} },
        { provide: getRepositoryToken(GroupMember), useValue: {} },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: {} },
        { provide: getRepositoryToken(QueuedMessage), useValue: {} },
        { provide: getRepositoryToken(PinVerifier), useValue: {} },
        {
          provide: getRepositoryToken(RevokedDevice),
          useValue: { manager: { query: revokedQuery } },
        },
        { provide: getRepositoryToken(GroupInvite), useValue: {} },
        { provide: getRepositoryToken(GroupMembershipInterval), useValue: {} },
        { provide: 'REDIS_CLIENT', useValue: {} },
        { provide: MessagingService, useValue: messaging },
      ],
    }).compile();

    controller = module.get(InternalController);
    jest.spyOn(controller['logger'], 'log').mockImplementation(() => undefined);
    Object.defineProperty(controller, 'secret', { value: SECRET, writable: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (previousSecret === undefined) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = previousSecret;
  });

  it('purges the rows recording the key groups, bans the id as retired, drops the routes, then signals - in that order', async () => {
    const order: string[] = [];
    messaging.purgeDeviceFootprintRows.mockImplementation(async () => {
      order.push('purge');
      return {
        groupsCleaned: 3,
        keyPackagesDeleted: 1,
        oneTimeKeyPackagesDeleted: 50,
        queuedMessagesDeleted: 120,
        keyGroupsRecorded: 2,
      };
    });
    messaging.dropUnseatedRoutes.mockImplementation(async () => {
      order.push('routes');
      return 3;
    });
    revokedQuery.mockImplementation(async () => {
      order.push('ban');
      return [{ reason: 'retired' }];
    });
    messaging.notifyDeviceRevoked.mockImplementation(async () => {
      order.push('signal');
      return true;
    });

    await expect(controller.endVisitorDevice(SECRET, 'user-1', 'web-visitor-1')).resolves.toEqual({
      status: 'device_retired',
      groupsCleaned: 3,
      queuedMessagesDeleted: 120,
    });

    expect(order).toEqual(['purge', 'ban', 'routes', 'signal']);
    expect(messaging.purgeDeviceFootprintRows).toHaveBeenCalledWith('user-1', 'web-visitor-1', {
      recordKeyGroupsHeld: true,
    });
    // Found off Redis, not off the rows just deleted: a call asked again still finds them.
    expect(messaging.dropUnseatedRoutes).toHaveBeenCalledWith('user-1', 'web-visitor-1');
    const [sql, params] = revokedQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('INSERT INTO revoked_device');
    expect(params.slice(1, 3)).toEqual(['user-1', 'web-visitor-1']);
    expect(params[4]).toBe('retired');
  });

  it('a purge that met a concurrent seat change answers 409 DEVICE_PURGE_CONTENDED, bans nothing - the outbox retries it', async () => {
    messaging.purgeDeviceFootprintRows.mockRejectedValue(new SeatLockBusy('g-1'));
    const refused = controller.endVisitorDevice(SECRET, 'user-1', 'web-visitor-1');

    await expect(refused).rejects.toBeInstanceOf(ConflictException);
    await expect(refused).rejects.toMatchObject({
      response: { code: RefusalCode.DEVICE_PURGE_CONTENDED },
    });
    expect(revokedQuery).not.toHaveBeenCalled();
    expect(messaging.notifyDeviceRevoked).not.toHaveBeenCalled();
  });

  it('a route drop that fails comes AFTER the ban: the device is banned, told, and the failure answered', async () => {
    messaging.dropUnseatedRoutes.mockRejectedValue(new Error('redis down'));

    await expect(controller.endVisitorDevice(SECRET, 'user-1', 'web-visitor-1')).rejects.toThrow(
      'redis down'
    );
    expect(revokedQuery).toHaveBeenCalledTimes(1);
    // Banned whatever Redis did, so its live socket is told before the failure is thrown.
    expect(messaging.notifyDeviceRevoked).toHaveBeenCalledWith('user-1', 'web-visitor-1');
  });

  it('asked again after a failed route drop, it drops the routes again - and bans nothing new', async () => {
    messaging.dropUnseatedRoutes.mockRejectedValueOnce(new Error('redis down'));
    await expect(controller.endVisitorDevice(SECRET, 'user-1', 'web-visitor-1')).rejects.toThrow(
      'redis down'
    );
    // The rows are gone: the retry's purge finds nothing, yet the drop still runs - off Redis.
    messaging.purgeDeviceFootprintRows.mockResolvedValue({
      groupsCleaned: 0,
      keyPackagesDeleted: 0,
      oneTimeKeyPackagesDeleted: 0,
      queuedMessagesDeleted: 0,
      keyGroupsRecorded: 0,
    });
    await expect(controller.endVisitorDevice(SECRET, 'user-1', 'web-visitor-1')).resolves.toEqual({
      status: 'device_retired',
      groupsCleaned: 0,
      queuedMessagesDeleted: 0,
    });
    expect(messaging.dropUnseatedRoutes.mock.calls).toEqual([
      ['user-1', 'web-visitor-1'],
      ['user-1', 'web-visitor-1'],
    ]);
  });

  it('refuses a caller without the internal secret, and touches nothing', async () => {
    await expect(controller.endVisitorDevice('wrong', 'user-1', 'web-visitor-1')).rejects.toThrow(
      ForbiddenException
    );
    expect(messaging.purgeDeviceFootprintRows).not.toHaveBeenCalled();
    expect(revokedQuery).not.toHaveBeenCalled();
  });
});
