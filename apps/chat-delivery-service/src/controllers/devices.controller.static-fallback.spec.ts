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

/**
 * THE SERVER PROMISES REUSE, AND THIS IS WHERE IT MAKES THE PROMISE.
 *
 * Once a device's one-time pool is empty, `resolveKeyPackagePayloadForDevice` returns the static
 * `key_package` row - the same bytes, to every caller, until the device reconnects and replaces it.
 * That is deliberate: without it a device whose pool ran dry could never be added to a group again.
 *
 * MLS makes the opposite promise about an ordinary KeyPackage: `into_group` deletes its private
 * bundle at the first Welcome built on it. The two promises are only compatible because the client
 * mints this row with the `last_resort` extension (`mintKeyPackages`, and
 * `frontend/mls-core/tests/last_resort_key_package.rs` for what happens when it does not). These
 * tests pin the server half so the pair cannot drift apart silently: if this endpoint ever starts
 * consuming the static row, the client's last-resort marking becomes pointless, and if it keeps
 * serving it, the marking is load-bearing.
 *
 * Measured cost of the mismatch, Mi 9T, 2026-09-06: ten groups re-added in one burst, one join, and
 * nineteen `NoMatchingKeyPackage` refusals with no exit until the next connection.
 */
describe('DevicesController - the static KeyPackage row once the pool is empty', () => {
  let controller: DevicesController;
  let keyPackageRepo: { findOne: jest.Mock; find: jest.Mock };
  /** The usable one-time packages a peek COUNTS (never takes) once a static row elapsed. */
  let usableOneTime: number;
  let oneTimeRepo: { createQueryBuilder: jest.Mock };
  let warn: jest.SpyInstance;

  /** A pool that is empty: the locked SELECT finds nothing, so nothing is deleted. */
  const emptyPool = stubPool(null);

  beforeEach(async () => {
    emptyPool.transaction.mockClear();
    emptyPool.delete.mockClear();
    usableOneTime = 0;
    oneTimeRepo = {
      createQueryBuilder: jest.fn(() => stubQueryBuilder({ getCount: usableOneTime })),
    };
    keyPackageRepo = {
      findOne: jest.fn().mockResolvedValue({
        userId: 'u1',
        deviceId: 'd1',
        keyPackage: 'THE-STATIC-ROW',
        deviceName: 'Mi 9T',
        // `createdAt` is a `@CreateDateColumn`, so every real row carries one and
        // `lastResortDeadline` reads it to judge a row no client has ever dated. A stub without it
        // is a row that cannot exist; these cases are about a LIVE fallback, so the date is today.
        createdAt: new Date(),
      }),
      find: jest.fn().mockResolvedValue([]),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [DevicesController],
      providers: [
        { provide: getRepositoryToken(KeyPackage), useValue: keyPackageRepo },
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
        { provide: DataSource, useValue: emptyPool },
        { provide: MessagingService, useValue: {} },
        { provide: DeviceSignatureKeysService, useValue: { record: jest.fn() } },
      ],
    })
      .overrideGuard(HeaderAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get(DevicesController);
    warn = jest.spyOn(controller['logger'], 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => warn.mockRestore());

  it('serves the SAME row to every caller, which is what the client must survive', async () => {
    const first = await controller.getDeviceKeyPackage('u1', 'd1');
    const second = await controller.getDeviceKeyPackage('u1', 'd1');
    const third = await controller.getDeviceKeyPackage('u1', 'd1');

    expect(first.keyPackage).toBe('THE-STATIC-ROW');
    expect(second.keyPackage).toBe('THE-STATIC-ROW');
    expect(third.keyPackage).toBe('THE-STATIC-ROW');
  });

  it('says the pool is empty, because nothing else can see that from outside', async () => {
    await controller.getDeviceKeyPackage('u1', 'd1');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('one-time pool EMPTY'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('u1/d1'));
  });

  // ONE LINE PER EMPTY EPISODE (176 serves of one device in one night were 176 lines, 2026-11-06).
  it('says an empty pool once per episode, then at each power of ten of its serves', async () => {
    for (let i = 0; i < 12; i++) await controller.getDeviceKeyPackage('u1', 'd1');

    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('serve #1 ');
    expect(lines[1]).toContain('serve #10 ');
  });

  it('counts each device on its own', async () => {
    await controller.getDeviceKeyPackage('u1', 'd1');
    await controller.getDeviceKeyPackage('u1', 'd1');
    keyPackageRepo.findOne.mockResolvedValue({
      userId: 'u1',
      deviceId: 'd2',
      keyPackage: 'OTHER-STATIC',
      createdAt: new Date(),
    });
    await controller.getDeviceKeyPackage('u1', 'd2');

    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[1][0])).toContain('u1/d2');
  });

  it('reports a NEW episode afresh once a claim found a package in between', async () => {
    await controller.getDeviceKeyPackage('u1', 'd1');
    await controller.getDeviceKeyPackage('u1', 'd1');
    emptyPool.transaction.mockImplementationOnce(async () => ({ id: 'o1', keyPackage: 'OTKP' }));
    const refilled = await controller.getDeviceKeyPackage('u1', 'd1');
    await controller.getDeviceKeyPackage('u1', 'd1');

    expect(refilled.keyPackage).toBe('OTKP');
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('serve #1 ');
  });

  // A READ IS NOT A CLAIM: production 2026-11-06, a device asking whether it was published before
  // every recovery join drained its own pool on the retry cadence.
  it('a peek answers the static row and claims nothing from the pool', async () => {
    const answer = await controller.getDeviceKeyPackage('u1', 'd1', '1');

    expect(answer.keyPackage).toBe('THE-STATIC-ROW');
    expect(emptyPool.transaction).not.toHaveBeenCalled();
    expect(emptyPool.delete).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('a peek of an unregistered device is the same 404, reason included', async () => {
    keyPackageRepo.findOne.mockResolvedValue(null);

    await expect(controller.getDeviceKeyPackage('u1', 'd1', '1')).rejects.toMatchObject({
      response: { reason: 'unregistered' },
    });
    expect(emptyPool.transaction).not.toHaveBeenCalled();
  });

  describe('a peek of a device whose static row elapsed refuses exactly when a claim would', () => {
    beforeEach(() => {
      keyPackageRepo.findOne.mockResolvedValue({
        userId: 'u1',
        deviceId: 'd1',
        keyPackage: 'THE-STATIC-ROW',
        // A reported date in the past: `lastResortDeadline` answers `reported`, whatever `createdAt`.
        notAfter: new Date(Date.now() - 60_000),
        createdAt: new Date(),
      });
    });

    // A claim serves a fresh one-time package here, so the roster must list the device - left out,
    // the device panel could neither show nor revoke it.
    it('is published while a usable one-time package is left, and none is claimed', async () => {
      usableOneTime = 3;

      const answer = await controller.getDeviceKeyPackage('u1', 'd1', '1');

      expect(answer.keyPackage).toBe('THE-STATIC-ROW');
      expect(oneTimeRepo.createQueryBuilder).toHaveBeenCalledTimes(1);
      expect(emptyPool.transaction).not.toHaveBeenCalled();
      expect(emptyPool.delete).not.toHaveBeenCalled();
    });

    it('is `expired` once the pool holds nothing usable either, as a claim answers', async () => {
      usableOneTime = 0;

      await expect(controller.getDeviceKeyPackage('u1', 'd1', '1')).rejects.toMatchObject({
        response: { reason: 'expired' },
      });
      expect(emptyPool.transaction).not.toHaveBeenCalled();
    });
  });

  it('a peek of a live static row counts nothing at all', async () => {
    await controller.getDeviceKeyPackage('u1', 'd1', '1');
    expect(oneTimeRepo.createQueryBuilder).not.toHaveBeenCalled();
  });

  it('any other value of the query still claims, as every client before it did', async () => {
    await controller.getDeviceKeyPackage('u1', 'd1', 'yes');
    expect(emptyPool.transaction).toHaveBeenCalledTimes(1);
  });

  describe('the account list', () => {
    const rows = [
      { userId: 'u1', deviceId: 'd1', keyPackage: 'STATIC-1', createdAt: new Date() },
      { userId: 'u1', deviceId: 'd2', keyPackage: 'STATIC-2', createdAt: new Date() },
      { userId: 'u1', deviceId: 'd3', keyPackage: 'STATIC-3', createdAt: new Date() },
    ];
    beforeEach(() => {
      keyPackageRepo.find.mockResolvedValue(rows);
      keyPackageRepo.findOne.mockImplementation(
        async ({ where }: { where: { deviceId: string } }) =>
          rows.find((r) => r.deviceId === where.deviceId) ?? null
      );
    });

    // Production 2026-11-06: an adder's list read claimed one package from EACH of four devices to
    // use one, and the settings poll and the device panel read the same list for a count and names.
    it('a peek lists every device on its static row and claims nothing from any pool', async () => {
      const listed = await controller.getUserDevices('u1', '1');

      expect(listed.map((d) => d.deviceId)).toEqual(['d1', 'd2', 'd3']);
      expect(listed.map((d) => d.keyPackage)).toEqual(['STATIC-1', 'STATIC-2', 'STATIC-3']);
      expect(emptyPool.transaction).not.toHaveBeenCalled();
      expect(emptyPool.delete).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it('a peek lists a device whose static row elapsed while it still holds usable one-time packages', async () => {
      rows[1] = { ...rows[1], createdAt: new Date(0) };
      usableOneTime = 2;
      try {
        const listed = await controller.getUserDevices('u1', '1');
        expect(listed.map((d) => d.deviceId)).toEqual(['d1', 'd2', 'd3']);
        expect(emptyPool.delete).not.toHaveBeenCalled();

        usableOneTime = 0;
        const without = await controller.getUserDevices('u1', '1');
        expect(without.map((d) => d.deviceId)).toEqual(['d1', 'd3']);
      } finally {
        rows[1] = { ...rows[1], createdAt: new Date() };
      }
    });

    it('without the query it still claims one package per device, for the adder that uses them', async () => {
      await controller.getUserDevices('u1');
      expect(emptyPool.transaction).toHaveBeenCalledTimes(3);
    });
  });
});
