/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, NotFoundException } from '@nestjs/common';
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

/**
 * A 400 accuses the CALLER of sending something malformed. Two answers in this controller meant
 * "the row is not there" and said 400 anyway - the key-package lookup against its OWN docblock,
 * which promises "only revoked / missing devices 404".
 *
 * The reason it matters is 60 lines above the first of them: the per-user device cap is a 400
 * carrying `DEVICE_LIMIT_REACHED`, and its comment states that a 400 there is TERMINAL while every
 * 5xx is retryable - a client must be able to tell those apart WITHOUT reading prose. Every extra
 * meaning crowded into 400 makes that classification thinner. "Absent" has its own code; it should
 * use it.
 *
 * These cases pin the status, not the sentence. The malformed-body case is here on purpose: it is
 * the control that proves the swap moved the two answers that were wrong and left the one that was
 * right alone.
 */
describe('DevicesController - a missing row is 404, a malformed request stays 400', () => {
  let controller: DevicesController;
  let revokedDeviceRepo: { findOne: jest.Mock };
  let keyPackageRepo: { findOne: jest.Mock; save: jest.Mock; createQueryBuilder: jest.Mock };
  /** The metadata `UPDATE ... RETURNING`: what it set, where, and the rows it answers. */
  let update: { set: jest.Mock; where: jest.Mock; returned: unknown[] };

  beforeEach(async () => {
    revokedDeviceRepo = { findOne: jest.fn().mockResolvedValue(null) };
    update = { set: jest.fn(), where: jest.fn(), returned: [] };
    const builder = {
      update: jest.fn(() => builder),
      set: jest.fn((patch: unknown) => (update.set(patch), builder)),
      where: jest.fn((sql: string, params: unknown) => (update.where(sql, params), builder)),
      returning: jest.fn(() => builder),
      execute: jest.fn(async () => ({ raw: update.returned, affected: update.returned.length })),
    };
    keyPackageRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      save: jest.fn(),
      createQueryBuilder: jest.fn(() => builder),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [DevicesController],
      providers: [
        { provide: getRepositoryToken(KeyPackage), useValue: keyPackageRepo },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: {} },
        { provide: getRepositoryToken(GroupMember), useValue: {} },
        { provide: getRepositoryToken(Group), useValue: {} },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: {} },
        {
          provide: getRepositoryToken(PushToken),
          useValue: { existsBy: jest.fn(async () => true) },
        },
        { provide: getRepositoryToken(RevokedDevice), useValue: revokedDeviceRepo },
        { provide: 'REDIS_CLIENT', useValue: {} },
        // No transaction is reachable in these cases: the resolver returns before the OTKP pop.
        { provide: DataSource, useValue: {} },
        { provide: MessagingService, useValue: {} },
        { provide: DeviceSignatureKeysService, useValue: { record: jest.fn() } },
      ],
    })
      .overrideGuard(HeaderAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get(DevicesController);
  });

  it('answers 404 when the device never registered a key package', async () => {
    await expect(controller.getDeviceKeyPackage('u1', 'd1')).rejects.toBeInstanceOf(
      NotFoundException
    );
    await expect(controller.getDeviceKeyPackage('u1', 'd1')).rejects.toMatchObject({ status: 404 });
  });

  /**
   * The docblock promises 404 for revoked devices too, and the resolver collapses both cases into
   * one null - so both have to be asserted, or the promise is only half kept.
   */
  it('answers 404 when the device is revoked', async () => {
    revokedDeviceRepo.findOne.mockResolvedValue({ id: 'r1', userId: 'u1', deviceId: 'd1' });

    await expect(controller.getDeviceKeyPackage('u1', 'd1')).rejects.toBeInstanceOf(
      NotFoundException
    );
    // The revocation short-circuits: the key package table is never consulted.
    expect(keyPackageRepo.findOne).not.toHaveBeenCalled();
  });

  it('answers 404 when metadata is set on a device that is not there', async () => {
    await expect(
      controller.updateDeviceMetadata('u1', 'd1', { deviceName: 'Mi 9T' }, 'u1')
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(keyPackageRepo.save).not.toHaveBeenCalled();
  });

  /**
   * ONE `UPDATE ... WHERE`, NEVER A READ THEN A `save` (fifth review of #4486): a `save` of a row
   * read before a PIN reset, a ban or an erasure purged it inserted it again - a key package for a
   * purged device. The update touches the row the WHERE finds when it runs, or none (404).
   */
  it('writes metadata in one UPDATE on the device pair, never a read then a save', async () => {
    update.returned = [{ deviceName: 'Mi 9T', deviceOs: 'android', deviceAppVersion: null }];
    await expect(
      controller.updateDeviceMetadata('u1', 'd1', { deviceName: 'Mi 9T' }, 'u1')
    ).resolves.toEqual({
      status: 'updated',
      deviceName: 'Mi 9T',
      deviceOs: 'android',
      deviceAppVersion: null,
    });
    expect(update.set).toHaveBeenCalledWith({ deviceName: 'Mi 9T' });
    expect(update.where).toHaveBeenCalledWith('"userId" = :userId AND "deviceId" = :deviceId', {
      userId: 'u1',
      deviceId: 'd1',
    });
    expect(keyPackageRepo.findOne).not.toHaveBeenCalled();
    expect(keyPackageRepo.save).not.toHaveBeenCalled();
  });

  /**
   * The control. An empty metadata body IS the caller's fault, and it must keep its 400 - otherwise
   * the swap above would have traded one wrong status for another.
   */
  it('keeps 400 for a metadata request with no field to write', async () => {
    await expect(controller.updateDeviceMetadata('u1', 'd1', {}, 'u1')).rejects.toBeInstanceOf(
      BadRequestException
    );
    // It refuses on the body alone, before it ever touches the row.
    expect(keyPackageRepo.createQueryBuilder).not.toHaveBeenCalled();
  });
  /**
   * A state that changes between two unlocks is sent on this route (2026-11-21), so the daily count
   * does not read a stale one: it is written WITHOUT touching the rest of the row.
   */
  it('stores a changed notification state on the device row, and only that', async () => {
    update.returned = [{ deviceName: 'Mi 9T', deviceOs: null, deviceAppVersion: null }];
    await controller.updateDeviceMetadata(
      'u1',
      'd1',
      {
        notificationState: {
          permission: 'granted',
          enabled: true,
          channels: { messages: 'none', posts: 'high' },
        },
      },
      'u1'
    );
    // Only those two columns: the device name the row holds is not in the statement.
    expect(update.set).toHaveBeenCalledWith({
      notificationState: 'channel-off',
      notificationChannels: 'messages=none posts=high',
    });
  });

  it('refuses a stated notification state it cannot read, with a 400', async () => {
    await expect(
      controller.updateDeviceMetadata(
        'u1',
        'd1',
        { notificationState: { permission: 'maybe' } },
        'u1'
      )
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(keyPackageRepo.createQueryBuilder).not.toHaveBeenCalled();
  });
});
