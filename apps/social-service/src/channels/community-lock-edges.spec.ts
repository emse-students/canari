import { Repository } from 'typeorm';
import { ChannelService, indexMembersByLowerId, rosterNames } from './channel.service';
import { Channel } from './entities/channel.entity';
import { ChannelMember } from './entities/channel-member.entity';
import { Workspace } from './entities/workspace.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { ChannelMessage } from './entities/channel-message.entity';
import { WorkspaceInvite } from './entities/workspace-invite.entity';
import { RedisService } from '../common/redis';

/**
 * THE CASE EDGES OF THE COMMUNITY REMOVAL LOCK (review of #2284, backlog "Edges of the community
 * removal lock").
 *
 * A roster entry is lowercased when written, but one written before the actor id was lowercased may
 * be mixed case, and a membership row keeps its id as written. Every compare is therefore
 * case-blind, and two membership rows differing only by case merge their roles.
 */
describe('case edges of the removal lock', () => {
  describe('rosterNames', () => {
    it('finds a mixed-case roster entry for a normalised id, and only that person', () => {
      expect(rosterNames(['Alice', 'bob'], 'alice')).toBe(true);
      expect(rosterNames(['Alice', 'bob'], 'bob')).toBe(true);
      expect(rosterNames(['Alice'], 'carol')).toBe(false);
      expect(rosterNames(null, 'alice')).toBe(false);
    });
  });

  describe('indexMembersByLowerId', () => {
    it('merges the roles of two rows differing only by case instead of keeping the last', () => {
      const index = indexMembersByLowerId([
        { userId: 'Alice', roleIds: ['r-admin'] },
        { userId: 'alice', roleIds: ['r-member'] },
        { userId: 'bob', roleIds: ['r-member'] },
      ]);
      expect(index.size).toBe(2);
      expect([...(index.get('alice')?.roleIds ?? [])].sort()).toEqual(['r-admin', 'r-member']);
      expect(index.get('bob')?.roleIds).toEqual(['r-member']);
    });

    it('does not mutate the rows it was given', () => {
      const rows = [
        { userId: 'Alice', roleIds: ['a'] },
        { userId: 'alice', roleIds: ['b'] },
      ];
      indexMembersByLowerId(rows);
      expect(rows[0].roleIds).toEqual(['a']);
    });
  });

  describe('a departure strips a mixed-case roster entry', () => {
    it('removes "Alice" when "alice" departs, and bumps the revision', async () => {
      const locked = {
        id: 'c1',
        isPrivate: true,
        writePolicy: 'everyone',
        allowedUsers: ['Alice', 'bob'],
        accessRevision: 1,
      };
      const service = new ChannelService(
        {} as unknown as Repository<Workspace>,
        {} as unknown as Repository<Channel>,
        {} as unknown as Repository<ChannelRole>,
        {} as unknown as Repository<ChannelMember>,
        {} as unknown as Repository<ChannelMessage>,
        {} as unknown as Repository<WorkspaceInvite>,
        {} as unknown as RedisService
      );
      const manager = {
        query: jest.fn().mockResolvedValue([]),
        getRepository: () => ({
          findOne: jest.fn().mockResolvedValue(locked),
          save: jest.fn((x: unknown) => Promise.resolve(x)),
        }),
      };
      const copy = { id: 'c1' } as Channel;
      await (
        service as unknown as {
          stripFromChannels: (m: unknown, c: Channel[], u: string) => Promise<void>;
        }
      ).stripFromChannels(manager, [copy], 'alice');
      expect(locked.allowedUsers).toEqual(['bob']);
      expect(locked.accessRevision).toBe(2);
      expect(copy.allowedUsers).toEqual(['bob']);
    });
  });
});
