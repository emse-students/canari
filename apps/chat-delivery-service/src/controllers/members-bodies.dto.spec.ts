import { BadRequestException } from '@nestjs/common';
import { parseBody } from '../testing/bodyPipe';
import {
  AddGroupMemberBodyDto,
  DeclineJoinRequestBodyDto,
  DismissGroupBodyDto,
  GroupRostersBodyDto,
  RevokedLeavesBodyDto,
} from './members-bodies.dto';

const refused = (p: Promise<unknown>) => expect(p).rejects.toBeInstanceOf(BadRequestException);

describe('members request bodies', () => {
  it('dismissGroup accepts a groupId, refuses a stray key', async () => {
    await expect(parseBody(DismissGroupBodyDto, { groupId: 'g' })).resolves.toBeDefined();
    await refused(parseBody(DismissGroupBodyDto, { groupId: 'g', userId: 'u' }));
  });

  it('addGroupMember accepts a userId, refuses a stray key', async () => {
    await expect(parseBody(AddGroupMemberBodyDto, { userId: 'u' })).resolves.toBeDefined();
    await refused(parseBody(AddGroupMemberBodyDto, { userId: 'u', admin: true }));
  });

  it('getGroupRosters accepts ids, refuses a stray key and a list past the leaf budget', async () => {
    const ok = await parseBody(GroupRostersBodyDto, { groupIds: ['a', 'b'] });
    expect(ok.groupIds).toEqual(['a', 'b']);
    await refused(parseBody(GroupRostersBodyDto, { groupIds: [], extra: 1 }));
    await refused(
      parseBody(GroupRostersBodyDto, { groupIds: Array.from({ length: 1001 }, () => 'g') })
    );
    // A wrong type reaches the handler and its typed 400.
    await expect(parseBody(GroupRostersBodyDto, { groupIds: 'x' })).resolves.toBeDefined();
  });

  it('getRevokedLeaves accepts identities, refuses a stray key and a list past the budget', async () => {
    await expect(parseBody(RevokedLeavesBodyDto, { identities: ['u:d'] })).resolves.toBeDefined();
    await refused(parseBody(RevokedLeavesBodyDto, { identities: [], extra: 1 }));
    await refused(
      parseBody(RevokedLeavesBodyDto, { identities: Array.from({ length: 1001 }, () => 'u:d') })
    );
  });

  it('declineJoinRequest accepts {} and a treeEpoch, refuses a stray key', async () => {
    await expect(parseBody(DeclineJoinRequestBodyDto, {})).resolves.toBeDefined();
    const ok = await parseBody(DeclineJoinRequestBodyDto, { treeEpoch: 7 });
    expect(ok.treeEpoch).toBe(7);
    await refused(parseBody(DeclineJoinRequestBodyDto, { treeEpoch: 7, extra: 1 }));
  });
});
