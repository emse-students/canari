/// <reference types="jest" />

import { ForbiddenException } from '@nestjs/common';
import { InternalController } from './internal.controller';
import { MembersController, REVOKED_LEAVES_LIST_MAX } from './members.controller';
import { RevokedDeviceGroup } from '../entities/revoked-device-group.entity';

const SECRET = 'internal-secret-for-tests';
const G1 = '00000000-0000-4000-8000-0000000000a1';
const G2 = '00000000-0000-4000-8000-0000000000a2';

type Row = { groupId?: string; userId: string; deviceId: string };

/**
 * `POST internal/mls/revoked-leaves-lists` (weak-network audit C5): the member route's revocation
 * listing for several key groups in one call. What is pinned: it answers what the member route
 * answers (one reader behind both doors), a group past the row bound is carried not truncated, and
 * the route is secret-gated.
 */
describe('InternalController.revokedLeavesLists', () => {
  const devices: Row[] = [
    { groupId: G1, userId: 'alice', deviceId: 'a-1' },
    { groupId: G1, userId: 'Bob', deviceId: 'b-1' },
    { groupId: G2, userId: 'carol', deviceId: 'c-1' },
  ];
  const revoked: Row[] = [{ userId: 'bob', deviceId: 'b-1' }];
  let held: Row[];
  let controller: InternalController;
  let members: MembersController;

  beforeEach(() => {
    process.env.INTERNAL_SECRET = SECRET;
    held = [];
    const deviceGroupRepo = {
      find: jest.fn(async ({ where, take }: { where: { groupId: string }; take: number }) =>
        devices.filter((d) => d.groupId === where.groupId).slice(0, take)
      ),
      // The gate: an active device row of the caller in the group (`standingOnGroupOfKind`).
      findOne: jest.fn(async ({ where }: { where: { groupId: string; userId: string } }) =>
        devices.find(
          (d) =>
            d.groupId === where.groupId && d.userId.toLowerCase() === where.userId.toLowerCase()
        )
      ),
    };
    // Every group of the spec is a KEY group (it names its community).
    const groupRepo = { findOne: jest.fn(async () => ({ id: G1, distributionWorkspaceId: 'w' })) };
    const heldRepo = {
      find: jest.fn(async ({ where }: { where: { groupId: string } }) =>
        held.filter((d) => d.groupId === where.groupId)
      ),
    };
    const revokedRepo = {
      find: jest.fn(async () => revoked),
      manager: { getRepository: (e: unknown) => (e === RevokedDeviceGroup ? heldRepo : null) },
    };
    controller = new InternalController(
      {} as never,
      {} as never,
      {} as never,
      groupRepo as never,
      {} as never,
      deviceGroupRepo as never,
      {} as never,
      {} as never,
      revokedRepo as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      heldRepo as never
    );
    jest.spyOn(controller['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(controller['logger'], 'debug').mockImplementation(() => undefined);
    members = new MembersController(
      { findOne: jest.fn().mockResolvedValue({}), find: jest.fn() } as never,
      {} as never,
      { findOne: jest.fn().mockResolvedValue({ id: G1 }) } as never,
      {} as never,
      {
        findOne: jest.fn().mockResolvedValue({ groupId: G1, userId: 'alice' }),
        find: deviceGroupRepo.find,
      } as never,
      {} as never,
      {} as never,
      revokedRepo as never,
      heldRepo as never,
      {} as never,
      {} as never
    );
    jest.spyOn(members['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(members['logger'], 'debug').mockImplementation(() => undefined);
  });

  it('answers each group with the listing the member route answers for it', async () => {
    const got = await controller.revokedLeavesLists(SECRET, {
      groupIds: [G1, G2],
      userId: 'alice',
    });

    expect(got.items).toHaveLength(2);
    const first = got.items[0] as { groupId: string; revoked: unknown[]; held: string[] };
    expect(first.groupId).toBe(G1);
    expect(first.revoked).toEqual([{ userId: 'bob', deviceId: 'b-1' }]);
    expect([...first.held].sort()).toEqual(['alice:a-1', 'bob:b-1']);
    // ONE READER BEHIND BOTH DOORS: the member route says the same of the same group.
    const viaMember = await members.listRevokedLeaves(G1, 'alice');
    expect({ revoked: first.revoked, held: first.held }).toEqual(viaMember);
    // The other group's rows never leak into the first: carol's own question gets her own group.
    const hers = await controller.revokedLeavesLists(SECRET, { groupIds: [G2], userId: 'carol' });
    expect(hers.items[0]).toMatchObject({ groupId: G2, held: ['carol:c-1'] });
  });

  it('answers a group the user holds no device row in as notAdmitted, with NO held: the member route gate, per group', async () => {
    const got = await controller.revokedLeavesLists(SECRET, {
      groupIds: [G1, G2],
      userId: 'alice',
    });
    // alice holds a row in G1 only: carol's G2 roster is not hers to read.
    expect(got.items[0]).toMatchObject({ groupId: G1, held: expect.any(Array) });
    expect(got.items[1]).toEqual({ groupId: G2, notAdmitted: true });
    expect(JSON.stringify(got.items[1])).not.toContain('carol');
  });

  it('fails closed with no userId: every group is notAdmitted', async () => {
    jest.spyOn(controller['logger'], 'warn').mockImplementation(() => undefined);
    const got = await controller.revokedLeavesLists(SECRET, { groupIds: [G1, G2] });
    expect(got.items).toEqual([
      { groupId: G1, notAdmitted: true },
      { groupId: G2, notAdmitted: true },
    ]);
  });

  it('carries a group past the row bound as tooLarge instead of truncating it', async () => {
    const many = Array.from({ length: REVOKED_LEAVES_LIST_MAX + 1 }, (_, i) => ({
      groupId: G1,
      userId: `u${i}`,
      deviceId: 'd',
    }));
    devices.splice(0, devices.length, ...many, { groupId: G2, userId: 'u0', deviceId: 'c-1' });

    const got = await controller.revokedLeavesLists(SECRET, {
      groupIds: [G1, G2],
      userId: 'u0',
    });

    expect(got.items[0]).toEqual({ groupId: G1, tooLarge: true });
    expect(got.items[1]).toMatchObject({ groupId: G2, held: ['u0:c-1'] });
  });

  it('is secret-gated and reads a repeated id once', async () => {
    await expect(controller.revokedLeavesLists('wrong', { groupIds: [G1] })).rejects.toBeInstanceOf(
      ForbiddenException
    );
    const got = await controller.revokedLeavesLists(SECRET, {
      groupIds: [G1, G1],
      userId: 'alice',
    });
    expect(got.items).toHaveLength(1);
  });
});
