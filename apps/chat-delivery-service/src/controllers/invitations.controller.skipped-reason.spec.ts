/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, ForbiddenException, Logger } from '@nestjs/common';
import { InvitationsController } from './invitations.controller';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { GroupMember } from '../entities/group-member.entity';
import { Group } from '../entities/group.entity';
import { GroupInvite } from '../entities/group-invite.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import { MessagingService } from '../services/messaging.service';

/**
 * THE INVITER'S TYPED REASON REACHES THE SEAT (`POST mls/invitations/skipped`).
 *
 * The client classifies a refused KeyPackage from the openmls error VARIANT; this door stores that
 * closed wire name on the PENDING seat so the hourly stranded-seat report can partition on it. What
 * is pinned: an allowlist (an unknown reason is refused and never stored), a member-only door, a
 * write scoped to `pending` rows of the named group, and a log line for every refused branch.
 */
describe('InvitationsController - reportSkippedKeyPackages', () => {
  let controller: InvitationsController;
  let warn: jest.SpyInstance;
  const deviceGroupRepo = { update: jest.fn() };
  const groupMemberRepo = { findOne: jest.fn() };
  const emptyRepo = () => ({ find: jest.fn(), findOne: jest.fn() });
  const CALLER = 'user-caller';
  const GROUP = 'group-1';

  beforeEach(async () => {
    jest.clearAllMocks();
    groupMemberRepo.findOne.mockResolvedValue({
      userId: CALLER,
      groupId: GROUP,
      awaitingAdmission: false,
    });
    deviceGroupRepo.update.mockResolvedValue({ affected: 1 });
    const module: TestingModule = await Test.createTestingModule({
      controllers: [InvitationsController],
      providers: [
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: deviceGroupRepo },
        { provide: getRepositoryToken(GroupMember), useValue: groupMemberRepo },
        { provide: getRepositoryToken(Group), useValue: emptyRepo() },
        { provide: getRepositoryToken(GroupInvite), useValue: emptyRepo() },
        { provide: getRepositoryToken(KeyPackage), useValue: emptyRepo() },
        { provide: getRepositoryToken(RevokedDevice), useValue: emptyRepo() },
        { provide: getRepositoryToken(QueuedMessage), useValue: emptyRepo() },
        { provide: 'REDIS_CLIENT', useValue: {} },
        { provide: MessagingService, useValue: {} },
      ],
    }).compile();
    controller = module.get(InvitationsController);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('writes one reason per device, on pending rows of that group only', async () => {
    const res = await controller.reportSkippedKeyPackages(
      {
        groupId: GROUP,
        skipped: [
          { deviceId: 'web-1', reason: 'expired' },
          { deviceId: 'web-2', reason: 'expired' },
          { deviceId: 'web-3', reason: 'invalid-signature' },
        ],
      },
      CALLER
    );

    expect(deviceGroupRepo.update).toHaveBeenCalledTimes(2);
    const [where, set] = deviceGroupRepo.update.mock.calls[0];
    expect(where.groupId).toBe(GROUP);
    expect(where.status).toBe('pending');
    expect(set).toEqual({ skippedReason: 'expired' });
    expect(deviceGroupRepo.update.mock.calls[1][1]).toEqual({ skippedReason: 'invalid-signature' });
    expect(res.written).toBe(2);
  });

  it('refuses a reason outside the allowlist and stores nothing', async () => {
    await expect(
      controller.reportSkippedKeyPackages(
        { groupId: GROUP, skipped: [{ deviceId: 'web-1', reason: 'KeyPackage expired' }] },
        CALLER
      )
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(deviceGroupRepo.update).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('unknown_reason'));
  });

  it('refuses an empty or oversized list, logged', async () => {
    await expect(
      controller.reportSkippedKeyPackages({ groupId: GROUP, skipped: [] }, CALLER)
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('bad_list_size'));
  });

  it('refuses a caller who is not a member of the group', async () => {
    groupMemberRepo.findOne.mockResolvedValue(null);
    await expect(
      controller.reportSkippedKeyPackages(
        { groupId: GROUP, skipped: [{ deviceId: 'web-1', reason: 'expired' }] },
        CALLER
      )
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(deviceGroupRepo.update).not.toHaveBeenCalled();
  });

  it('counts a named device with no pending seat as unmatched, never creating one', async () => {
    deviceGroupRepo.update.mockResolvedValue({ affected: 0 });
    const res = await controller.reportSkippedKeyPackages(
      { groupId: GROUP, skipped: [{ deviceId: 'web-1', reason: 'expired' }] },
      CALLER
    );
    expect(res).toEqual({ written: 0, unmatched: 1 });
  });
});
