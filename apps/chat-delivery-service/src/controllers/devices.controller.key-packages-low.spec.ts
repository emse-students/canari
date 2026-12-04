/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DevicesController } from './devices.controller';
import { KeyPackage } from '../entities/key-package.entity';
import { OneTimeKeyPackage } from '../entities/one-time-key-package.entity';
import { GroupMember } from '../entities/group-member.entity';
import { Group } from '../entities/group.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { PushToken } from '../entities/push-token.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { MessagingService } from '../services/messaging.service';
import { DeviceSignatureKeysService } from '../services/device-signature-keys.service';
import { stubPool, stubQueryBuilder } from '../testing/queryBuilder';
import {
  KEY_PACKAGES_LOW_CLIENT_FLOOR,
  KEY_PACKAGES_LOW_WATERMARK,
  poolIsLow,
  routesKeyPackagesLow,
} from '../utils/key-packages-low';

/**
 * A CLAIM THAT LEAVES A POOL LOW TELLS ITS DEVICE (2026-12-03).
 *
 * A client refilled its one-time pool only when its socket opened, so a device connected through
 * more than fifty joins was served its static last-resort row until it reconnected. The claim is the
 * one place that knows the count the moment it changes, so it sends `key_packages_low` to the device
 * - only to a build that routes it, and never at the cost of the claim's answer.
 */
/** Lets the fire-and-forget signal the claim started run to its end. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('DevicesController - a claim tells a device its pool is low', () => {
  let controller: DevicesController;
  let notify: jest.Mock;
  let usable: number;
  let oneTimeRepo: { createQueryBuilder: jest.Mock };
  let row: Record<string, unknown>;
  let pool: ReturnType<typeof stubPool>;

  const build = async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [DevicesController],
      providers: [
        {
          provide: getRepositoryToken(KeyPackage),
          useValue: { findOne: jest.fn(async () => row), find: jest.fn(async () => []) },
        },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: oneTimeRepo },
        { provide: getRepositoryToken(GroupMember), useValue: { find: jest.fn(() => []) } },
        { provide: getRepositoryToken(Group), useValue: { find: jest.fn(() => []) } },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: {} },
        {
          provide: getRepositoryToken(PushToken),
          useValue: { existsBy: jest.fn(async () => true) },
        },
        {
          provide: getRepositoryToken(RevokedDevice),
          useValue: { findOne: jest.fn().mockResolvedValue(null), find: jest.fn(() => []) },
        },
        { provide: 'REDIS_CLIENT', useValue: {} },
        { provide: DataSource, useValue: pool },
        { provide: MessagingService, useValue: { notifyKeyPackagesLow: notify } },
        { provide: DeviceSignatureKeysService, useValue: { record: jest.fn() } },
      ],
    })
      .overrideGuard(HeaderAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(DevicesController);
    jest.spyOn(controller['logger'], 'warn').mockImplementation(() => undefined);
    jest.spyOn(controller['logger'], 'error').mockImplementation(() => undefined);
  };

  beforeEach(async () => {
    notify = jest.fn(async () => true);
    usable = 10;
    oneTimeRepo = { createQueryBuilder: jest.fn(() => stubQueryBuilder({ getCount: usable })) };
    row = {
      userId: 'u1',
      deviceId: 'd1',
      keyPackage: 'THE-STATIC-ROW',
      deviceAppVersion: KEY_PACKAGES_LOW_CLIENT_FLOOR,
      createdAt: new Date(),
    };
    pool = stubPool({ id: 'otkp-1', keyPackage: 'ONE-TIME' });
    await build();
  });

  it('tells a device whose claim left fewer than the watermark, with the count', async () => {
    const answer = await controller.getDeviceKeyPackage('u1', 'd1');
    await settle();
    await settle();

    expect(answer.keyPackage).toBe('ONE-TIME');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith('u1', 'd1', 10);
  });

  it('says nothing while the pool still holds the watermark', async () => {
    usable = KEY_PACKAGES_LOW_WATERMARK;
    await controller.getDeviceKeyPackage('u1', 'd1');
    await settle();
    expect(notify).not.toHaveBeenCalled();
  });

  it('tells a device whose pool was EMPTY and was served its static row', async () => {
    pool = stubPool(null);
    usable = 0;
    await build();

    const answer = await controller.getDeviceKeyPackage('u1', 'd1');
    await settle();
    await settle();

    expect(answer.keyPackage).toBe('THE-STATIC-ROW');
    expect(notify).toHaveBeenCalledWith('u1', 'd1', 0);
  });

  it('never tells a build that cannot route the frame, and does not even count for it', async () => {
    row.deviceAppVersion = '1.8.6';
    await controller.getDeviceKeyPackage('u1', 'd1');
    await settle();
    row.deviceAppVersion = null;
    await controller.getDeviceKeyPackage('u1', 'd1');
    await settle();

    expect(notify).not.toHaveBeenCalled();
    expect(oneTimeRepo.createQueryBuilder).not.toHaveBeenCalled();
  });

  it('a peek reads, so it tells nobody', async () => {
    await controller.getDeviceKeyPackage('u1', 'd1', '1');
    await settle();
    expect(notify).not.toHaveBeenCalled();
  });

  it('the claim answers without waiting for the signal', async () => {
    notify.mockImplementation(() => new Promise(() => undefined));
    const answer = await controller.getDeviceKeyPackage('u1', 'd1');
    await settle();
    expect(answer.keyPackage).toBe('ONE-TIME');
  });

  it('a signal that fails never fails the claim', async () => {
    notify.mockRejectedValue(new Error('redis down'));
    const answer = await controller.getDeviceKeyPackage('u1', 'd1');
    await settle();
    await settle();
    expect(answer.keyPackage).toBe('ONE-TIME');
  });
});

describe('key-packages-low rules', () => {
  it('routes from the floor, a pre-release of it included, and fails closed on an unknown build', () => {
    expect(routesKeyPackagesLow('1.8.7')).toBe(true);
    expect(routesKeyPackagesLow('1.8.7-alpha.1')).toBe(true);
    expect(routesKeyPackagesLow('1.9.0')).toBe(true);
    expect(routesKeyPackagesLow('1.8.6')).toBe(false);
    expect(routesKeyPackagesLow(undefined)).toBe(false);
    expect(routesKeyPackagesLow('garbage')).toBe(false);
  });

  it('is low strictly below half the pool a client refills to', () => {
    expect(KEY_PACKAGES_LOW_WATERMARK).toBe(25);
    expect(poolIsLow(24)).toBe(true);
    expect(poolIsLow(25)).toBe(false);
  });
});
