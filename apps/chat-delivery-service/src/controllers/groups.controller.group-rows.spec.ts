/// <reference types="jest" />

import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { GROUP_ROWS_MAX_GROUPS, GroupsController } from './groups.controller';
import { Group } from '../entities/group.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { GroupMember } from '../entities/group-member.entity';
import { MlsGroupInfo } from '../entities/mls-group-info.entity';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { MessagingService } from '../services/messaging.service';

/**
 * `POST /mls/group-rows` answers in ONE request what `GET /mls/groups/:id` answers per group - the
 * same shape per id, `{ found: false }` for an absent one - so a client with one distribution group
 * per community reads them all at once instead of one distinct address each.
 */
describe('GroupsController.getGroupRows - many group rows, one read, the single read shape', () => {
  let controller: GroupsController;
  let groupRepo: { find: jest.Mock; findOne: jest.Mock };
  let groupInfoRepo: { find: jest.Mock; findOne: jest.Mock };
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';

  beforeEach(async () => {
    groupRepo = { find: jest.fn(), findOne: jest.fn() };
    groupInfoRepo = { find: jest.fn(), findOne: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [GroupsController],
      providers: [
        { provide: getRepositoryToken(Group), useValue: groupRepo },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: {} },
        { provide: getRepositoryToken(GroupMember), useValue: {} },
        { provide: getRepositoryToken(MlsGroupInfo), useValue: groupInfoRepo },
        { provide: 'REDIS_CLIENT', useValue: {} },
        { provide: MessagingService, useValue: {} },
      ],
    })
      .overrideGuard(HeaderAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(GroupsController);
  });

  it('answers each id as the single read does, and spells an absent one { found: false }', async () => {
    const row = {
      id: A,
      name: null,
      isGroup: true,
      activeEpoch: 3,
      deletedAt: null,
      createdBy: 'u',
    };
    groupRepo.find.mockResolvedValue([row]);
    groupInfoRepo.find.mockResolvedValue([{ groupId: A, baseEpoch: 3 }]);
    groupRepo.findOne.mockResolvedValue(row);
    groupInfoRepo.findOne.mockResolvedValue({ groupId: A, baseEpoch: 3 });

    const batch = await controller.getGroupRows({ groupIds: [A, B, A] });
    const single = await controller.getGroup(A);

    expect(groupRepo.find).toHaveBeenCalledTimes(1);
    expect(batch.groups[A]).toEqual(single);
    expect(batch.groups[B]).toEqual({ found: false });
    expect(JSON.stringify(batch)).not.toContain('createdBy');
  });

  it('refuses a body that is not a list, an oversized list and a non-uuid id', async () => {
    await expect(
      controller.getGroupRows({ groupIds: 'x' } as unknown as { groupIds: string[] })
    ).rejects.toBeInstanceOf(BadRequestException);
    const tooMany = Array.from({ length: GROUP_ROWS_MAX_GROUPS + 1 }, () => A);
    await expect(controller.getGroupRows({ groupIds: tooMany })).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(controller.getGroupRows({ groupIds: ['not-a-uuid'] })).rejects.toBeInstanceOf(
      BadRequestException
    );
    expect(groupRepo.find).not.toHaveBeenCalled();
  });
});
