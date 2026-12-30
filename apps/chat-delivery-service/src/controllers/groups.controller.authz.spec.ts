/// <reference types="jest" />

import { ConflictException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { FindOperator } from 'typeorm';
import { GroupsController } from './groups.controller';
import { InvitationsController } from './invitations.controller';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { Group } from '../entities/group.entity';
import { GroupMember } from '../entities/group-member.entity';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import * as avatarMedia from '../utils/group-avatar-media';

jest.mock('../utils/group-avatar-media', () => ({
  pinGroupAvatar: jest.fn(async () => true),
  releaseAvatarPin: jest.fn(async () => 'held'),
  queueAvatarRelease: jest.fn(async () => 'queued'),
  // The bounded write itself is specified in group-avatar-media.spec.ts; here it lands on update().
  writeGroupImageBounded: jest.fn(
    async (
      manager: { writeThrough: (...a: unknown[]) => unknown },
      groupId: string,
      id: string
    ) => {
      await manager.writeThrough({ id: groupId }, { imageMediaId: id });
      return null;
    }
  ),
  writeGroupImagePlain: jest.fn(
    async (
      manager: { writeThrough: (...a: unknown[]) => unknown },
      groupId: string,
      id: string | null
    ) => {
      await manager.writeThrough({ id: groupId }, { imageMediaId: id });
      return null;
    }
  ),
}));

/**
 * THE GROUP ROUTES ENFORCE MEMBERSHIP: a signed-in caller acts on a group only as an ADMITTED
 * member of it (`assertCallerActsOnGroup`).
 *
 * Each route is driven through the real check over in-memory tables, so what is measured is the
 * answer a caller gets, not that a helper was called: a member succeeds; a stranger, a removed
 * member and anybody asking about an absent or tombstoned group get the SAME 403 `NOT_A_MEMBER`
 * and nothing is written; a seat still awaiting admission gets the 409 its client waits on.
 */

const GROUP = '00000000-0000-4000-8000-00000000c0a3';
const MEMBER = 'u-member';
const STRANGER = 'u-stranger';
const WAITING = 'u-waiting';

type Seat = { groupId: string; userId: string; awaitingAdmission: boolean };
type DeviceRow = { groupId: string; userId: string; deviceId: string; status: string };
type GroupRow = {
  id: string;
  createdBy?: string | null;
  distributionWorkspaceId?: string | null;
  distributionChannelId?: string | null;
  kind?: string;
  deletedAt?: Date | null;
};

/**
 * One `where` clause against an in-memory row, with the two operators the routes use: `IsNull()`
 * (the tombstone filter) and `Not(x)` (a delete that spares active rows).
 */
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v instanceof FindOperator && v.type === 'isNull') return row[k] == null;
    if (v instanceof FindOperator && v.type === 'not') return row[k] !== v.value;
    return row[k] === v;
  });
}

/** The three tables the check reads, as plain arrays a test edits. */
function makeTables() {
  const tables = {
    groups: [{ id: GROUP }] as GroupRow[],
    seats: [
      { groupId: GROUP, userId: MEMBER, awaitingAdmission: false },
      { groupId: GROUP, userId: WAITING, awaitingAdmission: true },
    ] as Seat[],
    devices: [] as DeviceRow[],
  };
  const match =
    <T extends Record<string, unknown>>(where: Record<string, unknown>) =>
    (row: T) =>
      matches(row, where);
  const groupRepo = {
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return tables.groups.find(match<GroupRow>(where)) ?? null;
    }),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    find: jest.fn().mockResolvedValue([]),
    manager: {
      transaction: jest.fn(),
      getRepository: jest.fn(),
      writeThrough: (...a: unknown[]) => (groupRepo.update as jest.Mock)(...a),
    },
  };
  const seatRepo = {
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      const seat = tables.seats.find(match<Seat>(where));
      return seat ? { id: `${seat.groupId}:${seat.userId}`, ...seat } : null;
    }),
    count: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return tables.seats.filter(match<Seat>(where)).length;
    }),
  };
  const deviceRepo = {
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return tables.devices.find(match<DeviceRow>(where)) ?? null;
    }),
    count: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
      return tables.devices.filter(match<DeviceRow>(where)).length;
    }),
  };
  // The three tables by entity, as `manager.getRepository` hands them out; any other table the
  // tombstone sweeps is a stub that deletes nothing.
  const repoOf = (entity: unknown): object => {
    if (entity === Group) return groupRepo;
    if (entity === GroupMember) return seatRepo;
    if (entity === DeviceGroupMembership) return deviceRepo;
    return { delete: jest.fn().mockResolvedValue({ affected: 0 }) };
  };
  groupRepo.manager.getRepository.mockImplementation(repoOf);
  /**
   * A transaction that RUNS its callback over the same tables. `onSeatLock` runs when the seat lock
   * is taken - the instant a concurrent writer that held the lock would have committed.
   */
  const runTransactions = (onSeatLock: () => void = () => undefined) => {
    const tx = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('pg_advisory_xact_lock')) onSeatLock();
        return [];
      }),
      getRepository: (entity: unknown) => {
        const repo = repoOf(entity) as Record<string, unknown>;
        return { delete: jest.fn().mockResolvedValue({ affected: 0 }), ...repo };
      },
    };
    groupRepo.manager.transaction.mockImplementation(
      async (work: (m: typeof tx) => Promise<unknown>) => work(tx)
    );
    return tx;
  };
  return { tables, groupRepo, seatRepo, deviceRepo, runTransactions };
}

