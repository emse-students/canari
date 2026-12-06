/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { Logger } from '@nestjs/common';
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
 * routes are OWED by a `device_routes_owed` row written in that same transaction, and SETTLED after
 * the commit (`settleOwedRoutes`): dropped under each group's seat lock against a re-read - a seat
 * written since keeps its route - and the row deleted only once every group was dropped. The row
 * is the retry: a failure keeps it for the drains (`drainOwedRoutes`), which find the routes in ONE
 * walk of the routing sets.
 */
describe('MessagingService - purgeDeviceFootprintRows', () => {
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
    manager: { transaction: jest.Mock; query: jest.Mock };
  };
  /** The `device_routes_owed` rows the settle reads and deletes, by id. */
  let owedTable: Map<string, { id: string; userId: string; deviceId: string | null }>;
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
    owedTable = new Map();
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
          if (sql.includes('INTO device_routes_owed')) {
            txSteps.push('INSERT INTO device_routes_owed');
            const id = `owed-${String(params[1])}`;
            owedTable.set(id, { id, userId: String(params[0]), deviceId: String(params[1]) });
            return Promise.resolve([{ id }]);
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
    deviceGroupRepo = {
      ...repo(),
      manager: {
        transaction,
        // The settle's delete of a row, and the drain's read of what is left.
        query: jest.fn(async (sql: string, params: unknown[] = []) => {
          if (sql.startsWith('DELETE FROM device_routes_owed')) {
            owedTable.delete(String(params[0]));
            return [];
          }
          return [...owedTable.values()].filter(
            (r) => params.length === 0 || r.userId === params[0]
          );
        }),
      },
    };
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
    await service.purgeDeviceFootprintRows('bob', 'b1');

    expect(seatLocks.slice(0, 3)).toEqual(['seat:g-a', 'seat:g-b', 'key packages']);
    expect(txSteps[0]).toBe('DELETE KeyPackage');
  });

  it('a seat admitted during the purge whose lock is busy rolls the purge back - nothing deleted, nothing owed', async () => {
    groupReads = [['g-a'], ['g-a', 'g-new']];
    tryLockFree = false;
    const refused = service.purgeDeviceFootprintRows('bob', 'b1');
    await expect(refused).rejects.toBeInstanceOf(SeatLockBusy);
    // An answer wherever it surfaces: 409, typed, nothing done, retryable as is.
    await expect(refused).rejects.toMatchObject({
      status: 409,
      response: { code: 'DEVICE_PURGE_CONTENDED' },
    });

    expect(seatLocks).toEqual(['seat:g-a', 'key packages', 'try:seat:g-new']);
    expect(txDeletes).toEqual([]);
    expect(owedTable.size).toBe(0);
  });

  it('a seat admitted during the purge whose lock is free is locked and purged with the rest', async () => {
    groupReads = [['g-a'], ['g-a', 'g-new']];
    await service.purgeDeviceFootprintRows('bob', 'b1');

    expect(seatLocks.slice(0, 3)).toEqual(['seat:g-a', 'key packages', 'try:seat:g-new']);
    expect(txSteps[0]).toBe('DELETE KeyPackage');
  });

  it('deletes every row of the device in one transaction, its key packages first, and owes its routes there', async () => {
    const { purge, owed } = await service.purgeDeviceFootprintRows('bob', 'b1');

    expect(txDeletes).toEqual([
      { entity: KeyPackage, where: { userId: 'bob', deviceId: 'b1' } },
      { entity: QueuedMessage, where: { recipientId: 'bob', deviceId: 'b1' } },
      { entity: DeviceGroupMembership, where: { userId: 'bob', deviceId: 'b1' } },
      { entity: OneTimeKeyPackage, where: { userId: 'bob', deviceId: 'b1' } },
      { entity: PushToken, where: { userId: 'bob', deviceId: 'b1' } },
    ]);
    // The owed row is the transaction's last statement: it exists exactly when the rows are gone.
    expect(txSteps[txSteps.length - 1]).toBe('INSERT INTO device_routes_owed');
    // Never outside it, where a failure in between would leave one without the other.
    expect(deviceGroupRepo.delete).not.toHaveBeenCalled();
    expect(queuedRepo.delete).not.toHaveBeenCalled();
    expect(purge).toMatchObject({ groupsCleaned: 2, queuedMessagesDeleted: 4 });
    expect(owed).toEqual({
      id: 'owed-b1',
      userId: 'bob',
      deviceId: 'b1',
      groupIds: ['g-1', 'g-2'],
    });
  });

  it('settles the owed routes in the groups the rows named, under each seat lock, then deletes the row', async () => {
    await route('g-1', 'bob:b1', 'carol:c1');
    await route('g-2', 'bob:b1', 'bob:b2');
    // A group the rows did not name: known groups are read, never the whole keyspace.
    await route('g-9', 'bob:b1');
    const scan = jest.spyOn(redis, 'scan');
    const { owed } = await service.purgeDeviceFootprintRows('bob', 'b1');

    await expect(service.settleOwedRoutes([owed])).resolves.toEqual({ settled: 1, stillOwed: 0 });
    expect(scan).not.toHaveBeenCalled();
    // One transaction for the rows, then one per group holding a route of the device.
    expect(transaction).toHaveBeenCalledTimes(3);
    expect(seatLocks.slice(-2)).toEqual(['seat:g-1', 'seat:g-2']);
    // The device's routes only: another person's and another device's stay.
    expect(routesOf('g-1')).toEqual(['carol:c1']);
    expect(routesOf('g-2')).toEqual(['bob:b2']);
    expect(owedTable.size).toBe(0);
  });

  it('a group that fails to drop keeps the row owed; the drain, finding the routes in one walk, settles it', async () => {
    await route('g-1', 'bob:b1');
    await route('g-2', 'bob:b1');
    const { owed } = await service.purgeDeviceFootprintRows('bob', 'b1');
    srem.mockRejectedValueOnce(new Error('redis down'));
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(service.settleOwedRoutes([owed])).resolves.toEqual({ settled: 0, stillOwed: 1 });
    // The other group still dropped; the row kept, accused once.
    expect(routesOf('g-1')).toEqual(['bob:b1']);
    expect(routesOf('g-2')).toEqual([]);
    expect([...owedTable.keys()]).toEqual(['owed-b1']);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('the row stays'));
    error.mockRestore();

    // The drain knows no group: one listing of the routing sets, every row matched together.
    const scan = jest.spyOn(redis, 'scan');
    await expect(service.drainOwedRoutes()).resolves.toEqual({ settled: 1, stillOwed: 0 });
    expect(routesOf('g-1')).toEqual([]);
    expect(owedTable.size).toBe(0);
    // One walk of the keyspace: started from cursor '0' once.
    expect(scan.mock.calls.filter(([cursor]) => cursor === '0')).toHaveLength(1);
  });

  it('one drain walks the routing sets ONCE for every row left, account-wide rows included', async () => {
    await route('g-1', 'bob:b1', 'bob:b2', 'bobby:x1', 'carol:c1');
    await route('g-2', 'carol:c1', 'dave:d1');
    activeSeats.add('g-1:bob:b2');
    owedTable.set('o-1', { id: 'o-1', userId: 'bob', deviceId: null });
    owedTable.set('o-2', { id: 'o-2', userId: 'carol', deviceId: 'c1' });
    const scan = jest.spyOn(redis, 'scan');

    await expect(service.drainOwedRoutes()).resolves.toEqual({ settled: 2, stillOwed: 0 });
    // Starting from cursor '0' once: a single walk, not one per row.
    expect(scan.mock.calls.filter(([cursor]) => cursor === '0')).toHaveLength(1);
    // `bobby` shares the letters, not the prefix `bob:`; b2 has an active seat, so it is kept.
    expect(new Set(routesOf('g-1'))).toEqual(new Set(['bob:b2', 'bobby:x1']));
    expect(routesOf('g-2')).toEqual(['dave:d1']);
  });

  it('keeps the route of a seat written after the purge - the same device id enrolled again', async () => {
    await route('g-1', 'bob:b1');
    await route('g-2', 'bob:b1');
    const { owed } = await service.purgeDeviceFootprintRows('bob', 'b1');
    activeSeats.add('g-2:bob:b1');

    await expect(service.settleOwedRoutes([owed])).resolves.toEqual({ settled: 1, stillOwed: 0 });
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
    const { purge } = await service.purgeDeviceFootprintRows('bob', 'b1', {
      recordKeyGroupsHeld: true,
    });

    // Read from the rows the transaction then deletes - a crash in between cannot lose the binding.
    expect(txSteps).toEqual([
      'INSERT INTO dm_revoked_device_groups',
      'DELETE KeyPackage',
      'DELETE QueuedMessage',
      'DELETE DeviceGroupMembership',
      'DELETE OneTimeKeyPackage',
      'DELETE PushToken',
      'INSERT INTO device_routes_owed',
    ]);
    expect(purge.keyGroupsRecorded).toBe(2);
  });

  it('the stale-device GC and the PIN reset record nothing: they do not revoke', async () => {
    const { purge } = await service.purgeDeviceFootprintRows('bob', 'b1');

    expect(txSteps).not.toContain('INSERT INTO dm_revoked_device_groups');
    expect(purge.keyGroupsRecorded).toBe(0);
  });
});
