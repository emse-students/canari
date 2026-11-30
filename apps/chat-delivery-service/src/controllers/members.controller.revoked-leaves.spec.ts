/// <reference types="jest" />

import { BadRequestException, ForbiddenException, PayloadTooLargeException } from '@nestjs/common';
import { canonicalLeafIdentity } from '../utils/sanitize';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { UserThrottlerGuard } from '../guards/user-throttler.guard';
import {
  MembersController,
  REVOKED_LEAVES_LIMIT_PER_MINUTE,
  REVOKED_LEAVES_LIST_MAX,
  REVOKED_LEAVES_MAX_IDENTITIES,
} from './members.controller';

/**
 * `POST /mls/groups/:groupId/revoked-leaves` names which leaves of a tree belong to a revoked
 * device - for a KEY-DISTRIBUTION group too, which `group-rosters` never answers. It is asked only
 * by an admitted member, about identities it already sees, and answers an allowlist.
 */
describe('MembersController.getRevokedLeaves', () => {
  let groups: { findOne: jest.Mock };
  let devices: { findOne: jest.Mock; find: jest.Mock };
  let seats: { findOne: jest.Mock; find: jest.Mock };
  let revoked: { find: jest.Mock };
  let heldWhenRevoked: { find: jest.Mock };
  let controller: MembersController;

  beforeEach(() => {
    // A community key group, and the caller holds an active device row in it.
    groups = {
      findOne: jest.fn().mockResolvedValue({
        id: '00000000-0000-4000-8000-00000000c0a1',
        distributionWorkspaceId: 'ws-1',
        distributionChannelId: null,
      }),
    };
    devices = {
      findOne: jest
        .fn()
        .mockResolvedValue({ groupId: '00000000-0000-4000-8000-00000000c0a1', userId: 'alice' }),
      // The users bound to the group by a device row: alice and bob.
      find: jest.fn().mockResolvedValue([{ userId: 'alice' }, { userId: 'Bob' }]),
    };
    seats = { findOne: jest.fn().mockResolvedValue(null), find: jest.fn().mockResolvedValue([]) };
    revoked = {
      find: jest.fn().mockResolvedValue([{ userId: 'bob', deviceId: 'phone-1' }]),
    };
    // The key groups a revoked device held when its revocation purged its rows: none by default.
    heldWhenRevoked = { find: jest.fn().mockResolvedValue([]) };
    controller = new MembersController(
      seats as never,
      {} as never,
      groups as never,
      {} as never,
      devices as never,
      {} as never,
      {} as never,
      revoked as never,
      heldWhenRevoked as never,
      {} as never,
      {} as never
    );
    jest.spyOn(controller['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(controller['logger'], 'warn').mockImplementation(() => undefined);
  });

  it('names, as sent, exactly the leaves of a key group whose device is revoked', async () => {
    const got = await controller.getRevokedLeaves(
      '00000000-0000-4000-8000-00000000c0a1',
      { identities: ['alice:web-1', 'BOB:phone-1', 'bob:laptop-2'] },
      'alice'
    );

    // The user half without case, the device half exact; answered in the caller's own spelling.
    expect(got).toEqual({ revoked: ['BOB:phone-1'] });
    // ONE query, under the ban window.
    expect(revoked.find).toHaveBeenCalledTimes(1);
    expect(revoked.find.mock.calls[0][0].where.revokedAt).toBeDefined();
  });

  it('answers a REAL-LENGTH identity - longer than the generic 128 bound, which refused every one', async () => {
    // The shape `BaseMlsService.generateDeviceId` mints: a 64-hex user, and a device id embedding it.
    const bob = 'b0b'.padEnd(64, '7');
    const web = `${bob}:web-${bob}-mh9x2k1q-a7c3`;
    const tauri = `${bob}:tauri-${bob}-mh9x2k1q-0z9y`;
    expect(web.length).toBe(147);
    expect(tauri.length).toBe(149);
    devices.find.mockResolvedValue([{ userId: 'alice' }, { userId: bob }]);
    revoked.find.mockResolvedValue([{ userId: bob, deviceId: `tauri-${bob}-mh9x2k1q-0z9y` }]);

    const got = await controller.getRevokedLeaves(
      '00000000-0000-4000-8000-00000000c0a1',
      { identities: [web, tauri] },
      'alice'
    );

    expect(got).toEqual({ revoked: [tauri] });
  });

  it('answers nothing about a user bound to no device row or seat of this group', async () => {
    revoked.find.mockResolvedValue([{ userId: 'stranger', deviceId: 'lost-1' }]);

    const got = await controller.getRevokedLeaves(
      '00000000-0000-4000-8000-00000000c0a1',
      { identities: ['stranger:lost-1'] },
      'alice'
    );

    // A member of one group cannot read the revocations of people outside it.
    expect(got).toEqual({ revoked: [] });
    expect(revoked.find).not.toHaveBeenCalled();
    expect(devices.find.mock.calls[0][0].where.groupId).toBe(
      '00000000-0000-4000-8000-00000000c0a1'
    );
  });

  it('refuses a caller who holds no seat in the group, before reading any revocation', async () => {
    devices.findOne.mockResolvedValue(null);

    await expect(
      controller.getRevokedLeaves(
        '00000000-0000-4000-8000-00000000c0a1',
        { identities: ['bob:phone-1'] },
        'mallory'
      )
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(revoked.find).not.toHaveBeenCalled();
  });

  it('refuses a body that is not a list, or more than the cap', async () => {
    await expect(
      controller.getRevokedLeaves('00000000-0000-4000-8000-00000000c0a1', {}, 'alice')
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controller.getRevokedLeaves(
        '00000000-0000-4000-8000-00000000c0a1',
        { identities: 'bob:phone-1' },
        'alice'
      )
    ).rejects.toBeInstanceOf(BadRequestException);
    const tooMany = Array.from({ length: REVOKED_LEAVES_MAX_IDENTITIES + 1 }, (_, i) => `u:${i}`);
    await expect(
      controller.getRevokedLeaves(
        '00000000-0000-4000-8000-00000000c0a1',
        { identities: tooMany },
        'alice'
      )
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(revoked.find).not.toHaveBeenCalled();
  });

  it('SKIPS a crafted credential instead of refusing the batch - the other leaves are still answered', async () => {
    const warn = jest.spyOn(controller['logger'], 'warn');
    const crafted = [
      'bob:tauri:x',
      'bob',
      'mallory:dev 1',
      `mallory:d${String.fromCharCode(0xe9)}v`,
      `eve:${'d'.repeat(129)}`,
      '',
      42,
      null,
    ];

    const got = await controller.getRevokedLeaves(
      '00000000-0000-4000-8000-00000000c0a1',
      { identities: [...crafted, 'BOB:phone-1', 'alice:web-1'] },
      'alice'
    );

    expect(got).toEqual({ revoked: ['BOB:phone-1'] });
    // Said at warn, by count only - no identity in the line.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('asked=2 outside=0 revoked=1'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('malformed=8'));
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/mallory|eve:|dddd/);
  });

  it('says a batch of malformed identities alone, and reads nothing', async () => {
    const warn = jest.spyOn(controller['logger'], 'warn');

    await expect(
      controller.getRevokedLeaves(
        '00000000-0000-4000-8000-00000000c0a1',
        { identities: ['x:y:z'] },
        'alice'
      )
    ).resolves.toEqual({ revoked: [] });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('asked=0 malformed=1'));
    expect(revoked.find).not.toHaveBeenCalled();
    expect(devices.find).not.toHaveBeenCalled();
  });

  it('says a converged answer at debug, and a revoked or unbound leaf at log level', async () => {
    const log = jest.spyOn(controller['logger'], 'log');
    const debug = jest.spyOn(controller['logger'], 'debug').mockImplementation(() => undefined);

    await controller.getRevokedLeaves(
      '00000000-0000-4000-8000-00000000c0a1',
      { identities: ['alice:web-1'] },
      'alice'
    );
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('outside=0 revoked=0'));
    expect(log).not.toHaveBeenCalled();

    await controller.getRevokedLeaves(
      '00000000-0000-4000-8000-00000000c0a1',
      { identities: ['bob:phone-1'] },
      'alice'
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining('revoked=1'));

    await controller.getRevokedLeaves(
      '00000000-0000-4000-8000-00000000c0a1',
      { identities: ['stranger:x'] },
      'alice'
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining('outside=1 revoked=0'));
  });

  it('binds a user whose every device row here was purged only once a device of theirs is back', async () => {
    // THE BINDING IS THE DEVICE ROWS (a key group has no seats): a user with no row here is not
    // bound, and nothing about them is answered.
    devices.find.mockResolvedValue([{ userId: 'alice' }]);
    await expect(
      controller.getRevokedLeaves(
        '00000000-0000-4000-8000-00000000c0a1',
        { identities: ['bob:phone-1'] },
        'alice'
      )
    ).resolves.toEqual({ revoked: [] });

    // Their new install's row in the group - pending is enough - binds them again.
    devices.find.mockResolvedValue([{ userId: 'alice' }, { userId: 'bob' }]);
    await expect(
      controller.getRevokedLeaves(
        '00000000-0000-4000-8000-00000000c0a1',
        { identities: ['bob:phone-1'] },
        'alice'
      )
    ).resolves.toEqual({ revoked: ['bob:phone-1'] });
  });

  it("binds the EXACT device a revocation recorded as having held the group, and none of its user's others", async () => {
    // THE SOLE-DEVICE CASE: bob's only device was revoked, so its purge left him no row here - but
    // the purge recorded that THIS device held the key group (`dm_revoked_device_groups`).
    devices.find.mockResolvedValue([{ userId: 'alice' }]);
    heldWhenRevoked.find.mockResolvedValue([{ userId: 'bob', deviceId: 'phone-1' }]);
    revoked.find.mockResolvedValue([
      { userId: 'bob', deviceId: 'phone-1' },
      { userId: 'bob', deviceId: 'tablet-9' },
    ]);

    const got = await controller.getRevokedLeaves(
      '00000000-0000-4000-8000-00000000c0a1',
      { identities: ['BOB:phone-1', 'bob:tablet-9'] },
      'alice'
    );

    // The recorded device is answered (in the caller's spelling); bob's other revoked device was
    // never recorded here, so bob is not bound for it.
    expect(got).toEqual({ revoked: ['BOB:phone-1'] });
    expect(heldWhenRevoked.find.mock.calls[0][0].where.groupId).toBe(
      '00000000-0000-4000-8000-00000000c0a1'
    );
  });

  it('answers an empty list without reading the revocations', async () => {
    await expect(
      controller.getRevokedLeaves(
        '00000000-0000-4000-8000-00000000c0a1',
        { identities: [] },
        'alice'
      )
    ).resolves.toEqual({ revoked: [] });
    expect(revoked.find).not.toHaveBeenCalled();
  });
});

describe('POST /mls/groups/:groupId/revoked-leaves rate limit', () => {
  it('runs the user throttler after the guard that proves the user id, at its own limit', () => {
    const handler = Object.getOwnPropertyDescriptor(MembersController.prototype, 'getRevokedLeaves')
      ?.value as object;
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      HeaderAuthGuard,
      UserThrottlerGuard,
    ]);
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(
      REVOKED_LEAVES_LIMIT_PER_MINUTE
    );
  });
});

