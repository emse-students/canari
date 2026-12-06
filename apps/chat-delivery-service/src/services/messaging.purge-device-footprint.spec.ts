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
import { memoryRedis, type MemoryRedis } from '../testing/memoryRedis';

/**
 * A DEVICE THAT IS DELETED, REVOKED OR COLLECTED LEAVES EVERY GROUP WITH ITS QUEUE, IN ONE
 * TRANSACTION (`purgeDeviceRows`): its key packages first, then its device rows and everything
 * queued for it - Welcomes included - then its one-time prekeys and push tokens, so no Welcome
 * outlives the membership it was for. THE LOCKS COME FIRST, in the one order of
 * `utils/seat-eviction.ts`: every seat lock sorted, then the key packages, then the deletes. Its
 * routes go after the commit, FOUND OFF REDIS - the rows that named their groups are gone, so a
 * retry must not need them - each under the group's seat lock against a re-read
 * (`dropUnseatedRoutes`): a seat written since keeps its route.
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
  /** The key packages the `FOR UPDATE` returns, in the order Postgres locked them. */
  let keyedOrder: string[];
  /** The active seats a route drop's re-read finds: `group:user:device`. */
  let activeSeats: Set<string>;
  /** The routing sets, real `SCAN`/`SSCAN` paging included. */
  let redis: MemoryRedis;
  let srem: jest.SpyInstance;
  const transaction = jest.fn();
  const repo = () => ({
    find: jest.fn().mockResolvedValue([]),
    delete: jest.fn().mockResolvedValue({ affected: 0 }),
  });
  let deviceGroupRepo: ReturnType<typeof repo> & {
    manager: { transaction: jest.Mock };
  };
  let queuedRepo: ReturnType<typeof repo>;
  /** Seeds a routing set. */
  const route = (groupId: string, ...members: string[]) =>
    redis.sadd(`group:members:${groupId}`, ...members);
  const routesOf = (groupId: string) => [...(redis.sets.get(`group:members:${groupId}`) ?? [])];

  beforeEach(async () => {
    jest.clearAllMocks();
    txDeletes = [];
    txSteps = [];
    seatLocks = [];
    activeSeats = new Set();
    groupReads = [];
    tryLockFree = true;
    keyedOrder = [];
    redis = memoryRedis();
    srem = jest.spyOn(redis, 'srem');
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
            return Promise.resolve(keyedOrder.map((deviceId) => ({ deviceId })));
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
          // The device's memberships (g-1, g-2) - or, for a route drop's re-read (`status`), the
          // account's active seats in the group.
          find: ({ where }: { where: { groupId?: string; userId: string; status?: string } }) =>
            Promise.resolve(
              where.status === undefined
                ? [{ groupId: 'g-1' }, { groupId: 'g-2' }]
                : [...activeSeats]
                    .map((k) => k.split(':'))
                    .filter(([g, u]) => g === where.groupId && u === where.userId)
                    .map(([, , deviceId]) => ({ deviceId }))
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
        { provide: getRepositoryToken(Group), useValue: { ...repo(), manager: { transaction } } },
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
    expect(srem).not.toHaveBeenCalled();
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

  it('drops each route after the commit, found off Redis, under the group seat lock', async () => {
    await route('g-1', 'bob:b1', 'carol:c1');
    await route('g-2', 'bob:b1', 'bob:b2');
    await service.purgeDeviceFootprint('bob', 'b1');

    // One transaction for the rows, then one per group holding a route of the device.
    expect(transaction).toHaveBeenCalledTimes(3);
    expect(seatLocks.slice(-2)).toEqual(['seat:g-1', 'seat:g-2']);
    // The device's routes only: another person's and another device's stay.
    expect(routesOf('g-1')).toEqual(['carol:c1']);
    expect(routesOf('g-2')).toEqual(['bob:b2']);
  });

  it('a drop run again once the rows are gone still finds every route the first left', async () => {
    // g-3 is named by no row any more - the rows went with the first, committed purge.
    await route('g-3', 'bob:b1');
    await route('g-4', 'bob:b1', 'dave:d1');

    await expect(service.dropUnseatedRoutes('bob', 'b1')).resolves.toBe(2);
    expect(routesOf('g-3')).toEqual([]);
    expect(routesOf('g-4')).toEqual(['dave:d1']);
  });

  it('the account-wide drop (a PIN reset) takes every unseated route of the account, by prefix', async () => {
    await route('g-1', 'bob:b1', 'bob:b2', 'bobby:x1');
    activeSeats.add('g-1:bob:b2');

    await expect(service.dropUnseatedRoutes('bob')).resolves.toBe(1);
    // `bobby` shares the letters, not the prefix `bob:`; b2 has an active seat.
    expect(routesOf('g-1').sort()).toEqual(['bob:b2', 'bobby:x1']);
  });

  it('a route that fails to drop is accused, the others still drop, and the failure is thrown last', async () => {
    await route('g-1', 'bob:b1');
    await route('g-2', 'bob:b1');
    srem.mockRejectedValueOnce(new Error('redis down'));
    await expect(service.dropUnseatedRoutes('bob', 'b1')).rejects.toThrow('redis down');
    expect(srem.mock.calls).toEqual([
      ['group:members:g-1', 'bob:b1'],
      ['group:members:g-2', 'bob:b1'],
    ]);
    // The one that failed is still there, for the same drop run again.
    expect(routesOf('g-1')).toEqual(['bob:b1']);
    await expect(service.dropUnseatedRoutes('bob', 'b1')).resolves.toBe(1);
    expect(routesOf('g-1')).toEqual([]);
  });

  it('keeps the route of a seat written after the purge - the same device id enrolled again', async () => {
    await route('g-1', 'bob:b1');
    await route('g-2', 'bob:b1');
    activeSeats.add('g-2:bob:b1');
    await expect(service.dropUnseatedRoutes('bob', 'b1')).resolves.toBe(1);
    expect(srem.mock.calls).toEqual([['group:members:g-1', 'bob:b1']]);
    expect(routesOf('g-2')).toEqual(['bob:b1']);
  });

  /**
   * The deletes follow the LOCK order Postgres returned - its collation - never a JS sort, which
   * may order two ids otherwise; a device with no key package comes after the locked ones.
   */
  it('deletes device by device in the order the key packages were locked', async () => {
    keyedOrder = ['b2', 'B1'];
    await transaction((m: never) => service.purgeDeviceRows(m, 'bob', ['B1', 'b2', 'b0']));

    expect(
      txDeletes
        .filter((d) => d.entity === KeyPackage)
        .map((d) => (d.where as { deviceId: string }).deviceId)
    ).toEqual(['b2', 'B1', 'b0']);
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
