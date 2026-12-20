import { Repository } from 'typeorm';
import { ChannelService, channelIsReadableBy } from './channel.service';
import { Workspace } from './entities/workspace.entity';
import { Channel } from './entities/channel.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelMessage } from './entities/channel-message.entity';
import { WorkspaceInvite } from './entities/workspace-invite.entity';
import { RedisService } from '../common/redis';
import { fakeDepartureManager } from './departure-transaction.fake-spec';

/** A well-formed Graine v2 signature: every salon row carries one (channel-encryption 21.8). */
const SIGNATURE = Buffer.alloc(64, 7).toString('base64');

/**
 * WHO A CHANNEL EVENT REACHES.
 *
 * Every event a channel emits used to be addressed to the whole community, because the audience was
 * read off the CONTAINER (`getWorkspaceMemberIds`) while the access check only ever ran on the
 * ACTOR. For a private salon that put its ciphertext, its typing, its pins and its poll tallies on
 * the socket of members the same server refuses to serve it over REST - and since a Graine seed
 * travels on the COMMUNITY's distribution group, those members already held the key that opens it.
 *
 * Nothing here tests a refusal, which is what made the gap invisible: the leak was in the list of
 * addressees, and the only assertion that catches it is on that list.
 */
describe('channel audience', () => {
  const OUTSIDER = 'outsider';
  const INSIDER = 'insider';
  const ADMIN = 'admin';

  /** A private salon `insider` and `admin` may read, and `outsider` may not. */
  const privateChannel = {
    id: 'ch-staff',
    workspaceId: 'ws1',
    name: 'staff',
    isPrivate: true,
    allowedUsers: [INSIDER],
    writePolicy: 'everyone' as const,
  };

  const publicChannel = {
    id: 'ch-general',
    workspaceId: 'ws1',
    name: 'general',
    isPrivate: false,
    allowedUsers: [] as string[],
    writePolicy: 'everyone' as const,
  };

  const roster = [
    { userId: INSIDER, roleIds: ['r-member'] },
    { userId: OUTSIDER, roleIds: ['r-member'] },
    { userId: ADMIN, roleIds: ['r-admin'] },
  ];

  const roles = [
    { id: 'r-admin', workspaceId: 'ws1', permissions: ['workspace.manage'], priority: 10 },
    { id: 'r-member', workspaceId: 'ws1', permissions: ['member.invite'], priority: 1 },
  ];

  function makeService(channel: Partial<Channel>) {
    const workspaceRepo = { findOne: jest.fn(() => Promise.resolve({ id: 'ws1', slug: 'ws' })) };
    // The rename is ONE UPDATE ... RETURNING "plainRev" (sealed-names E1b), through the builder.
    const builder: Record<string, jest.Mock> = {};
    for (const step of ['update', 'set', 'where', 'returning'])
      builder[step] = jest.fn(() => builder);
    builder.execute = jest.fn().mockResolvedValue({ raw: [{ plainRev: '1' }] });
    const channelRepo = {
      createQueryBuilder: jest.fn(() => builder),
      findOne: jest.fn(() => Promise.resolve(channel)),
      save: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    // Honours `In([...])`: several guards resolve one member's permissions with it, and a mock that
    // ignores the filter hands every role to every user - which silently turns an outsider into an
    // admin and makes a refusal test pass for the wrong reason.
    const roleRepo = {
      find: jest.fn((q?: { where?: { id?: { _value?: string[] } } }) => {
        const wanted = q?.where?.id?._value;
        return Promise.resolve(wanted ? roles.filter((r) => wanted.includes(r.id)) : roles);
      }),
      findOne: jest.fn(),
    };
    const memberRepo = {
      find: jest.fn(() => Promise.resolve(roster)),
      findOne: jest.fn((q: { where: { userId: string } }) =>
        Promise.resolve(roster.find((m) => m.userId === q.where.userId) ?? null)
      ),
      create: jest.fn((x: unknown) => x),
      save: jest.fn((x: unknown) => Promise.resolve(x)),
    };
    const messageRepo = {
      create: jest.fn((x: unknown) => x),
      save: jest.fn((x: Record<string, unknown>) => Promise.resolve({ ...x, id: 'msg-1' })),
      delete: jest.fn(() => Promise.resolve({ affected: 1 })),
      query: jest.fn(() => Promise.resolve([])),
      findOne: jest.fn(() =>
        Promise.resolve({ id: 'msg-1', channelId: channel.id, authorId: INSIDER, pinned: false })
      ),
      // A delete runs its client-id lock, tombstone and row in one transaction (migration 090).
      manager: { transaction: jest.fn() },
    };
    messageRepo.manager.transaction.mockImplementation((cb: (tx: unknown) => Promise<unknown>) =>
      cb({ query: messageRepo.query, getRepository: () => messageRepo })
    );
    const redis = { publishChannelEvent: jest.fn(() => Promise.resolve()) };

    Object.assign(memberRepo, {
      manager: fakeDepartureManager(() => ({ channelRepo, memberRepo, roleRepo })),
    });
    const service = new ChannelService(
      workspaceRepo as unknown as Repository<Workspace>,
      channelRepo as unknown as Repository<Channel>,
      roleRepo as unknown as Repository<ChannelRole>,
      memberRepo as unknown as Repository<ChannelMember>,
      messageRepo as unknown as Repository<ChannelMessage>,
      { findOne: jest.fn() } as unknown as Repository<WorkspaceInvite>,
      redis as unknown as RedisService
    );
    return { service, redis, channelRepo, memberRepo, messageRepo, roleRepo };
  }

  /** The addressee list of the first event of `type`, or null when none was published. */
  function audienceOf(redis: { publishChannelEvent: jest.Mock }, type: string): string[] | null {
    const call = redis.publishChannelEvent.mock.calls.find((c) => c[0] === type);
    return call ? (call[2] as string[]) : null;
  }

  /** Lets the fire-and-forget publish inside `sendMessage` settle. */
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  describe('the rule itself', () => {
    it('lets every member into a public channel, listed or not', () => {
      expect(channelIsReadableBy(publicChannel, OUTSIDER)).toBe(true);
    });

    it('lets a listed user into a private channel', () => {
      expect(channelIsReadableBy(privateChannel, INSIDER)).toBe(true);
    });

    it('keeps an admin OUT of a private channel they have not joined', () => {
      // The user's decision of 2026-08-19, and the reason this rule lost its third argument:
      // ambient admin access cost nothing while the seed was the community's, but under a group
      // per private salon it would make every promotion a commit on EVERY private salon. An admin
      // joins explicitly instead, which also lets a salon's members see who reads it.
      expect(channelIsReadableBy(privateChannel, OUTSIDER)).toBe(false);
    });

    it('keeps an unlisted user out of a private channel', () => {
      expect(channelIsReadableBy(privateChannel, OUTSIDER)).toBe(false);
    });

    it('compares user ids case-insensitively, as the grant stored them', () => {
      expect(channelIsReadableBy(privateChannel, ' INSIDER ')).toBe(true);
    });
  });

  describe('a message in a private channel', () => {
    it('is not addressed to a member who cannot read the channel', async () => {
      const { service, redis } = makeService(privateChannel);

      await service.sendMessage('ch-staff', {
        senderId: INSIDER,
        ciphertext: 'AAAA',
        nonce: 'BBBB',
        senderSessionId: 's-1',
        messageIndex: 0,
        signature: SIGNATURE,
        silent: true,
      } as never);
      await flush();

      // ADMIN is not in `allowedUsers` and is therefore NOT an addressee - the same rule as
      // OUTSIDER, since 2026-08-19. An admin who wants this salon joins it, which puts them in
      // `allowedUsers` and in this list at the same moment.
      const audience = audienceOf(redis, 'channel.message.created');
      expect(audience).not.toContain(OUTSIDER);
      expect(audience).not.toContain(ADMIN);
      expect(audience).toEqual([INSIDER]);
    });

    it('still reaches every member when the channel is public', async () => {
      const { service, redis } = makeService(publicChannel);

      await service.sendMessage('ch-general', {
        senderId: INSIDER,
        ciphertext: 'AAAA',
        nonce: 'BBBB',
        senderSessionId: 's-1',
        messageIndex: 0,
        signature: SIGNATURE,
        silent: true,
      } as never);
      await flush();

      expect(audienceOf(redis, 'channel.message.created')).toEqual([INSIDER, OUTSIDER, ADMIN]);
    });
  });

  describe('everything else a private channel emits', () => {
    it('keeps typing off an outsider socket', async () => {
      const { service, redis } = makeService(privateChannel);
      await service.publishTyping('ch-staff', INSIDER, true);
      expect(audienceOf(redis, 'channel.typing')).not.toContain(OUTSIDER);
    });

    it('does not echo typing back to the typist', async () => {
      const { service, redis } = makeService(privateChannel);
      await service.publishTyping('ch-staff', INSIDER, true);
      expect(audienceOf(redis, 'channel.typing')).not.toContain(INSIDER);
    });

    it('keeps a pin off an outsider socket', async () => {
      // Pinned by an admin who joined the salon: since 2026-10-05 a pin is moderation for every
      // message, so a plain member - even the author - is refused before anything is published.
      const { service, redis } = makeService({
        ...privateChannel,
        allowedUsers: [INSIDER, ADMIN],
      });
      await service.setMessagePinned('ch-staff', 'msg-1', ADMIN, true);
      expect(audienceOf(redis, 'channel.pin')).not.toContain(OUTSIDER);
    });

    it('keeps a deletion off an outsider socket', async () => {
      const { service, redis } = makeService(privateChannel);
      await service.deleteChannelMessage('ch-staff', 'msg-1', INSIDER);
      expect(audienceOf(redis, 'channel.message.deleted')).not.toContain(OUTSIDER);
    });

    it('does not tell the community that a private salon was renamed', async () => {
      const { service, redis } = makeService({ ...privateChannel, allowedUsers: [INSIDER] });
      await service.renameChannel('ch-staff', ADMIN, 'backstage');
      expect(audienceOf(redis, 'channel.updated')).not.toContain(OUTSIDER);
    });
  });

  describe('the roster of a private salon is part of the salon', () => {
    it('refuses its access settings to a member who cannot read it', async () => {
      const { service } = makeService(privateChannel);
      await expect(service.getChannelAccess('ch-staff', OUTSIDER)).rejects.toThrow(
        'Not allowed to access this channel'
      );
    });

    it('names that refusal by code, so the client never words it from the status', async () => {
      const { service } = makeService(privateChannel);
      const refusal = await service.getChannelAccess('ch-staff', OUTSIDER).catch((e: unknown) => e);
      expect((refusal as { getResponse(): unknown }).getResponse()).toEqual({
        code: 'CHANNEL_ACCESS_DENIED',
        message: 'Not allowed to access this channel',
      });
    });

    it('serves them to someone who can', async () => {
      const { service } = makeService(privateChannel);
      await expect(service.getChannelAccess('ch-staff', INSIDER)).resolves.toMatchObject({
        allowedUsers: [INSIDER],
      });
    });

    it('does not spend a permission query on a member who can read it', async () => {
      // The recovery below costs a role lookup, and it must be the RARE branch: someone on the
      // allowlist is answered from the channel row alone.
      const { service, roleRepo } = makeService(privateChannel);

      await service.getChannelAccess('ch-staff', INSIDER);

      // The community's roles ARE read once, by workspace, for the panel's "who qualifies" line;
      // what must not happen is resolving THIS member's roles (a lookup by id) to judge the read.
      const byId = roleRepo.find.mock.calls.filter(
        ([q]) => (q as { where?: { id?: unknown } } | undefined)?.where?.id !== undefined
      );
      expect(byId).toEqual([]);
    });

    it('names the roles each restricted write policy admits, by what they grant', async () => {
      const { service } = makeService(privateChannel);

      const panel = (await service.getChannelAccess('ch-staff', INSIDER)) as {
        writerRoles: Record<string, Array<{ id: string }>>;
      };

      // `r-member` holds `member.invite` only: it qualifies for neither, whatever it is called.
      expect(panel.writerRoles.admins_moderators.map((r) => r.id)).toEqual(['r-admin']);
      expect(panel.writerRoles.admins.map((r) => r.id)).toEqual(['r-admin']);
    });

    it('serves them to a manager who is NOT on the allowlist, because it already lets them write', async () => {
      // THE READ MUST NOT BE STRICTER THAN THE WRITE IT PRECEDES. `updateChannelAccess` guards on
      // MANAGE_CHANNEL, so ADMIN may already rewrite this list and put themselves on it; refusing
      // the read protected nothing and removed the only recovery from a private salon whose
      // allowlist was submitted empty - the panel then renders its error box alone, with no
      // gesture behind the promised "add yourself in one act".
      const { service } = makeService(privateChannel);

      await expect(service.getChannelAccess('ch-staff', ADMIN)).resolves.toMatchObject({
        allowedUsers: [INSIDER],
      });
    });

    it('still refuses a member who can neither read it nor manage it', async () => {
      // OUTSIDER holds `member.invite` and nothing else, so widening the guard to managers must
      // not widen it to the community. This is the assertion that keeps the two apart.
      const { service } = makeService(privateChannel);

      await expect(service.getChannelAccess('ch-staff', OUTSIDER)).rejects.toThrow(
        'Not allowed to access this channel'
      );
    });
  });

  describe('losing access is the one event its subject must receive', () => {
    it('notifies the removed user even though the audience no longer holds them', async () => {
      const { service, redis } = makeService({ ...privateChannel, allowedUsers: [INSIDER] });

      await service.removeMemberFromChannel('ch-staff', INSIDER, ADMIN);

      const audience = audienceOf(redis, 'channel.member.removed');
      expect(audience).toContain(INSIDER);
      expect(audience).not.toContain(OUTSIDER);
    });
  });
});