/**
 * A FAKE STORE THAT HONOURS THE QUERIES. The earlier mocks returned fixed rows whatever was asked, so
 * a `where` that named the wrong group, or a binding that was too wide, passed. Here every `find`
 * filters its rows by what it is ASKED (`In`, `MoreThan`, equality, an OR list), so the routes are
 * exercised against the data they would see.
 */
interface Row {
  userId: string;
  deviceId?: string;
  groupId?: string;
  revokedAt?: Date;
  status?: string;
}
type Where = Record<string, unknown>;

/** Code-point order, so `BOB` sorts before `bob` whatever the locale. */
const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function matches(row: Row, where: Where): boolean {
  return Object.entries(where).every(([key, want]) => {
    const have = (row as unknown as Where)[key];
    const op = want as { _type?: string; _value?: unknown } | null;
    if (op && typeof op === 'object' && op._type === 'in') {
      return (op._value as unknown[]).includes(have);
    }
    if (op && typeof op === 'object' && op._type === 'moreThan') {
      return (have as Date) > (op._value as Date);
    }
    return have === want;
  });
}

function fakeFind(rows: Row[]) {
  return {
    findOne: jest.fn(
      async ({ where }: { where: Where }) => rows.find((r) => matches(r, where)) ?? null
    ),
    find: jest.fn(async ({ where, take }: { where?: Where | Where[]; take?: number } = {}) => {
      const ors = Array.isArray(where) ? where : [where ?? {}];
      const found = rows.filter((r) => ors.some((w) => matches(r, w)));
      return take === undefined ? found : found.slice(0, take);
    }),
  };
}

