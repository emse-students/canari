/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { MessagingService, SeatLockBusy } from './messaging.service';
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
 * A DEVICE THAT IS DELETED, REVOKED OR COLLECTED LEAVES EVERY GROUP WITH ITS QUEUE, IN ONE
 * TRANSACTION (`purgeDeviceRows`): its key packages first, then its device rows and everything
 * queued for it - Welcomes included - then its one-time prekeys and push tokens, so no Welcome
 * outlives the membership it was for. THE LOCKS COME FIRST, in the one order of
 * `utils/seat-eviction.ts`: every seat lock sorted, then the key packages, then the deletes. Its
 * routes go after the commit, each under the group's seat lock against a re-read
 * (`dropDeviceRoutes`): a seat written since keeps its route.
 */
describe('MessagingService - purgeDeviceFootprint', () => {
  let service: MessagingService;
  let txDeletes: Array<{ entity: unknown; where: unknown }>;
  /** Every statement the row transaction ran, in order: a recording INSERT, then the deletes. */
  let txSteps: string[];
  /** Every lock taken, in order: `seat:<group>` (awaited), `try:<group>`, `key packages`. */
  let seatLocks: string[];
  /** What the group read returns, call by call: the second read is the one after the key lock. */
  let groupReads: string[][];
  /** Whether a tried seat lock is free. */
  let tryLockFree: boolean;
  /** The active seats a route drop's re-read finds: `group:user:device`. */
  let activeSeats: Set<string>;
  const transaction = jest.fn();
  const repo = () => ({
    find: jest.fn().mockResolvedValue([]),
    delete: jest.fn().mockResolvedValue({ affected: 0 }),
  });
  let deviceGroupRepo: ReturnType<typeof repo> & {
    manager: { transaction: jest.Mock };
  };
  let queuedRepo: ReturnType<typeof repo>;
  const redis = { srem: jest.fn().mockResolvedValue(1) };

  beforeEach(async () => {
    jest.clearAllMocks();
    txDeletes = [];
    txSteps = [];
    seatLocks = [];
    activeSeats = new Set();
    groupReads = [];
    tryLockFree = true;
    transaction.mockImplementation((cb: (m: unknown) => Promise<unknown>) =>
      cb({
        query: (sql: string, params: unknown[]) => {
          if (sql.includes('pg_try_advisory_xact_lock')) {
            seatLocks.push(`try:${String(params[0])}`);
            return Promise.resolve([{ taken: tryLockFree }]);
          }
          if (sql.includes('pg_advisory_xact_lock')) {
            seatLocks.push(String(params[0]));
            return Promise.resolve([]);
          }
          if (sql.includes('FOR UPDATE')) {
            seatLocks.push('key packages');
            return Promise.resolve([]);
          }
          if (sql.trim().startsWith('SELECT "groupId"')) {
            const groups = groupReads.shift() ?? ['g-1', 'g-2'];
            return Promise.resolve(groups.map((groupId) => ({ groupId })));
          }
          txSteps.push(sql.trim().split(/\s+/).slice(0, 3).join(' '));
          // The two key groups of the device's three groups.
          return Promise.resolve([{ groupId: 'kg-1' }, { groupId: 'kg-2' }]);
        },
        getRepository: (entity: unknown) => ({
          delete: (where: unknown) => {
            txDeletes.push({ entity, where });
            txSteps.push(`DELETE ${(entity as { name: string }).name}`);
            return Promise.resolve({ affected: entity === QueuedMessage ? 4 : 2 });
          },
          find: () => Promise.resolve([{ groupId: 'g-1' }, { groupId: 'g-2' }]),
          findOne: ({ where }: { where: { groupId: string; userId: string; deviceId: string } }) =>
            Promise.resolve(
              activeSeats.has(`${where.groupId}:${where.userId}:${where.deviceId}`)
                ? { deviceId: where.deviceId }
                : null
            ),
        }),
      })
    );
    deviceGroupRepo = { ...repo(), manager: { transaction } };
    queuedRepo = repo();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MessagingService,
        { provide: getRepositoryToken(QueuedMessage), useValue: queuedRepo },
        { provide: getRepositoryToken(GroupMember), useValue: repo() },
        { provide: getRepositoryToken(Group), useValue: repo() },
        { provide: getRepositoryToken(KeyPackage), useValue: repo() },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: repo() },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: deviceGroupRepo },
        { provide: getRepositoryToken(PushToken), useValue: repo() },
        { provide: getRepositoryToken(MlsCommitLog), useValue: repo() },
        { provide: getRepositoryToken(MlsGroupInfo), useValue: repo() },
        { provide: getRepositoryToken(RevokedDevice), useValue: repo() },
        { provide: 'REDIS_CLIENT', useValue: redis },
      ],
    }).compile();
    service = module.get(MessagingService);
  });

  it('takes every seat lock, sorted, then the key packages, before it deletes anything', async () => {
    groupReads = [
      ['g-a', 'g-b'],
      ['g-a', 'g-b'],
    ];
    await service.purgeDeviceFootprint('bob', 'b1');

    expect(seatLocks.slice(0, 3)).toEqual(['seat:g-a', 'seat:g-b', 'key packages']);
    expect(txSteps[0]).toBe('DELETE KeyPackage');
  });

  it('a seat admitted during the purge whose lock is busy rolls the purge back - nothing deleted', async () => {
    groupReads = [['g-a'], ['g-a', 'g-new']];
    tryLockFree = false;
    const refused = service.purgeDeviceFootprint('bob', 'b1');
    await expect(refused).rejects.toBeInstanceOf(SeatLockBusy);
    // An answer wherever it surfaces: 409, typed, nothing done, retryable as is.
    await expect(refused).rejects.toMatchObject({
      status: 409,
      response: { code: 'DEVICE_PURGE_CONTENDED' },
    });

    expect(seatLocks).toEqual(['seat:g-a', 'key packages', 'try:seat:g-new']);
    expect(txDeletes).toEqual([]);
    expect(redis.srem).not.toHaveBeenCalled();
  });

  it('a seat admitted during the purge whose lock is free is locked and purged with the rest', async () => {
    groupReads = [['g-a'], ['g-a', 'g-new']];
    await service.purgeDeviceFootprint('bob', 'b1');

    expect(seatLocks.slice(0, 3)).toEqual(['seat:g-a', 'key packages', 'try:seat:g-new']);
    expect(txSteps[0]).toBe('DELETE KeyPackage');
  });

  it('deletes every row of the device in one transaction, its key packages first', async () => {
    const purged = await service.purgeDeviceFootprint('bob', 'b1');

    expect(txDeletes).toEqual([
      { entity: KeyPackage, where: { userId: 'bob', deviceId: 'b1' } },
      { entity: QueuedMessage, where: { recipientId: 'bob', deviceId: 'b1' } },
      { entity: DeviceGroupMembership, where: { userId: 'bob', deviceId: 'b1' } },
      { entity: OneTimeKeyPackage, where: { userId: 'bob', deviceId: 'b1' } },
      { entity: PushToken, where: { userId: 'bob', deviceId: 'b1' } },
    ]);
    // Never outside it, where a failure in between would leave one without the other.
    expect(deviceGroupRepo.delete).not.toHaveBeenCalled();
    expect(queuedRepo.delete).not.toHaveBeenCalled();
    expect(purged).toMatchObject({ groupsCleaned: 2, queuedMessagesDeleted: 4 });
  });

  it('drops each route after the commit, under the group seat lock', async () => {
    await service.purgeDeviceFootprint('bob', 'b1');

    // One transaction for the rows, then one per group for its route.
    expect(transaction).toHaveBeenCalledTimes(3);
    // The rows' transaction locked g-1 and g-2; each route drop then takes its group's lock again.
    expect(seatLocks.slice(-2)).toEqual(['seat:g-1', 'seat:g-2']);
    expect(redis.srem).toHaveBeenCalledWith('group:members:g-1', 'bob:b1');
    expect(redis.srem).toHaveBeenCalledWith('group:members:g-2', 'bob:b1');
  });

  it('a route that fails to drop is accused, the others still drop, and the failure is thrown last', async () => {
    redis.srem.mockRejectedValueOnce(new Error('redis down'));
    await expect(service.dropDeviceRoutes('bob', 'b1', ['g-1', 'g-2'])).rejects.toThrow(
      'redis down'
    );
    expect(redis.srem.mock.calls).toEqual([
      ['group:members:g-1', 'bob:b1'],
      ['group:members:g-2', 'bob:b1'],
    ]);
  });

  it('keeps the route of a seat written after the purge - the same device id enrolled again', async () => {
    activeSeats.add('g-2:bob:b1');
    await expect(service.dropDeviceRoutes('bob', 'b1', ['g-1', 'g-2'])).resolves.toBe(1);
    expect(redis.srem.mock.calls).toEqual([['group:members:g-1', 'bob:b1']]);
  });

  it('a revocation records the key groups the device held, in the SAME transaction, before its rows go', async () => {
    const purged = await service.purgeDeviceFootprint('bob', 'b1', { recordKeyGroupsHeld: true });

    // Read from the rows the transaction then deletes - a crash in between cannot lose the binding.
    expect(txSteps).toEqual([
      'INSERT INTO dm_revoked_device_groups',
      'DELETE KeyPackage',
      'DELETE QueuedMessage',
      'DELETE DeviceGroupMembership',
      'DELETE OneTimeKeyPackage',
      'DELETE PushToken',
    ]);
    expect(purged.keyGroupsRecorded).toBe(2);
  });

  it('the stale-device GC and the PIN reset record nothing: they do not revoke', async () => {
    const purged = await service.purgeDeviceFootprint('bob', 'b1');

    expect(txSteps).not.toContain('INSERT INTO dm_revoked_device_groups');
    expect(purged.keyGroupsRecorded).toBe(0);
  });
});
