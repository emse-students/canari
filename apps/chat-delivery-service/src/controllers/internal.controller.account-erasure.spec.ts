/// <reference types="jest" />

import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import { In } from 'typeorm';
import { InternalController } from './internal.controller';
import { DeviceSignatureKey } from '../entities/device-signature-key.entity';
import { NotificationPreference } from '../entities/notification-preference.entity';
import { UserDismissedGroup } from '../entities/user-dismissed-group.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { Group } from '../entities/group.entity';
import { GroupMember } from '../entities/group-member.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { ACCOUNT_ERASURE_COVERAGE, DELETED_ACCOUNT } from '../utils/account-erasure-coverage';
import { memoryRedis } from '../testing/memoryRedis';

/**
 * THE CHAT-DELIVERY HALF OF AN ACCOUNT ERASURE, AS THE DURABLE QUEUE CALLS IT: MORE THAN ONCE.
 *
 * core-service retries this route until it answers 2xx, then calls it once more after every token
 * the account held has expired. So two things are pinned here: what it deletes (the four tables the
 * old hand-written list never named), and that a SECOND run - with the key packages already gone -
 * still finds and cleans what is left. The old version read the device ids off the key packages to
 * clean the Redis routes, so its retry cleaned nothing.
 */
describe('InternalController - DELETE internal/users/:userId (account erasure)', () => {
  const SECRET = 'erasure-secret';
  const USER = 'user-erased';

  function make(
    opts: {
      /** The routing sets (`group:members:<g>`) Redis holds, by key, whatever a row says. */
      routed?: Record<string, string[]>;
      deviceGroups?: string[];
      evictionGroups?: string[];
      /** Groups the device rows name that have no `dm_groups` row any more. */
      orphanGroups?: string[];
      /** Device rows still standing after the sweep, left for the final pass. */
      leftRows?: number;
      /** Groups a device row names when the sweep reads them: a seat a republished key package let in. */
      lateGroups?: string[];
      /** Key packages the sweep's second delete still finds: the account reconnected meanwhile. */
      lateKeyPackages?: number;
      /** 1:1 DMs the discovery finds, tombstoned whole. */
      dmGroups?: string[];
      /** Other people with a SEAT on a flagged 1:1's roster, by group - a third makes it a group to leave. */
      dmRosterOthers?: Record<string, string[]>;
      /** Other people with only a DEVICE row in a flagged 1:1, by group - they count as much as a seat. */
      dmRosterDevices?: Record<string, string[]>;
      /** People whose seat is written while the erasure waits for that DM's seat lock, by group. */
      dmJoinsUnderLock?: Record<string, string[]>;
      /** Flagged 1:1s the account is found in through an eviction row only: nothing names anyone. */
      dmNoRoster?: string[];
      /** 1:1 DMs opened with the account AFTER the discovery: only the roster read before its delete sees them. */
      dmOpenedLate?: string[];
      /** Ordinary (non-1:1) groups the account was seated into AFTER the discovery. */
      groupSeatedLate?: string[];
      /** The DMs the account's erasure marker still names: a run that died after a tombstone. */
      marked?: string[];
      /** Items per SCAN/SSCAN/HSCAN page, so a reader of one page only is caught. */
      pageSize?: number;
    } = {}
  ) {
    process.env.INTERNAL_SECRET = SECRET;
    /** Every step that matters to the order, as it happens. */
    const steps: string[] = [];
    const repo = () => ({
      find: jest.fn().mockResolvedValue([]),
      findBy: jest.fn().mockResolvedValue([]),
      delete: jest.fn().mockResolvedValue({ affected: 0 }),
      update: jest.fn().mockResolvedValue({ affected: 0 }),
      count: jest.fn().mockResolvedValue(0),
    });
    let keyPackageDeletes = 0;
    /** The key packages' ordered lock, statement by statement (one per delete). */
    const keyPackageLocks: string[] = [];
    const txQuery = jest.fn((_sql: string, _params?: unknown[]) => Promise.resolve([{ n: 1 }]));
    // The flagged 1:1s' rosters, read through a manager: seats and device rows, by group.
    const rosterSeats = [
      ...(opts.dmGroups ?? []).map((groupId) => ({ groupId, userId: USER })),
      ...Object.entries(opts.dmRosterOthers ?? {}).flatMap(([groupId, others]) =>
        others.map((userId) => ({ groupId, userId }))
      ),
      ...(opts.groupSeatedLate ?? []).map((groupId) => ({ groupId, userId: USER })),
      ...(opts.dmOpenedLate ?? []).flatMap((groupId) => [
        { groupId, userId: USER },
        { groupId, userId: 'late-peer' },
      ]),
    ];
    const rosterDevices = Object.entries(opts.dmRosterDevices ?? {}).flatMap(([groupId, others]) =>
      others.map((userId) => ({ groupId, userId }))
    );
    const rosterRead = (rows: Array<{ groupId: string; userId: string }>) =>
      jest.fn(async ({ where }: { where: { groupId: { value: string[] } } }) =>
        rows.filter((r) => where.groupId.value.includes(r.groupId))
      );
    const rosterRepo = (entity: unknown) =>
      entity === GroupMember
        ? { find: rosterRead(rosterSeats) }
        : entity === DeviceGroupMembership
          ? { find: rosterRead(rosterDevices) }
          : {};
    /** A DM seat lock granted: whoever held it to write a seat has committed. */
    const lockGranted = (groupId: string) => {
      steps.push(`lock ${groupId}`);
      for (const userId of opts.dmJoinsUnderLock?.[groupId] ?? []) {
        rosterSeats.push({ groupId, userId });
      }
    };
    // The key packages, deleted on their own before anything is read, and again by the sweep -
    // each time in a transaction of its own, their rows locked in (userId, deviceId) order first.
    const deleteKeyPackages = () => {
      steps.push('keyPackages');
      keyPackageDeletes += 1;
      return Promise.resolve({
        affected: keyPackageDeletes === 1 ? 2 : (opts.lateKeyPackages ?? 0),
      });
    };
    const manager = {
      getRepository: (entity: unknown) => ({
        ...rosterRepo(entity),
        delete: () => {
          steps.push('other');
          return Promise.resolve({ affected: 0 });
        },
      }),
      // The account's eviction rows when asked for them; every other statement is a raw DELETE.
      query: jest.fn((sql: string) =>
        Promise.resolve(
          sql.includes('SELECT "groupId" FROM dm_seat_evictions')
            ? [...(opts.evictionGroups ?? []), ...(opts.dmNoRoster ?? [])].map((groupId) => ({
                groupId,
              }))
            : [[], 2]
        )
      ),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      // A DM's tombstone: one unit of work over its rows. The push registrations' delete is the
      // other unit of work, the only one issuing raw SQL (`txQuery`); it is not a step.
      // The seat lock a DM's tombstone takes is not raw SQL of that kind: it is the `lock` step.
      transaction: jest.fn(async (cb: (m: unknown) => Promise<unknown>) =>
        cb({
          getRepository: (entity: unknown) => ({
            ...rosterRepo(entity),
            update: jest.fn(async (where: { id: { value: string[] } }) => {
              if (entity === Group) steps.push(`tombstone ${where.id.value.join(',')}`);
              return { affected: 1 };
            }),
            delete: jest.fn(() =>
              entity === KeyPackage ? deleteKeyPackages() : Promise.resolve({ affected: 0 })
            ),
          }),
          query: jest.fn((sql: string, params?: unknown[]) => {
            if (sql.includes('FROM key_package')) {
              keyPackageLocks.push(sql.replace(/\s+/g, ' '));
              return Promise.resolve([]);
            }
            if (sql.includes('pg_advisory_xact_lock')) {
              lockGranted(String(params?.[0]).replace(/^seat:/, ''));
              return Promise.resolve([]);
            }
            return txQuery(sql, params);
          }),
        })
      ),
    };
    const repos = {
      pushToken: repo(),
      keyPackage: repo(),
      otp: repo(),
      group: { ...repo(), manager },
      groupMember: repo(),
      deviceGroup: repo(),
      queued: repo(),
      pin: repo(),
      revoked: repo(),
      invite: repo(),
      interval: repo(),
    };
    // A Graine distribution group: a device membership and NO dm_group_members row. The first read
    // is the discovery; the second is the sweep's, after every discovered group was cut.
    repos.deviceGroup.find.mockImplementation(async () => {
      const sweep = steps.includes('discovery');
      steps.push(sweep ? 'sweep' : 'discovery');
      const groups = sweep
        ? (opts.lateGroups ?? [])
        : [...(opts.deviceGroups ?? []), ...(opts.orphanGroups ?? [])];
      return groups.map((groupId) => ({ groupId }));
    });
    // The roster goes before the sweep; the queue for the account and the count of the rows left
    // (never deleted here) come last.
    repos.groupMember.delete.mockImplementation(async () => {
      steps.push('roster');
      return { affected: 1 };
    });
    repos.queued.delete.mockImplementation(async () => {
      steps.push('queuedFor');
      return { affected: 1 };
    });
    repos.deviceGroup.count.mockImplementation(async () => {
      steps.push('rowsLeft');
      return opts.leftRows ?? 0;
    });
    repos.group.findBy.mockImplementation(async (where: { id: { value: string[] } }) =>
      [
        ...[
          ...(opts.deviceGroups ?? []),
          ...(opts.evictionGroups ?? []),
          ...(opts.groupSeatedLate ?? []),
        ].map((id) => ({
          id,
          isGroup: true,
        })),
        ...[...(opts.dmGroups ?? []), ...(opts.dmNoRoster ?? []), ...(opts.dmOpenedLate ?? [])].map(
          (id) => ({
            id,
            isGroup: false,
          })
        ),
      ].filter((g) => where.id.value.includes(g.id))
    );
    let seatReads = 0;
    repos.groupMember.find.mockImplementation(async () => [
      // The first read is the discovery; the DMs opened after it show only from the second.
      ...(seatReads++ > 0
        ? [...(opts.dmOpenedLate ?? []), ...(opts.groupSeatedLate ?? [])]
        : []
      ).map((groupId) => ({
        groupId,
        userId: USER,
      })),
      ...(opts.dmGroups ?? []).map((groupId) => ({ groupId, userId: USER })),
      ...Object.entries(opts.dmRosterOthers ?? {}).flatMap(([groupId, others]) =>
        others.map((userId) => ({ groupId, userId }))
      ),
    ]);
    // A Redis in memory, paging every scan by `pageSize`; the steps the order tests read are
    // recorded around it: the route sweep's first SCAN, the marker's writes, a DM's key delete.
    const MARKER = `erasure:dms:${USER}`;
    const store = memoryRedis(opts.pageSize ?? 2);
    for (const [key, members] of Object.entries(opts.routed ?? {})) {
      store.sets.set(key, new Set(members));
    }
    if (opts.marked?.length) store.sets.set(MARKER, new Set(opts.marked));
    const redis = {
      ...store,
      scan: jest.fn(async (cursor: string, ...args: (string | number)[]) => {
        if (cursor === '0' && args.includes('group:members:*')) steps.push('routes');
        return store.scan(cursor, ...args);
      }),
      sscan: jest.fn((key: string, cursor: string, ...args: (string | number)[]) =>
        store.sscan(key, cursor, ...args)
      ),
      srem: jest.fn((key: string, ...members: string[]) => store.srem(key, ...members)),
      sadd: jest.fn(async (key: string, ...members: string[]) => {
        if (key === MARKER) steps.push(`mark ${members.join(',')}`);
        return store.sadd(key, ...members);
      }),
      del: jest.fn(async (...keys: string[]) => {
        if (keys.includes(MARKER)) steps.push('unmark');
        else if (keys.some((k) => k.startsWith('history:'))) steps.push(`del ${keys.join(',')}`);
        return store.del(...keys);
      }),
    };
    // Each group's seats are cut through the one eviction, under that group's seat lock; a route
    // found by the sweep is decided there too - here, no seat stands behind any of them.
    const messagingService = {
      eraseSeats: jest.fn(async (groupId: string) => {
        steps.push(`cut ${groupId}`);
        return { memberships: 1, queued: 0, toRemove: 2 };
      }),
      removeUnseatedRoutes: jest.fn(async (groupId: string, _u: string, routes: string[]) => {
        await store.srem(`group:members:${groupId}`, ...routes);
        return { removed: routes.length, kept: 0 };
      }),
    };
    const controller = new InternalController(
      repos.pushToken as never,
      repos.keyPackage as never,
      repos.otp as never,
      repos.group as never,
      repos.groupMember as never,
      repos.deviceGroup as never,
      repos.queued as never,
      repos.pin as never,
      repos.revoked as never,
      repos.invite as never,
      repos.interval as never,
      redis as never,
      messagingService as never,
      {} as never
    );
    return {
      controller,
      repos,
      manager,
      txQuery,
      redis,
      messagingService,
      steps,
      keyPackageLocks,
    };
  }

  it('locks the key packages in (userId, deviceId) order before each of its two deletes', async () => {
    // The order every `FOR SHARE` reader takes them in (`heldKeyPackages`): a bare delete locks in
    // scan order, and a writer holding one and asking for another could wait on it in a cycle.
    const { controller, keyPackageLocks, steps } = make();
    await controller.deleteUserData(USER, SECRET);

    expect(keyPackageLocks).toEqual([
      'SELECT 1 FROM key_package WHERE "userId" = $1 ORDER BY "userId", "deviceId" FOR UPDATE',
      'SELECT 1 FROM key_package WHERE "userId" = $1 ORDER BY "userId", "deviceId" FOR UPDATE',
    ]);
    expect(steps.filter((s) => s === 'keyPackages')).toHaveLength(2);
  });

  it('deletes the push registrations in one transaction, locked in deviceId order first', async () => {
    // The order a push store locks them in: a bare delete locks in scan order and can deadlock
    // against a store holding one device and waiting for another (push-envelope.ts).
    const { controller, repos, txQuery } = make();
    await controller.deleteUserData(USER, SECRET);

    expect(repos.pushToken.delete).not.toHaveBeenCalled();
    const statements = txQuery.mock.calls.map(([sql]) => sql.replace(/\s+/g, ' '));
    expect(statements).toEqual([
      expect.stringMatching(
        /SELECT 1 FROM push_token WHERE "userId" = \$1 ORDER BY "deviceId" FOR UPDATE/
      ),
      expect.stringMatching(/DELETE FROM push_token WHERE "userId" = \$1/),
    ]);
    expect(txQuery.mock.calls.every(([, params]) => params?.[0] === USER)).toBe(true);
  });

  it('deletes the signature keys, the notification preferences and the dismissal markers', async () => {
    const { controller, manager } = make();
    await controller.deleteUserData(USER, SECRET);

    for (const entity of [DeviceSignatureKey, NotificationPreference, UserDismissedGroup]) {
      expect(manager.delete).toHaveBeenCalledWith(entity, { userId: USER });
    }
  });

  it('deletes the application messages the account SENT, and spares queued handshake frames', async () => {
    const { controller, manager, repos } = make();
    await controller.deleteUserData(USER, SECRET);

    const [sql, params] = manager.query.mock.calls.find(([q]) =>
      String(q).includes('DELETE FROM queued_message')
    ) as unknown as [string, unknown[]];
    expect(sql).toMatch(/DELETE FROM queued_message/);
    expect(sql).toMatch(/"senderId" = \$1/);
    // A pending commit is the recipient's protocol state: deleting it forks their group.
    expect(sql).toMatch(/"isCommit" IS NOT TRUE/);
    expect(sql).toMatch(/"isWelcome" IS NOT TRUE/);
    expect(params).toEqual([USER]);
    // ...and what was queued FOR the account still goes, Welcomes included - but no device row:
    // a row names its route, and only the seat-locked cut removes both.
    expect(repos.queued.delete).toHaveBeenCalledWith({ recipientId: USER });
    expect(repos.deviceGroup.delete).not.toHaveBeenCalled();
  });

  it('deletes the uninvited entries counted against the account, by the shortened user id the rows hold', async () => {
    // `uninvited_entries.entrantUserDevice` holds `<8 of the user>:<device>` - pseudonymous, and
    // re-identifiable by the device id, so the rows go with the account (migration 053).
    const { controller, manager } = make();
    await controller.deleteUserData('a1'.repeat(32), SECRET);

    const [sql, params] = manager.query.mock.calls.find(([q]) =>
      String(q).includes('DELETE FROM uninvited_entries')
    ) as unknown as [string, unknown[]];
    expect(sql).toMatch(/split_part\("entrantUserDevice", ':', 1\) = \$1/);
    expect(params).toEqual(['a1a1a1a1']);
  });

  it('anonymises the invite links the account minted instead of breaking them', async () => {
    const { controller, repos } = make();
    await controller.deleteUserData(USER, SECRET);

    expect(repos.invite.update).toHaveBeenCalledWith(
      { createdBy: USER },
      { createdBy: DELETED_ACCOUNT }
    );
  });

  it('anonymises the creator of the groups the account made, which live on for their members', async () => {
    const { controller, repos } = make();
    await controller.deleteUserData(USER, SECRET);

    // `[deleted]` matches no caller, so nobody can bootstrap an empty roster in its name.
    expect(repos.group.update).toHaveBeenCalledWith(
      { createdBy: USER },
      { createdBy: DELETED_ACCOUNT }
    );
  });

  it('cuts each group seat under its seat lock on a RETRY, when no key package is left to name a device', async () => {
    const { controller, redis, repos, messagingService } = make({
      deviceGroups: ['g-distribution'],
    });
    // The first run already deleted them - the old code read its device list from here.
    repos.keyPackage.find.mockResolvedValue([]);

    await controller.deleteUserData(USER, SECRET);

    // The rows, the queue and the routes (by prefix) go in one seat-locked cut, which also
    // moves the group's seat generation - so a route restored from a read taken before cannot outlive the erasure.
    expect(messagingService.eraseSeats).toHaveBeenCalledWith('g-distribution', USER);
    expect(redis.srem).not.toHaveBeenCalled();
  });

  it('hands every route of the account it finds to the seat-locked decision, across every SCAN and SSCAN page', async () => {
    // Pages of ONE item: a sweep that read only the first SCAN page, or the first SSCAN page of a
    // set, would miss the routes below. A route no row names any more (a DM tombstoned before a
    // crash) is found where it lives; whether it goes is the seat lock's decision.
    const { controller, messagingService, redis } = make({
      pageSize: 1,
      routed: {
        'group:members:g-a': ['aaa-other:d0', `${USER}:dev-1`, `${USER}:dev-2`],
        'group:members:g-b': ['zzz-other:d9'],
        'group:members:g-c': [`${USER}:dev-3`],
      },
    });

    await controller.deleteUserData(USER, SECRET);

    expect(messagingService.removeUnseatedRoutes).toHaveBeenCalledTimes(2);
    expect(messagingService.removeUnseatedRoutes).toHaveBeenCalledWith('g-a', USER, [
      `${USER}:dev-1`,
      `${USER}:dev-2`,
    ]);
    expect(messagingService.removeUnseatedRoutes).toHaveBeenCalledWith('g-c', USER, [
      `${USER}:dev-3`,
    ]);
    // Matched with SSCAN on the account's prefix, never by reading a set whole.
    expect(redis.sscan).toHaveBeenCalledWith(
      'group:members:g-a',
      expect.any(String),
      'MATCH',
      `${USER}:*`,
      'COUNT',
      500
    );
    expect(redis.sets.get('group:members:g-b')).toEqual(new Set(['zzz-other:d9']));
  });

  it("removes every other Redis fact naming the account's devices, and nobody else's", async () => {
    const { controller, redis } = make({ pageSize: 1 });
    redis.sets.set('pending_welcome:g-1', new Set([`${USER}:dev-1`, 'other:d2']));
    redis.hashes.set(
      'group:parting:g-1',
      new Map([
        [`${USER}:dev-1`, '1'],
        ['other:d2', '1'],
      ])
    );
    const mine = JSON.stringify({ type: 'welcome_request', groupId: 'g-1', requesterUserId: USER });
    const theirs = JSON.stringify({
      type: 'welcome_request',
      groupId: 'g-1',
      requesterUserId: 'x',
    });
    // The same account written in another case (a mixed-case id the mint rule admits) is the same
    // requester to every reader that compares ids, so it goes too.
    const mineUpper = JSON.stringify({
      type: 'welcome_request',
      groupId: 'g-1',
      requesterUserId: USER.toUpperCase(),
    });
    redis.lists.set('pending_welcome_notify:other', [mine, theirs, mine, mineUpper]);
    redis.lists.set(`pending_welcome_notify:${USER}`, [theirs]);
    redis.hashes.set(`user:online:${USER}:dev-1`, new Map([['s', '1']]));
    redis.hashes.set(`addressing:sessions:${USER}:dev-1`, new Map([['s', '1']]));
    redis.hashes.set('user:online:other:d2', new Map([['s', '1']]));

    await controller.deleteUserData(USER, SECRET);

    expect(redis.sets.get('pending_welcome:g-1')).toEqual(new Set(['other:d2']));
    expect([...(redis.hashes.get('group:parting:g-1')?.keys() ?? [])]).toEqual(['other:d2']);
    expect(redis.lists.get('pending_welcome_notify:other')).toEqual([theirs]);
    expect(redis.lists.has(`pending_welcome_notify:${USER}`)).toBe(false);
    expect(redis.hashes.has(`user:online:${USER}:dev-1`)).toBe(false);
    expect(redis.hashes.has(`addressing:sessions:${USER}:dev-1`)).toBe(false);
    expect(redis.hashes.has('user:online:other:d2')).toBe(true);
  });

  it("keeps the erasure marker when deleting a DM's keys throws, so the retry still finds them", async () => {
    const { controller, redis } = make({ marked: ['g-dm'] });
    const del = redis.del.getMockImplementation();
    redis.del.mockImplementation(async (...keys: string[]) => {
      if (keys.some((k) => k.startsWith('history:'))) throw new Error('redis down');
      return del ? del(...keys) : 0;
    });

    await expect(controller.deleteUserData(USER, SECRET)).rejects.toThrow('redis down');

    expect(redis.sets.get(`erasure:dms:${USER}`)).toEqual(new Set(['g-dm']));
  });

  it('refuses a user id outside the mint rule before it reads or deletes anything', async () => {
    // A ':' would make `<userId>:` match another account's keys.
    const { controller, steps } = make();

    await expect(controller.deleteUserData('a:b', SECRET)).rejects.toMatchObject({
      status: 400,
    });
    expect(steps).toEqual([]);
  });

  it("names a DM in the account's erasure marker BEFORE its tombstone, and drops the marker only once its keys went", async () => {
    // The tombstone deletes every row that named the DM for this account; the marker is the one
    // fact that still names it, so it is written first and removed last.
    const { controller, steps } = make({ dmGroups: ['g-dm'] });
    await controller.deleteUserData(USER, SECRET);

    const keys = 'history:g-dm,group:members:g-dm,pending_welcome:g-dm,group:parting:g-dm';
    const at = (s: string) => steps.indexOf(s);
    expect(at('mark g-dm')).toBeGreaterThanOrEqual(0);
    expect(at('lock g-dm')).toBeLessThan(at('mark g-dm'));
    expect(at('mark g-dm')).toBeLessThan(at('tombstone g-dm'));
    expect(steps.lastIndexOf(`del ${keys}`)).toBeGreaterThan(at('tombstone g-dm'));
    expect(at('unmark')).toBeGreaterThan(steps.lastIndexOf(`del ${keys}`));
  });

  it('tombstones a 1:1 opened after the discovery, found on the roster read before the roster delete', async () => {
    const { controller, steps } = make({ dmGroups: ['g-dm'], dmOpenedLate: ['g-late'] });
    await controller.deleteUserData(USER, SECRET);

    expect(steps).toContain('tombstone g-late');
    expect(steps).toContain('mark g-late');
    // Before the roster delete, or the account's seat would be gone and nothing would name the DM.
    expect(steps.indexOf('tombstone g-late')).toBeLessThan(steps.indexOf('roster'));
  });

  it('deletes only the seats it handled, so a seat written after the late read survives for the final pass', async () => {
    const { controller, repos, messagingService } = make({
      dmGroups: ['g-dm'],
      dmOpenedLate: ['g-late'],
      groupSeatedLate: ['g-late-group'],
    });
    await controller.deleteUserData(USER, SECRET);

    // The delete is scoped to the discovered and the late-handled groups: a bare `{ userId }` would
    // also strip a 1:1 opened between the late read and the delete, leaving it found by nobody.
    expect(repos.groupMember.delete).toHaveBeenCalledTimes(1);
    expect(repos.groupMember.delete).toHaveBeenCalledWith({
      userId: USER,
      groupId: In(['g-dm', 'g-late', 'g-late-group']),
    });
    // A late seat of an ordinary group is cut like the discovered ones, never only deleted.
    expect(messagingService.eraseSeats).toHaveBeenCalledWith('g-late-group', USER);
  });

  it('tombstones a 1:1 whose roster is two people, and only removes the account from a flagged 1:1 holding three', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { controller, steps } = make({
      dmGroups: ['g-dm', 'g-three'],
      dmRosterOthers: { 'g-dm': ['peer'], 'g-three': ['peer', 'third'] },
    });
    await controller.deleteUserData(USER, SECRET);

    expect(steps).toContain('mark g-dm');
    expect(steps).toContain('tombstone g-dm');
    expect(steps.some((x) => x.startsWith('mark') && x.includes('g-three'))).toBe(false);
    expect(steps).toContain('cut g-three');
    expect(steps).not.toContain('cut g-dm');
    expect(warn.mock.calls.flat().join(' ')).toContain('flagged one-to-one');
  });

  it('counts a person with only a DEVICE row in a flagged 1:1: a third that way keeps the conversation', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { controller, steps } = make({
      dmGroups: ['g-dev'],
      dmRosterOthers: { 'g-dev': ['peer'] },
      dmRosterDevices: { 'g-dev': ['third'] },
    });
    await controller.deleteUserData(USER, SECRET);

    expect(steps.some((x) => x.startsWith('tombstone'))).toBe(false);
    expect(steps).toContain('cut g-dev');
  });

  it('never ends a flagged 1:1 whose roster nothing names any more: the account alone is removed', async () => {
    // Found through an eviction row only - no seat, no device. An unknown roster is not "two people
    // or fewer", it is a conversation this route cannot see the people of.
    const { controller, steps } = make({ dmNoRoster: ['g-empty'] });
    await controller.deleteUserData(USER, SECRET);

    expect(steps.some((x) => x.startsWith('tombstone') || x.startsWith('mark'))).toBe(false);
    expect(steps).toContain('cut g-empty');
  });

  it('reads the roster again under the seat lock: a member who joined meanwhile keeps the conversation alive', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { controller, steps, redis } = make({
      dmGroups: ['g-race'],
      dmRosterOthers: { 'g-race': ['peer'] },
      dmJoinsUnderLock: { 'g-race': ['third'] },
      // An earlier run named it before dying: the refusal must take it back out.
      marked: ['g-race'],
    });
    await controller.deleteUserData(USER, SECRET);

    expect(steps).toContain('lock g-race');
    expect(steps.some((x) => x.startsWith('tombstone'))).toBe(false);
    expect(steps).toContain('cut g-race');
    expect(steps).not.toContain(
      'del history:g-race,group:members:g-race,pending_welcome:g-race,group:parting:g-race'
    );
    expect(redis.srem).toHaveBeenCalledWith(`erasure:dms:${USER}`, 'g-race');
  });

  it("deletes a DM's Redis keys on a RETRY that finds no row naming it, through the account's erasure marker", async () => {
    // The run before died after the DM's tombstone committed and before its keys went: no row of
    // the account names the DM any more, so only the marker can.
    const { controller, steps } = make({ marked: ['g-dm'] });
    await controller.deleteUserData(USER, SECRET);

    expect(steps).toContain(
      'del history:g-dm,group:members:g-dm,pending_welcome:g-dm,group:parting:g-dm'
    );
    expect(steps.indexOf('unmark')).toBeGreaterThan(
      steps.indexOf('del history:g-dm,group:members:g-dm,pending_welcome:g-dm,group:parting:g-dm')
    );
  });

  it("deletes the account's eviction records: a claim it took before is refused by the group's generation", async () => {
    const { controller, manager } = make({ deviceGroups: ['g-1'] });
    await controller.deleteUserData(USER, SECRET);

    expect(manager.query).toHaveBeenCalledWith(
      expect.stringMatching(/DELETE FROM dm_seat_evictions WHERE "userId" = \$1/),
      [USER]
    );
  });

  /**
   * THE COVERAGE MAP IS A DECLARATION, AND THIS IS WHAT BACKS IT: every entity it says is deleted is
   * reached by a delete the handler really ran - raw SQL on its table, a delete on its entity or its
   * repository. What is deleted out of this handler's sight is named here, with who does it.
   */
  it('runs a delete for every entity the coverage map says it deletes', async () => {
    const elsewhere: Record<string, string> = {
      DeviceGroupMembership: 'eraseSeats, under the group seat lock (mocked here)',
      PushEnvelope: 'the foreign key of push_token cascades (migration 046)',
    };
    const tables = new Map<string, string>();
    const dir = join(__dirname, '..', 'entities');
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.entity.ts'))) {
      const source = readFileSync(join(dir, file), 'utf8');
      const m = /@Entity\((?:'(\w+)')?[\s\S]*?export class (\w+)/.exec(source);
      // A bare `@Entity()` takes TypeORM's default name: the class in snake case.
      if (m) tables.set(m[1] ?? m[2].replace(/(?!^)([A-Z])/g, '_$1').toLowerCase(), m[2]);
    }
    const { controller, repos, manager, txQuery, steps } = make();
    await controller.deleteUserData(USER, SECRET);

    const ran = new Set<string | undefined>();
    for (const [sql] of [...manager.query.mock.calls, ...txQuery.mock.calls]) {
      ran.add(tables.get(/DELETE FROM "?(\w+)/.exec(sql)?.[1] ?? ''));
    }
    for (const [entity] of manager.delete.mock.calls as unknown as Array<[{ name: string }]>) {
      ran.add(entity.name);
    }
    const byRepo = {
      otp: 'OneTimeKeyPackage',
      interval: 'GroupMembershipInterval',
      pin: 'PinVerifier',
      revoked: 'RevokedDevice',
      groupMember: 'GroupMember',
      queued: 'QueuedMessage',
    } as const;
    for (const [name, entity] of Object.entries(byRepo)) {
      if (repos[name as keyof typeof byRepo].delete.mock.calls.length > 0) ran.add(entity);
    }
    if (steps.includes('keyPackages')) ran.add('KeyPackage');

    const declared = Object.entries(ACCOUNT_ERASURE_COVERAGE)
      .filter(([, d]) => d.action === 'delete')
      .map(([column]) => column.split('.')[0]);
    expect(declared.filter((e) => !ran.has(e) && !(e in elsewhere))).toEqual([]);
  });

  it('cuts a group the account is named in only by an eviction row - a departure in progress', async () => {
    const { controller, messagingService } = make({ evictionGroups: ['g-departing'] });
    await controller.deleteUserData(USER, SECRET);

    // The cut moves that group's seat generation, the one thing left to refuse an earlier claim.
    expect(messagingService.eraseSeats).toHaveBeenCalledWith('g-departing', USER);
  });

  it('deletes the key packages before it reads which groups to cut, and cuts each before the last delete', async () => {
    // A writer holding a key package makes its delete wait, so the discovery that follows reads
    // every row such a writer wrote; each group's rows then go with their routes, under the lock.
    // The roster goes before the sweep, so a registration re-seats nothing after it; the sweep then
    // finds nothing (no device reconnected meanwhile), and no device row is deleted outside a cut.
    const { controller, steps, messagingService } = make({ deviceGroups: ['g-1', 'g-2'] });
    await controller.deleteUserData(USER, SECRET);

    expect(steps).toEqual([
      'keyPackages',
      'discovery',
      'cut g-1',
      'cut g-2',
      'roster',
      'keyPackages',
      'sweep',
      'routes',
      'queuedFor',
      'rowsLeft',
    ]);
    expect(messagingService.eraseSeats).toHaveBeenCalledTimes(2);
  });

  it('a key package republished during the erasure is deleted again, and the seat it let in is cut with its routes', async () => {
    // The account reconnected after the first delete (a token still valid), its key package came
    // back, and a writer seated it in a group the discovery never saw. Deleting that row outside a
    // cut would leave its route and the key package behind.
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { controller, steps, messagingService } = make({
      deviceGroups: ['g-1'],
      lateGroups: ['g-late'],
      lateKeyPackages: 1,
    });
    await controller.deleteUserData(USER, SECRET);

    expect(steps).toEqual([
      'keyPackages',
      'discovery',
      'cut g-1',
      'roster',
      'keyPackages',
      'sweep',
      'cut g-late',
      'routes',
      'queuedFor',
      'rowsLeft',
    ]);
    expect(messagingService.eraseSeats).toHaveBeenLastCalledWith('g-late', USER);
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/republished 1 key package\(s\).*1 group\(s\) cut again, routes=2/)
    );
    warn.mockRestore();
  });

  it('cuts a group with no group row left through the same seat lock, rows and routes together', async () => {
    // Deleting its device rows outside a cut would leave its routes named by nothing,
    // for good, if the run stopped before a sweep.
    const { controller, messagingService } = make({ orphanGroups: ['g-orphan'] });
    await controller.deleteUserData(USER, SECRET);

    expect(messagingService.eraseSeats).toHaveBeenCalledWith('g-orphan', USER);
  });

  it("leaves a row written after the sweep's read for the final pass, and says so", async () => {
    // Deleting it here would leave its route with nothing to name it; the final pass's discovery
    // cuts it with its route.
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { controller, repos } = make({ leftRows: 1 });
    await controller.deleteUserData(USER, SECRET);

    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/1 device row\(s\).*left for the final pass/)
    );
    expect(repos.deviceGroup.delete).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('answers ok on an account with nothing left, which is what the final pass meets', async () => {
    const { controller } = make();
    await expect(controller.deleteUserData(USER, SECRET)).resolves.toEqual({ ok: true });
  });
});
