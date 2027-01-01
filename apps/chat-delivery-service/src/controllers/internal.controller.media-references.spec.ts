/// <reference types="jest" />

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { InternalController } from './internal.controller';
import { PushToken } from '../entities/push-token.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { OneTimeKeyPackage } from '../entities/one-time-key-package.entity';
import { Group } from '../entities/group.entity';
import { GroupMember } from '../entities/group-member.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import { PinVerifier } from '../entities/pin-verifier.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { RevokedDeviceGroup } from '../entities/revoked-device-group.entity';
import { GroupInvite } from '../entities/group-invite.entity';
import { GroupMembershipInterval } from '../entities/group-membership-interval.entity';
import { MessagingService } from '../services/messaging.service';

/**
 * The group-avatar half of the media classification pass (register C6): social-service asks which
 * candidate ids a `groups.imageMediaId` cites, so an avatar is never classified `ephemeral`.
 */
describe('InternalController - media references (group avatars)', () => {
  const SECRET = 'internal-secret-for-tests';
  const AVATAR = '11111111-1111-4111-8111-111111111111';
  const TOMBSTONED = '22222222-2222-4222-8222-222222222222';
  const UNCITED = '33333333-3333-4333-8333-333333333333';
  const LOWER_STORED = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const UPPER_STORED = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
  let controller: InternalController;

  beforeEach(async () => {
    const rows = [
      { imageMediaId: AVATAR, deletedAt: null },
      { imageMediaId: TOMBSTONED, deletedAt: new Date(0) },
      { imageMediaId: UPPER_STORED, deletedAt: null },
      { imageMediaId: LOWER_STORED, deletedAt: null },
      { imageMediaId: null, deletedAt: null },
    ];
    // The query is `LOWER("imageMediaId") = ANY(:lowered)`: the fake applies exactly that predicate.
    const groupRepo = {
      createQueryBuilder: () => {
        let lowered: string[] = [];
        let insensitive = false;
        const qb = {
          select: () => qb,
          where: (sql: string, params: { lowered: string[] }) => {
            insensitive = sql.includes('LOWER(');
            lowered = params.lowered;
            return qb;
          },
          getRawMany: async () =>
            rows
              .filter(
                (r) =>
                  r.imageMediaId &&
                  lowered.includes(insensitive ? r.imageMediaId.toLowerCase() : r.imageMediaId)
              )
              .map((r) => ({ id: r.imageMediaId })),
        };
        return qb;
      },
    };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [InternalController],
      providers: [
        { provide: getRepositoryToken(PushToken), useValue: {} },
        { provide: getRepositoryToken(KeyPackage), useValue: {} },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: {} },
        { provide: getRepositoryToken(Group), useValue: groupRepo },
        { provide: getRepositoryToken(GroupMember), useValue: {} },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: {} },
        { provide: getRepositoryToken(QueuedMessage), useValue: {} },
        { provide: getRepositoryToken(PinVerifier), useValue: {} },
        { provide: getRepositoryToken(RevokedDevice), useValue: {} },
        { provide: getRepositoryToken(RevokedDeviceGroup), useValue: {} },
        { provide: getRepositoryToken(GroupInvite), useValue: {} },
        { provide: getRepositoryToken(GroupMembershipInterval), useValue: {} },
        { provide: 'REDIS_CLIENT', useValue: {} },
        { provide: MessagingService, useValue: {} },
      ],
    }).compile();
    controller = module.get(InternalController);
    for (const level of ['debug', 'log', 'warn'] as const) {
      jest.spyOn(controller['logger'], level).mockImplementation(() => undefined);
    }
    Object.defineProperty(controller, 'secret', { value: SECRET, writable: true });
  });

  afterEach(() => jest.restoreAllMocks());

  it('answers the ids a group avatar cites, tombstoned groups included, and no other', async () => {
    const res = await controller.mediaReferences(SECRET, { ids: [AVATAR, TOMBSTONED, UNCITED] });
    expect([...res.cited].sort()).toEqual([AVATAR, TOMBSTONED]);
  });

  it('matches case-insensitively and answers in the CALLER spelling of each id', async () => {
    // Stored uppercase (setGroupImage accepts any case), asked lowercase as the pass does.
    const lower = UPPER_STORED.toLowerCase();
    await expect(controller.mediaReferences(SECRET, { ids: [lower] })).resolves.toEqual({
      cited: [lower],
    });
    // Stored lowercase, asked uppercase.
    const askedUpper = LOWER_STORED.toUpperCase();
    await expect(controller.mediaReferences(SECRET, { ids: [askedUpper] })).resolves.toEqual({
      cited: [askedUpper],
    });
  });

  it('answers nothing for an empty list', async () => {
    await expect(controller.mediaReferences(SECRET, { ids: [] })).resolves.toEqual({ cited: [] });
  });

  it('refuses a malformed or oversized list', async () => {
    await expect(controller.mediaReferences(SECRET, { ids: 'x' })).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(controller.mediaReferences(SECRET, { ids: [1] })).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(
      controller.mediaReferences(SECRET, { ids: Array(501).fill(AVATAR) })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('is internal-only', async () => {
    await expect(controller.mediaReferences('wrong', { ids: [AVATAR] })).rejects.toBeInstanceOf(
      ForbiddenException
    );
  });
});