describe('the group routes enforce membership', () => {
  let t: ReturnType<typeof makeTables>;
  let groups: GroupsController;
  let redis: { del: jest.Mock; srem: jest.Mock; smembers: jest.Mock };

  beforeEach(() => {
    t = makeTables();
    redis = {
      del: jest.fn(),
      srem: jest.fn(),
      smembers: jest.fn().mockResolvedValue([]),
    };
    groups = new GroupsController(
      t.groupRepo as never,
      t.deviceRepo as never,
      t.seatRepo as never,
      {} as never,
      redis as never,
      {} as never
    );
    jest.spyOn(groups['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(groups['logger'], 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  /** Each route, called as `caller`, and whether it wrote anything. */
  const ROUTES = [
    {
      name: 'set the photo',
      handler: 'setGroupImage',
      call: (c: GroupsController, caller: string) =>
        c.setGroupImage(GROUP, { mediaId: 'media-1' }, caller),
      wrote: () => t.groupRepo.update.mock.calls.length > 0,
    },
    {
      name: 'clear the photo',
      handler: 'setGroupImage',
      call: (c: GroupsController, caller: string) =>
        c.setGroupImage(GROUP, { mediaId: null }, caller),
      wrote: () => t.groupRepo.update.mock.calls.length > 0,
    },
    {
      name: 'delete for everyone',
      handler: 'deleteGroup',
      call: (c: GroupsController, caller: string) => c.deleteGroup(GROUP, caller),
      wrote: () => t.groupRepo.manager.transaction.mock.calls.length > 0,
    },
  ];

  describe.each(ROUTES)('$name', ({ handler, call, wrote }) => {
    it('is carried out for an admitted member', async () => {
      // The delete's sweep is measured by `groupEnds.onePolicy.spec.ts`; here it only has to run.
      t.groupRepo.manager.transaction.mockResolvedValue({ counts: {}, sealedImages: [] });

      await expect(call(groups, MEMBER)).resolves.toBeDefined();
      expect(wrote()).toBe(true);
    });

    it('refuses a signed-in stranger with the 403 NOT_A_MEMBER, and writes nothing', async () => {
      const refusal = await call(groups, STRANGER).catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({ code: 'NOT_A_MEMBER' });
      expect(wrote()).toBe(false);
    });

    it('refuses a removed member exactly as a stranger', async () => {
      t.tables.seats = t.tables.seats.filter((s) => s.userId !== MEMBER);

      await expect(call(groups, MEMBER)).rejects.toBeInstanceOf(ForbiddenException);
      expect(wrote()).toBe(false);
    });

    it('answers a seat awaiting admission the 409 it waits on, never the 403 that retires', async () => {
      await expect(call(groups, WAITING)).rejects.toBeInstanceOf(ConflictException);
      expect(wrote()).toBe(false);
    });

    it('answers an absent group the same 403 as a stranger, so the route names no ids', async () => {
      t.tables.groups = [];

      await expect(call(groups, MEMBER)).rejects.toBeInstanceOf(ForbiddenException);
      expect(wrote()).toBe(false);
    });

    it('answers a tombstoned group that still holds a seat the same 403, and writes nothing', async () => {
      // The tombstone is read from `deletedAt` itself, not inferred from a purge having run.
      t.tables.groups = [{ id: GROUP, deletedAt: new Date() }];

      const refusal = await call(groups, MEMBER).catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({ code: 'NOT_A_MEMBER' });
      expect(wrote()).toBe(false);
    });

    it('refuses a key-distribution group to its own admitted member, and writes nothing', async () => {
      t.tables.groups = [{ id: GROUP, distributionWorkspaceId: 'ws-1' }];
      t.tables.seats = [];
      t.tables.devices = [{ groupId: GROUP, userId: MEMBER, deviceId: 'd-1', status: 'active' }];

      const refusal = await call(groups, MEMBER).catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({
        code: 'KEY_DISTRIBUTION_GROUP',
      });
      expect(wrote()).toBe(false);
    });

    it('answers a stranger to a key-distribution group NOT_A_MEMBER, naming nothing of its kind', async () => {
      t.tables.groups = [{ id: GROUP, distributionChannelId: 'ch-1' }];
      t.tables.seats = [];
      t.tables.devices = [{ groupId: GROUP, userId: MEMBER, deviceId: 'd-1', status: 'active' }];

      const refusal = await call(groups, STRANGER).catch((e: unknown) => e);

      expect((refusal as ForbiddenException).getResponse()).toMatchObject({ code: 'NOT_A_MEMBER' });
      expect(wrote()).toBe(false);
    });

    it('is still refused by the authentication guard before any of this', () => {
      const method = (GroupsController.prototype as unknown as Record<string, object>)[handler];
      expect(Reflect.getMetadata(GUARDS_METADATA, method)).toContain(HeaderAuthGuard);
    });
  });

  it('a replayed delete of a group already ended is the 403 the owed exit reads as done', async () => {
    // The tombstone purges every seat, the deleter's included. The client's replay of an exit it
    // still owes (`pendingGroupExits`) counts 403 and 404 as "already gone" and stops owing it.
    t.tables.groups = [{ id: GROUP }];
    t.tables.seats = [];

    const refusal = await groups.deleteGroup(GROUP, MEMBER).catch((e: unknown) => e);

    expect(refusal).toBeInstanceOf(ForbiddenException);
    expect((refusal as ForbiddenException).getStatus()).toBe(403);
    expect(t.groupRepo.manager.transaction).not.toHaveBeenCalled();
  });

  describe('a failed creation: the creator ends a group nobody holds a seat in', () => {
    // The client registers its seat after `POST mls/groups`; a failure between the two used to
    // leave a live row its cleanup delete could not end (403, no seat).
    beforeEach(() => {
      t.tables.groups = [{ id: GROUP, createdBy: MEMBER }];
      t.tables.seats = [];
      t.tables.devices = [{ groupId: GROUP, userId: MEMBER, deviceId: 'd-1', status: 'active' }];
    });

    it('the creator ends it, re-reading the roster under the seat lock', async () => {
      const tx = t.runTransactions();
      await expect(groups.deleteGroup(GROUP, MEMBER)).resolves.toEqual({ status: 'deleted' });
      expect(tx.query).toHaveBeenCalledWith(
        expect.stringContaining('pg_advisory_xact_lock('),
        expect.anything()
      );
      expect(t.groupRepo.update).toHaveBeenCalled();
    });

    it('another account holding a seat with no device - an invitation awaiting admission - is the 403', async () => {
      t.runTransactions();
      t.tables.seats = [{ groupId: GROUP, userId: STRANGER, awaitingAdmission: true }];

      const refusal = await groups.deleteGroup(GROUP, MEMBER).catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect(t.groupRepo.update).not.toHaveBeenCalled();
    });

    it('a seat written between the check and the tombstone refuses it under the lock, and nothing is ended', async () => {
      // The unlocked read saw nobody; the seat writer held the lock and committed before it was
      // granted. The tombstone must read the roster again, not trust the first read.
      t.runTransactions(() => {
        t.tables.seats.push({ groupId: GROUP, userId: STRANGER, awaitingAdmission: true });
      });

      const refusal = await groups.deleteGroup(GROUP, MEMBER).catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({ code: 'NOT_A_MEMBER' });
      expect(t.groupRepo.update).not.toHaveBeenCalled();
      expect(redis.del).not.toHaveBeenCalled();
    });

    it("another account's device joined between the check and the tombstone refuses it too", async () => {
      t.runTransactions(() => {
        t.tables.devices.push({
          groupId: GROUP,
          userId: STRANGER,
          deviceId: 'd-2',
          status: 'active',
        });
      });

      await expect(groups.deleteGroup(GROUP, MEMBER)).rejects.toBeInstanceOf(ForbiddenException);
      expect(t.groupRepo.update).not.toHaveBeenCalled();
    });

    it('anyone else is the 403, and nothing is written', async () => {
      const refusal = await groups.deleteGroup(GROUP, STRANGER).catch((e: unknown) => e);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({ code: 'NOT_A_MEMBER' });
      expect(t.groupRepo.manager.transaction).not.toHaveBeenCalled();
    });

    it('a group someone else entered takes the member check, even for its creator', async () => {
      t.tables.devices.push({
        groupId: GROUP,
        userId: STRANGER,
        deviceId: 'd-2',
        status: 'active',
      });
      await expect(groups.deleteGroup(GROUP, MEMBER)).rejects.toBeInstanceOf(ForbiddenException);
      expect(t.groupRepo.manager.transaction).not.toHaveBeenCalled();
    });

    it('a tombstoned group stays the 403 an owed exit reads as done', async () => {
      t.tables.groups = [{ id: GROUP, createdBy: MEMBER, deletedAt: new Date() }];
      await expect(groups.deleteGroup(GROUP, MEMBER)).rejects.toBeInstanceOf(ForbiddenException);
      expect(t.groupRepo.manager.transaction).not.toHaveBeenCalled();
    });

    it('?only=unseated still ends the unseated group of its creator', async () => {
      const tx = t.runTransactions();
      await expect(groups.deleteGroup(GROUP, MEMBER, undefined, 'unseated')).resolves.toEqual({
        status: 'deleted',
      });
      expect(tx.query).toHaveBeenCalled();
    });

    it('?only=unseated refuses a group the PEER holds a seat in, even for its creator: nothing is ended', async () => {
      // The client repair of a 409 must never end a real conversation: the ordinary member path
      // would, so the repair asks for the unseated shortcut ONLY.
      t.tables.seats = [{ groupId: GROUP, userId: STRANGER, awaitingAdmission: false }];
      t.tables.devices.push({
        groupId: GROUP,
        userId: STRANGER,
        deviceId: 'd-2',
        status: 'active',
      });
      t.runTransactions();

      const refusal = await groups
        .deleteGroup(GROUP, MEMBER, undefined, 'unseated')
        .catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect(t.groupRepo.update).not.toHaveBeenCalled();
    });

    it('?only=unseated refuses a seated member too, who may otherwise leave', async () => {
      t.tables.seats = [{ groupId: GROUP, userId: MEMBER, awaitingAdmission: false }];
      t.runTransactions();

      const refusal = await groups
        .deleteGroup(GROUP, MEMBER, undefined, 'unseated')
        .catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect(t.groupRepo.update).not.toHaveBeenCalled();
      expect(t.groupRepo.manager.transaction).not.toHaveBeenCalled();
    });

    it('a key-distribution group is never ended this way', async () => {
      t.tables.groups = [{ id: GROUP, createdBy: MEMBER, distributionWorkspaceId: 'ws-1' }];
      await expect(groups.deleteGroup(GROUP, MEMBER)).rejects.toBeInstanceOf(ForbiddenException);
      expect(t.groupRepo.manager.transaction).not.toHaveBeenCalled();
    });
  });

  describe('"Mes notes": the kind gate is asked only after the caller may end the group', () => {
    // An older build reads a self group as an ordinary one; its delete would end the notes on every
    // device, so a self group is ended only by a request that states `?kind=self`. But the kind is
    // asked AFTER the authorisation, so a stranger learns nothing about it.
    beforeEach(() => {
      t.tables.groups = [{ id: GROUP, createdBy: MEMBER, kind: 'self' }];
      t.tables.seats = [{ groupId: GROUP, userId: MEMBER, awaitingAdmission: false }];
      t.tables.devices = [{ groupId: GROUP, userId: MEMBER, deviceId: 'd-1', status: 'active' }];
    });

    it('a stranger gets NOT_A_MEMBER, never the kind refusal', async () => {
      for (const statedKind of [undefined, 'self']) {
        const refusal = await groups
          .deleteGroup(GROUP, STRANGER, statedKind)
          .catch((e: unknown) => e);
        expect((refusal as ForbiddenException).getResponse()).toMatchObject({
          code: 'NOT_A_MEMBER',
        });
      }
      expect(t.groupRepo.manager.transaction).not.toHaveBeenCalled();
    });

    it('its member without ?kind=self gets SELF_CONVERSATION_KIND_UNSTATED, and nothing ends', async () => {
      const refusal = await groups.deleteGroup(GROUP, MEMBER).catch((e: unknown) => e);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({
        code: 'SELF_CONVERSATION_KIND_UNSTATED',
      });
      expect(t.groupRepo.manager.transaction).not.toHaveBeenCalled();
    });

    it('its member stating ?kind=self ends it', async () => {
      t.groupRepo.manager.transaction.mockResolvedValue({ counts: {}, sealedImages: [] });
      await expect(groups.deleteGroup(GROUP, MEMBER, 'self')).resolves.toEqual({
        status: 'deleted',
      });
      expect(t.groupRepo.manager.transaction).toHaveBeenCalled();
    });

    it('its creator while nobody holds a seat is gated the same way', async () => {
      t.tables.seats = [];
      t.runTransactions();
      const refusal = await groups.deleteGroup(GROUP, MEMBER).catch((e: unknown) => e);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({
        code: 'SELF_CONVERSATION_KIND_UNSTATED',
      });
      expect(t.groupRepo.update).not.toHaveBeenCalled();
    });
  });

  it('a key-distribution group is never deleted for everyone here, whoever asks', async () => {
    t.tables.groups = [{ id: GROUP, distributionWorkspaceId: 'ws-1' }];
    t.tables.devices = [{ groupId: GROUP, userId: MEMBER, deviceId: 'd-1', status: 'active' }];

    for (const caller of [MEMBER, STRANGER, WAITING]) {
      await expect(groups.deleteGroup(GROUP, caller)).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(t.groupRepo.manager.transaction).not.toHaveBeenCalled();
    expect(redis.del).not.toHaveBeenCalled();
  });

  it('refuses a photo the caller did not upload: no write, nothing queued', async () => {
    (avatarMedia.queueAvatarRelease as jest.Mock).mockClear();
    (avatarMedia.pinGroupAvatar as jest.Mock).mockResolvedValueOnce(false);
    t.groupRepo.manager.transaction.mockResolvedValue({ counts: {}, sealedImages: [] });

    await expect(
      groups.setGroupImage(GROUP, { mediaId: 'media-9' }, MEMBER)
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(t.groupRepo.update).not.toHaveBeenCalled();
    expect(avatarMedia.queueAvatarRelease).not.toHaveBeenCalled();
  });

  it('RESERVES BEFORE THE WRITE: pin, write the row, release the pin, in that order', async () => {
    const order: string[] = [];
    let pinToken = '';
    (avatarMedia.pinGroupAvatar as jest.Mock).mockImplementationOnce(
      async (_user: string, _id: string, token: string) => {
        pinToken = token;
        order.push('pin');
        return true;
      }
    );
    (avatarMedia.releaseAvatarPin as jest.Mock).mockImplementationOnce(
      async (_id: string, token: string) => {
        order.push(token === pinToken ? 'release-same-token' : 'release-other-token');
        return 'held';
      }
    );
    t.groupRepo.update.mockImplementationOnce(async () => {
      order.push('write');
      return { affected: 1 };
    });
    await groups.setGroupImage(GROUP, { mediaId: 'media-2' }, MEMBER);
    expect(order).toEqual(['pin', 'write', 'release-same-token']);
  });

  it('a pin that was reaped before the release takes the write back and answers 403', async () => {
    (avatarMedia.releaseAvatarPin as jest.Mock).mockResolvedValueOnce('lost');
    await expect(
      groups.setGroupImage(GROUP, { mediaId: 'media-3' }, MEMBER)
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(t.groupRepo.update).toHaveBeenLastCalledWith(
      { id: GROUP, imageMediaId: 'media-3' },
      { imageMediaId: null, imageSealed: false, imageAt: null }
    );
  });

  it('a release that cannot be made takes the write back and rethrows', async () => {
    (avatarMedia.releaseAvatarPin as jest.Mock).mockRejectedValueOnce(
      new Error('media unreachable')
    );
    await expect(groups.setGroupImage(GROUP, { mediaId: 'media-4' }, MEMBER)).rejects.toThrow(
      'media unreachable'
    );
    expect(t.groupRepo.update).toHaveBeenLastCalledWith(
      { id: GROUP, imageMediaId: 'media-4' },
      { imageMediaId: null, imageSealed: false, imageAt: null }
    );
  });

  it('a failed row write releases the pin and rethrows (no pin is left behind)', async () => {
    (avatarMedia.releaseAvatarPin as jest.Mock).mockClear();
    t.groupRepo.update.mockRejectedValueOnce(new Error('db down'));
    await expect(groups.setGroupImage(GROUP, { mediaId: 'media-5' }, MEMBER)).rejects.toThrow(
      'db down'
    );
    expect(avatarMedia.releaseAvatarPin).toHaveBeenCalledTimes(1);
  });

  it('a group that is no key-distribution group keeps "any admitted member" for both routes', async () => {
    t.groupRepo.manager.transaction.mockResolvedValue({ counts: {}, sealedImages: [] });

    await expect(groups.setGroupImage(GROUP, { mediaId: null }, MEMBER)).resolves.toBeDefined();
    await expect(groups.deleteGroup(GROUP, MEMBER)).resolves.toBeDefined();
  });

  it('an unauthenticated call never reaches a route: the guard answers 401', () => {
    const request = { headers: {}, url: '/mls/groups/g-1', method: 'DELETE' };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as never;
    // A configured service: an unset secret is the guard's own 500, asked before any header.
    const previous = process.env.INTERNAL_SHARED_SECRET;
    process.env.INTERNAL_SHARED_SECRET = 'secret-for-the-guard-test';
    try {
      expect(() => new HeaderAuthGuard().canActivate(context)).toThrow(UnauthorizedException);
    } finally {
      if (previous === undefined) delete process.env.INTERNAL_SHARED_SECRET;
      else process.env.INTERNAL_SHARED_SECRET = previous;
    }
  });
});

describe('the device-membership deletions enforce who may end a row', () => {
  let t: ReturnType<typeof makeTables>;
  let invitations: InvitationsController;
  let transaction: jest.Mock;
  /** The device rows the transaction deleted, read off the same in-memory table. */
  let deleted: DeviceRow[];
  /**
   * Every statement the transaction ran, in order: `delete <table>` or `read <table>` (`+lock` when
   * it took a row lock). The order is the deadlock rule of `utils/seat-eviction.ts`.
   */
  let statements: string[];

  beforeEach(() => {
    t = makeTables();
    deleted = [];
    statements = [];
    const table = (entity: unknown) => (entity === DeviceGroupMembership ? 'devices' : 'queue');
    transaction = jest.fn(async (cb: (m: unknown) => Promise<unknown>) =>
      cb({
        getRepository: (entity: unknown) => ({
          findOne: jest.fn(
            async ({ where, lock }: { where: Record<string, unknown>; lock?: unknown }) => {
              statements.push(`read ${table(entity)}${lock ? '+lock' : ''}`);
              return t.tables.devices.find((r) => matches(r, where)) ?? null;
            }
          ),
          delete: jest.fn(async (where: Record<string, unknown>) => {
            statements.push(`delete ${table(entity)}`);
            if (entity !== DeviceGroupMembership) return { affected: 0 };
            const gone = t.tables.devices.filter((r) => matches(r, where));
            deleted.push(...gone);
            t.tables.devices = t.tables.devices.filter((r) => !matches(r, where));
            return { affected: gone.length };
          }),
        }),
      })
    );
    const deviceGroupRepo = {
      ...t.deviceRepo,
      find: jest.fn().mockResolvedValue([]),
      manager: { transaction },
    };
    invitations = new InvitationsController(
      deviceGroupRepo as never,
      t.seatRepo as never,
      t.groupRepo as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { srem: jest.fn().mockResolvedValue(1) } as never,
      {} as never
    );
    jest.spyOn(invitations['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(invitations['logger'], 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it("lets a person end their own device's row in a group", async () => {
    await expect(
      invitations.deleteDeviceMembership(STRANGER, 'd-1', GROUP, STRANGER)
    ).resolves.toMatchObject({ status: 'deleted' });
  });

  it('lets a person end their own ACTIVE device row in a group', async () => {
    t.tables.devices = [{ groupId: GROUP, userId: MEMBER, deviceId: 'd-1', status: 'active' }];

    await expect(
      invitations.deleteDeviceMembership(MEMBER, 'd-1', GROUP, MEMBER)
    ).resolves.toMatchObject({ status: 'deleted', affected: 1 });
    expect(deleted).toHaveLength(1);
  });

  it("lets an admitted member end another person's PENDING device row in that group", async () => {
    t.tables.devices = [{ groupId: GROUP, userId: STRANGER, deviceId: 'd-1', status: 'pending' }];

    await expect(
      invitations.deleteDeviceMembership(STRANGER, 'd-1', GROUP, MEMBER)
    ).resolves.toMatchObject({ status: 'deleted', affected: 1 });
    expect(deleted).toEqual([expect.objectContaining({ userId: STRANGER, status: 'pending' })]);
  });

  it('keeps the one delete order - queue, then device rows - and locks no device row first', async () => {
    // Locking the device row before the queue inverts the order every other departure takes, and
    // two such transactions deadlock (`utils/seat-eviction.ts`).
    t.tables.devices = [{ groupId: GROUP, userId: WAITING, deviceId: 'd-2', status: 'active' }];

    await invitations.deleteDeviceMembership(WAITING, 'd-2', GROUP, MEMBER).catch(() => undefined);

    expect(statements).toEqual(['delete queue', 'delete devices', 'read devices']);
  });

  it("refuses another user's row in a key-distribution group, whatever its status", async () => {
    t.tables.groups = [{ id: GROUP, distributionWorkspaceId: 'ws-1' }];
    t.tables.devices = [
      { groupId: GROUP, userId: MEMBER, deviceId: 'd-1', status: 'active' },
      { groupId: GROUP, userId: STRANGER, deviceId: 'd-9', status: 'pending' },
    ];

    const refusal = await invitations
      .deleteDeviceMembership(STRANGER, 'd-9', GROUP, MEMBER)
      .catch((e: unknown) => e);

    expect((refusal as ForbiddenException).getResponse()).toMatchObject({
      code: 'KEY_DISTRIBUTION_GROUP',
    });
    expect(transaction).not.toHaveBeenCalled();
  });

  it("refuses an admitted member ending another member's ACTIVE device row, and ends nothing", async () => {
    t.tables.devices = [{ groupId: GROUP, userId: WAITING, deviceId: 'd-2', status: 'active' }];

    const refusal = await invitations
      .deleteDeviceMembership(WAITING, 'd-2', GROUP, MEMBER)
      .catch((e: unknown) => e);

    expect(refusal).toBeInstanceOf(ForbiddenException);
    expect((refusal as ForbiddenException).getResponse()).toMatchObject({
      code: 'MEMBERSHIP_NOT_ALLOWED',
    });
    expect(deleted).toEqual([]);
    expect(t.tables.devices).toHaveLength(1);
  });

  it("refuses a stranger ending somebody else's device row, and ends nothing", async () => {
    await expect(
      invitations.deleteDeviceMembership(MEMBER, 'd-1', GROUP, STRANGER)
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it("refuses ending every row of another person's device, and ends nothing", async () => {
    await expect(
      invitations.deleteAllDeviceMemberships(MEMBER, 'd-1', STRANGER)
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('lets a person end every row of their own device', async () => {
    await expect(
      invitations.deleteAllDeviceMemberships(MEMBER, 'd-1', MEMBER)
    ).resolves.toMatchObject({ status: 'deleted' });
  });
});