describe('GET and POST /mls/groups/:groupId/revoked-leaves, against a store that honours the query', () => {
  const GROUP = '00000000-0000-4000-8000-00000000c0a1';
  const OTHER = '00000000-0000-4000-8000-00000000c0b2';
  const NOW = new Date();
  const YEARS = (n: number) => new Date(NOW.getTime() - n * 365 * 24 * 60 * 60 * 1000);

  function world(extra: { revoked?: Row[]; devices?: Row[]; seats?: Row[]; held?: Row[] } = {}) {
    const devices: Row[] = [
      { groupId: GROUP, userId: 'alice', deviceId: 'a-1', status: 'active' },
      { groupId: GROUP, userId: 'bob', deviceId: 'b-1', status: 'active' },
      // Carol holds ANOTHER group; her revoked device must never be named for this one.
      { groupId: OTHER, userId: 'carol', deviceId: 'c-1', status: 'active' },
      ...(extra.devices ?? []),
    ];
    const seats: Row[] = [{ groupId: GROUP, userId: 'sam' }, ...(extra.seats ?? [])];
    const held: Row[] = [...(extra.held ?? [])];
    const revoked: Row[] = [
      // Bob's revoked device, held here: named by the GET.
      { userId: 'bob', deviceId: 'b-1', revokedAt: NOW },
      // Bob's OTHER revoked device has no row in this group (its pending row was cleaned up, say):
      // the GET does not name it, but a client whose TREE holds it asks the POST, which binds Bob
      // through b-1's row and names it.
      { userId: 'bob', deviceId: 'b-old', revokedAt: NOW },
      // Carol's revoked device is in another group: never named.
      { userId: 'carol', deviceId: 'c-1', revokedAt: NOW },
      // Past the ban window: never named, even for a held device.
      { userId: 'alice', deviceId: 'a-1', revokedAt: YEARS(11) },
      ...(extra.revoked ?? []),
    ];
    const controller = new MembersController(
      fakeFind(seats) as never,
      {} as never,
      {
        findOne: jest.fn().mockResolvedValue({
          id: GROUP,
          distributionWorkspaceId: 'ws-1',
          distributionChannelId: null,
        }),
      } as never,
      {} as never,
      fakeFind(devices) as never,
      {} as never,
      {} as never,
      fakeFind(revoked) as never,
      fakeFind(held) as never,
      {} as never,
      {} as never
    );
    for (const level of ['log', 'warn', 'debug'] as const) {
      jest.spyOn(controller['logger'], level).mockImplementation(() => undefined);
    }
    return controller;
  }

  /**
   * WHAT A CLIENT DOES (`fetchRevokedLeaves` in `mlsDeliveryApi.ts`): asks the GET, keeps the leaves
   * of its tree the GET names, and asks the POST about the leaves the GET's `held` and `revoked` do
   * not cover - only those, and nothing when there are none. The client's key is `canonicalIdentity`
   * in `leafIdentity.ts`; both run `leaf-identity.cases.json`.
   */
  async function clientAsks(controller: MembersController, tree: string[]) {
    const answer = await controller.listRevokedLeaves(GROUP, 'alice');
    const named = new Set(answer.revoked.map((r) => `${r.userId}:${r.deviceId}`));
    const covered = new Set([...answer.held, ...named]);
    const viaGet = tree.filter((id) => named.has(canonicalLeafIdentity(id) ?? ''));
    const outside = tree.filter((id) => !covered.has(canonicalLeafIdentity(id) ?? ''));
    const viaPost =
      outside.length > 0
        ? (await controller.getRevokedLeaves(GROUP, { identities: outside }, 'alice')).revoked
        : [];
    return { viaGet, outside, union: [...viaGet, ...viaPost].sort(byCodePoint) };
  }

  async function wholeTreePost(controller: MembersController, tree: string[]) {
    return [
      ...(await controller.getRevokedLeaves(GROUP, { identities: tree }, 'alice')).revoked,
    ].sort(byCodePoint);
  }

  it('names only a revoked device among the group rows, and lists those rows', async () => {
    const got = await world().listRevokedLeaves(GROUP, 'alice');

    expect(got.revoked).toEqual([{ userId: 'bob', deviceId: 'b-1' }]);
    // The group's own device rows, and nothing of another group's.
    expect([...got.held].sort(byCodePoint)).toEqual(['alice:a-1', 'bob:b-1']);
  });

  it('GET plus the POST of what it does not cover equals the POST of the whole tree - bob:b-old included', async () => {
    const controller = world({
      revoked: [
        // The sole device of dave, purged with its rows: bound by the held-when-revoked record.
        { userId: 'dave', deviceId: 'd-1', revokedAt: NOW },
        // A seat holder's revoked device with no row here: the POST binds the whole user.
        { userId: 'sam', deviceId: 's-1', revokedAt: NOW },
      ],
      held: [{ groupId: GROUP, userId: 'dave', deviceId: 'd-1' }],
    });
    const tree = [
      'alice:a-1', // a row, not revoked (its old revocation is past the window)
      'BOB:b-1', // a row, revoked, mixed case
      'bob:b-old', // revoked, IN THE TREE, no row of its own - Bob is bound through b-1
      'dave:d-1', // held when revoked
      'bob:b-live', // not revoked, no row
      'sam:s-1', // a seat holder's revoked device
      'nobody:n-1', // bound to nothing here
    ];

    const { viaGet, outside, union } = await clientAsks(controller, tree);

    expect(viaGet).toEqual(['BOB:b-1', 'dave:d-1']);
    // The POST is asked about the uncovered leaves only.
    expect(outside).toEqual(['bob:b-old', 'bob:b-live', 'sam:s-1', 'nobody:n-1']);
    expect(union).toEqual(await wholeTreePost(controller, tree));
    expect(union).toEqual(['BOB:b-1', 'bob:b-old', 'dave:d-1', 'sam:s-1']);
  });

  it('the union equals the POST for every revoked leaf whose user is bound by a device row', async () => {
    const controller = world({
      devices: [{ groupId: GROUP, userId: 'erin', deviceId: 'e-1', status: 'pending' }],
      revoked: [
        { userId: 'erin', deviceId: 'e-1', revokedAt: NOW },
        { userId: 'erin', deviceId: 'e-2', revokedAt: NOW },
        { userId: 'bob', deviceId: 'b-2', revokedAt: NOW },
      ],
    });
    // Every revoked device of every user holding a row here, all in the tree.
    const tree = ['bob:b-1', 'bob:b-old', 'bob:b-2', 'erin:e-1', 'Erin:e-2'];

    const { union } = await clientAsks(controller, tree);

    expect(union).toEqual(await wholeTreePost(controller, tree));
    expect(union).toEqual([...tree].sort(byCodePoint));
  });

  it('never discloses a PENDING row: its device is out of `held` and its leaf is asked by POST', async () => {
    const controller = world({
      devices: [{ groupId: GROUP, userId: 'erin', deviceId: 'e-new', status: 'pending' }],
      revoked: [{ userId: 'erin', deviceId: 'e-new', revokedAt: NOW }],
    });

    const got = await controller.listRevokedLeaves(GROUP, 'alice');
    expect(got.held).not.toContain('erin:e-new');
    expect(got.revoked).not.toContainEqual({ userId: 'erin', deviceId: 'e-new' });

    // The POST still binds Erin through that pending row, as it always did.
    const { outside, union } = await clientAsks(controller, ['erin:e-new', 'bob:b-1']);
    expect(outside).toEqual(['erin:e-new']);
    expect(union).toEqual(['bob:b-1', 'erin:e-new']);
  });

  it('a row stored `Bob` pairs with its revocation stored `bob` (the canonical spelling)', async () => {
    const controller = world({
      devices: [{ groupId: GROUP, userId: 'Bob', deviceId: 'b-9', status: 'active' }],
      revoked: [{ userId: 'bob', deviceId: 'b-9', revokedAt: NOW }],
    });
    const tree = ['bob:b-9', 'BOB:b-1'];

    const got = await controller.listRevokedLeaves(GROUP, 'alice');
    expect(got.held).toContain('bob:b-9');
    expect(got.revoked).toContainEqual({ userId: 'bob', deviceId: 'b-9' });
    const { outside, union } = await clientAsks(controller, tree);
    expect(outside).toEqual([]);
    expect(union).toEqual(['BOB:b-1', 'bob:b-9']);
    expect(union).toEqual(await wholeTreePost(controller, tree));
  });

  it('the reverse - a row `frank`, a revocation stored `FRANK` - answers exactly what the POST answers', async () => {
    // A revocation is written under the guard's lowercased caller (`assertCallerOwnsUserId` demands
    // the target equal it), so `FRANK` is a spelling no writer produces. Both routes match the
    // stored spelling and its ASCII-lowercase form through the `(userId, deviceId)` index, never
    // `LOWER(column)`: neither reaches it, and the GET plus the POST stays the POST.
    const controller = world({
      devices: [{ groupId: GROUP, userId: 'frank', deviceId: 'f-1', status: 'active' }],
      revoked: [{ userId: 'FRANK', deviceId: 'f-1', revokedAt: NOW }],
    });
    const tree = ['Frank:f-1', 'frank:f-1', 'bob:b-1'];

    const { union } = await clientAsks(controller, tree);

    expect(union).toEqual(await wholeTreePost(controller, tree));
    expect(union).toEqual(['bob:b-1']);
  });

  it('asks no POST when every leaf of the tree has a row - the ordinary pass', async () => {
    const controller = world();
    const post = jest.spyOn(controller, 'getRevokedLeaves');

    const { viaGet, outside } = await clientAsks(controller, ['alice:a-1', 'bob:b-1']);

    expect(viaGet).toEqual(['bob:b-1']);
    expect(outside).toEqual([]);
    expect(post).not.toHaveBeenCalled();
  });

  it('the answer is bounded by the group rows, not by the revocation history of its users', async () => {
    const history = Array.from({ length: 500 }, (_, i) => ({
      userId: 'bob',
      deviceId: `retired-${i}`,
      revokedAt: NOW,
    }));
    const got = await world({ revoked: history }).listRevokedLeaves(GROUP, 'alice');

    // Five hundred retired rotations of a member are history, not this group's devices.
    expect(got.revoked).toEqual([{ userId: 'bob', deviceId: 'b-1' }]);
    expect(got.held).toHaveLength(2);
  });

  it('folds the user half as ASCII only, like the client and mls-core', async () => {
    const controller = world({
      devices: [{ groupId: GROUP, userId: 'ÄNNE', deviceId: 'x-1', status: 'active' }],
      revoked: [{ userId: 'ÄNNE', deviceId: 'x-1', revokedAt: NOW }],
    });

    const got = await controller.listRevokedLeaves(GROUP, 'alice');

    // `'ÄNNE'.toLowerCase()` would be 'änne'; the client's canonicalUserId keeps the 'Ä'.
    expect(got.held).toContain('Änne:x-1');
    expect(got.revoked).toContainEqual({ userId: 'Änne', deviceId: 'x-1' });
  });

  it('refuses, never truncates, a group over the bound', async () => {
    const devices = Array.from({ length: REVOKED_LEAVES_LIST_MAX + 1 }, (_, i) => ({
      groupId: GROUP,
      userId: 'sam',
      deviceId: `s-${i}`,
      status: 'active',
    }));
    const controller = world({ devices });
    const deviceFind = jest.spyOn(controller['deviceGroupRepo'], 'find');
    const log = jest.spyOn(controller['logger'], 'log');
    const warn = jest.spyOn(controller['logger'], 'warn');

    await expect(controller.listRevokedLeaves(GROUP, 'alice')).rejects.toBeInstanceOf(
      PayloadTooLargeException
    );
    // Read one row past the bound, never the whole table; said at log level - a designed path.
    expect(deviceFind).toHaveBeenCalledWith(
      expect.objectContaining({ take: REVOKED_LEAVES_LIST_MAX + 1 })
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining('refused 413'));
    expect(warn).not.toHaveBeenCalled();
  });

  it('refuses a caller with no seat in the group with 403, before reading any revocation', async () => {
    await expect(world().listRevokedLeaves(GROUP, 'mallory')).rejects.toBeInstanceOf(
      ForbiddenException
    );
  });

  it('says a converged answer at debug and a revoked one at log', async () => {
    const quiet = world();
    // Every revocation of a held device is past the ban window.
    (quiet as unknown as { revokedDeviceRepo: unknown }).revokedDeviceRepo = fakeFind([
      { userId: 'bob', deviceId: 'b-1', revokedAt: YEARS(11) },
    ]);
    const quietDebug = jest.spyOn(quiet['logger'], 'debug');
    const quietLog = jest.spyOn(quiet['logger'], 'log');
    const loud = world();
    const loudLog = jest.spyOn(loud['logger'], 'log');
    const loudDebug = jest.spyOn(loud['logger'], 'debug');

    expect((await quiet.listRevokedLeaves(GROUP, 'alice')).revoked).toEqual([]);
    expect(quietDebug).toHaveBeenCalledTimes(1);
    expect(quietLog).not.toHaveBeenCalled();

    await loud.listRevokedLeaves(GROUP, 'alice');
    expect(loudLog).toHaveBeenCalledTimes(1);
    expect(loudDebug).not.toHaveBeenCalled();
  });

  it('is guarded and throttled like the POST', () => {
    const handler = Object.getOwnPropertyDescriptor(
      MembersController.prototype,
      'listRevokedLeaves'
    )?.value as object;
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      HeaderAuthGuard,
      UserThrottlerGuard,
    ]);
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(
      REVOKED_LEAVES_LIMIT_PER_MINUTE
    );
  });
});
