/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { MembersController, seatDeviceStates } from './members.controller';
import { UserThrottlerGuard } from '../guards/user-throttler.guard';
import { GroupMember } from '../entities/group-member.entity';
import { UserDismissedGroup } from '../entities/user-dismissed-group.entity';
import { Group } from '../entities/group.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { MlsGroupInfo } from '../entities/mls-group-info.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { RevokedDeviceGroup } from '../entities/revoked-device-group.entity';
import { HeaderAuthGuard } from '../guards/header-auth.guard';

/**
 * `GET mls/groups/:id/user-members` names, per seat, whether its user holds an ACTIVE device row in
 * that group (`hasDevice`): the group panel shows a seat with none muted (owner, 2026-11-19), and
 * the answer never drops the seat.
 */
describe('MembersController.getGroupUserMembers - hasDevice', () => {
  let controller: MembersController;
  let deviceRepo: { find: jest.Mock };

  beforeEach(async () => {
    deviceRepo = {
      find: jest.fn().mockResolvedValue([
        { userId: 'Alice', status: 'active', kickedAt: null },
        { userId: 'newbie', status: 'pending', kickedAt: null },
        { userId: 'kicked', status: 'pending', kickedAt: new Date() },
      ]),
    };
    const seats = [
      { id: 's1', groupId: 'g', userId: 'alice', awaitingAdmission: false },
      { id: 's2', groupId: 'g', userId: 'gone', awaitingAdmission: false },
      { id: 's3', groupId: 'g', userId: 'newbie', awaitingAdmission: false },
      { id: 's4', groupId: 'g', userId: 'kicked', awaitingAdmission: false },
    ];
    const groupMemberRepo = {
      findOne: jest.fn().mockResolvedValue(seats[0]),
      find: jest.fn().mockResolvedValue(seats),
    };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [MembersController],
      providers: [
        { provide: getRepositoryToken(GroupMember), useValue: groupMemberRepo },
        { provide: getRepositoryToken(UserDismissedGroup), useValue: {} },
        {
          provide: getRepositoryToken(Group),
          useValue: { findOne: jest.fn().mockResolvedValue(null) },
        },
        { provide: getRepositoryToken(KeyPackage), useValue: {} },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: deviceRepo },
        { provide: getRepositoryToken(QueuedMessage), useValue: {} },
        { provide: getRepositoryToken(RevokedDevice), useValue: {} },
        { provide: getRepositoryToken(RevokedDeviceGroup), useValue: {} },
        { provide: getRepositoryToken(MlsGroupInfo), useValue: {} },
        { provide: 'REDIS_CLIENT', useValue: {} },
        { provide: DataSource, useValue: { manager: { query: jest.fn().mockResolvedValue([]) } } },
      ],
    })
      .overrideGuard(UserThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(HeaderAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(MembersController);
    jest.spyOn(controller['logger'], 'log').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('names each seat active, joining or none, and keeps listing every one', async () => {
    const rows = await controller.getGroupUserMembers(
      '00000000-0000-4000-8000-000000000001',
      'alice'
    );

    expect(rows.map((r) => [r.userId, r.deviceState])).toEqual([
      ['alice', 'active'],
      ['gone', 'none'],
      ['newbie', 'joining'],
      ['kicked', 'none'],
    ]);
    expect(deviceRepo.find).toHaveBeenCalledTimes(1);
  });
});

describe('seatDeviceStates', () => {
  it('lets active win over a pending row of the same person, whatever the order or case', () => {
    const states = seatDeviceStates([
      { userId: 'Bob', status: 'pending', kickedAt: null },
      { userId: 'bob', status: 'active', kickedAt: null },
      { userId: 'BOB', status: 'pending', kickedAt: null },
    ]);

    expect(states.get('bob')).toBe('active');
  });
});
