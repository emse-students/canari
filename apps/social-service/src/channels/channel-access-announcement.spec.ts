import { Logger } from '@nestjs/common';
import { Repository } from 'typeorm';
import { ChannelService } from './channel.service';
import { Workspace } from './entities/workspace.entity';
import { Channel } from './entities/channel.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelMessage } from './entities/channel-message.entity';
import { WorkspaceInvite } from './entities/workspace-invite.entity';
import { RedisService } from '../common/redis';
import { CHANNEL_PERMISSIONS } from './permissions';
import { fakeDepartureManager } from './departure-transaction.fake-spec';

/**
 * Telling a salon's audience that its write policy changed.
 *
 * MEASURED ON PRODUCTION 2026-08-20 (COMM-7), TWICE. The first run found the server refusing an
 * ordinary member correctly while the client offered a composer anyway; the fix taught the workspace
 * listing to answer `viewerCanWrite`, and the SECOND run failed identically - because a listing is
 * fetched once and the person changing the rule is not the person holding the stale one. Nothing
 * announced the change, so a member sitting in the salon kept their composer until they reloaded.
 *
 * THE DECISION TRAVELS, NEVER THE POLICY, and that is what forces the shape asserted here: one
 * payload cannot carry a per-viewer verdict, so the audience is SPLIT BY THE ANSWER. A client holds
 * none of the roles it would need to derive the verdict itself, so a broadcast carrying
 * `writePolicy` would be a rule with nobody able to apply it.
 */
describe('ChannelService.updateChannelAccess - announcing the new decision', () => {
  const WORKSPACE = 'ws-1';
  const CHANNEL = 'ch-1';
  const ADMIN = 'u-admin';
  const MEMBER = 'u-member';

  const ADMIN_ROLE = {
    id: 'r-admin',
    workspaceId: WORKSPACE,
    name: 'Administrateur',
    permissions: [CHANNEL_PERMISSIONS.MANAGE_WORKSPACE, CHANNEL_PERMISSIONS.MANAGE_CHANNEL],
  };
  const MEMBER_ROLE = {
    id: 'r-member',
    workspaceId: WORKSPACE,
    name: 'Membre',
    permissions: [] as string[],
  };

  function makeService() {
    const channel = {
      id: CHANNEL,
      workspaceId: WORKSPACE,
      name: 'general',
      isPrivate: false,
      allowedUsers: [] as string[],
      writePolicy: 'everyone' as string,
      distributionGroupId: null as string | null,
      accessRevision: 0,
    };
    const channelRepo = {
      findOne: jest.fn().mockResolvedValue(channel),
      find: jest.fn().mockResolvedValue([channel]),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      save: jest.fn((c: Record<string, unknown>) => Promise.resolve(c)),
    };
    const memberRepo = {
      findOne: jest.fn((opts: { where: { userId: string } }) =>
        Promise.resolve({
          workspaceId: WORKSPACE,
          userId: opts.where.userId,
          roleIds: [opts.where.userId === ADMIN ? ADMIN_ROLE.id : MEMBER_ROLE.id],
        })
      ),
      find: jest.fn().mockResolvedValue([
        { workspaceId: WORKSPACE, userId: ADMIN, roleIds: [ADMIN_ROLE.id] },
        { workspaceId: WORKSPACE, userId: MEMBER, roleIds: [MEMBER_ROLE.id] },
      ]),
      save: jest.fn((m: Record<string, unknown>) => Promise.resolve(m)),
    };
    const roleRepo = {
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([ADMIN_ROLE, MEMBER_ROLE]),
      save: jest.fn(),
    };
    const noop = { findOne: jest.fn(), find: jest.fn().mockResolvedValue([]) };
    const redis = { publishChannelEvent: jest.fn().mockResolvedValue(undefined) };

    Object.assign(memberRepo, {
      manager: fakeDepartureManager(() => ({ channelRepo, memberRepo, roleRepo })),
    });
    const service = new ChannelService(
      noop as unknown as Repository<Workspace>,
      channelRepo as unknown as Repository<Channel>,
      roleRepo as unknown as Repository<ChannelRole>,
      memberRepo as unknown as Repository<ChannelMember>,
      noop as unknown as Repository<ChannelMessage>,
      noop as unknown as Repository<WorkspaceInvite>,
      redis as unknown as RedisService
    );
    jest.spyOn(service['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
    return { service, redis, channel };
  }

  const previousSecret = process.env.INTERNAL_SECRET;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    // Making a salon private MINTS ITS GROUP, and that call is allowed to abort the change - so a
    // test about the announcement has to answer it or it fails on an unreachable key service
    // instead of on what it is asking about.
    process.env.INTERNAL_SECRET = 'internal-secret-for-tests';
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ groupId: 'g-1', created: true })),
      } as unknown as Response)
    ) as unknown as typeof fetch;
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (previousSecret === undefined) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = previousSecret;
  });

  /** Every `channel.updated` publish, as `[data, audience]` pairs. */
  const announcements = (redis: { publishChannelEvent: jest.Mock }) =>
    redis.publishChannelEvent.mock.calls
      .filter(([type]: [string]) => type === 'channel.updated')
      .map(([, data, audience]: [string, Record<string, unknown>, string[]]) => ({
        data,
        audience,
      }));

  it('sends each half of the audience its own verdict when writing is reserved', async () => {
    const { service, redis, channel } = makeService();

    await service.updateChannelAccess(CHANNEL, ADMIN, false, [], 'admins');

    expect(channel.writePolicy).toBe('admins');
    const sent = announcements(redis);
    const yes = sent.find((s) => s.data.viewerCanWrite === true);
    const no = sent.find((s) => s.data.viewerCanWrite === false);
    expect(yes?.audience).toEqual([ADMIN]);
    expect(no?.audience).toEqual([MEMBER]);
    // The channel is named, because the client applies the verdict to one sidebar row.
    expect(yes?.data).toMatchObject({ channelId: CHANNEL, workspaceId: WORKSPACE });
  });

  /**
   * A POLICY NOBODY IS EXCLUDED BY MUST NOT SEND AN EMPTY AUDIENCE. `publishChannelEvent` addresses
   * an event by naming its recipients, so an empty list is not "nobody" to every reader downstream -
   * and a publish with nothing to say is noise on a bus every connected client reads.
   */
  it('sends one announcement, not two, when the policy excludes nobody', async () => {
    const { service, redis } = makeService();

    await service.updateChannelAccess(CHANNEL, ADMIN, false, [], 'everyone');

    const sent = announcements(redis);
    expect(sent.length).toBe(1);
    expect(sent[0].data.viewerCanWrite).toBe(true);
    expect(sent[0].audience).toEqual([ADMIN, MEMBER]);
  });

  /**
   * THE AUDIENCE OF A PRIVATE SALON IS ITS ROSTER, and it is read AFTER the save - so somebody
   * excluded by the same call is not told what they may do in a salon they can no longer see.
   */
  it('addresses a salon it has just made private to its roster alone', async () => {
    const { service, redis } = makeService();

    await service.updateChannelAccess(CHANNEL, ADMIN, true, [ADMIN], 'everyone', 0);

    const sent = announcements(redis);
    expect(sent.length).toBe(1);
    expect(sent[0].audience).toEqual([ADMIN]);
    expect(sent[0].data).toMatchObject({ isPrivate: true, viewerCanWrite: true });
  });
});

/**
 * A CREATION IS A GRANT, AND IT HAS TO ANNOUNCE ITSELF LIKE EVERY OTHER GRANT HERE.
 *
 * MEASURED ON PRODUCTION 2026-08-21 (COMM-25). The owner's phone, unlocked and online, did a full
 * workspace load and joined the distribution group of all three private salons that existed at that
 * instant. A fourth was created nine seconds later and the phone never heard of it: the only ways
 * into a private salon's group are a full workspace load - post-login, the `online` event, a deep
 * link - and `channel.member.joined`, and `createChannel` published nothing at all.
 *
 * The three sibling grants (an accepted invite, an admin join, an added member) each publish to
 * `channelAudience` AFTER writing `allowedUsers`, so the newly-admitted person is inside the
 * audience rather than the one it misses. This asserts creation now does the same, and that the
 * audience is still derived from ACCESS - a private salon reaches its roster, a public one the
 * community.
 */
describe('ChannelService.createChannel - a creation is a grant', () => {
  const WORKSPACE = 'ws-1';
  const OWNER = 'u-admin';
  const MEMBER = 'u-member';

  const OWNER_ROLE = {
    id: 'r-admin',
    workspaceId: WORKSPACE,
    name: 'Administrateur',
    permissions: [CHANNEL_PERMISSIONS.MANAGE_WORKSPACE, CHANNEL_PERMISSIONS.MANAGE_CHANNEL],
  };

  function makeService() {
    const saved: Record<string, unknown>[] = [];
    const channelRepo = {
      maximum: jest.fn().mockResolvedValue(null),
      create: jest.fn((c: Record<string, unknown>) => ({ ...c })),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      save: jest.fn((c: Record<string, unknown>) => {
        const row = { ...c, id: 'ch-new' };
        saved.push(row);
        return Promise.resolve(row);
      }),
      findOne: jest.fn(),
      delete: jest.fn(),
    };
    const memberRepo = {
      findOne: jest.fn((opts: { where: { userId: string } }) =>
        Promise.resolve(
          opts.where.userId === OWNER
            ? { workspaceId: WORKSPACE, userId: OWNER, roleIds: [OWNER_ROLE.id] }
            : { workspaceId: WORKSPACE, userId: MEMBER, roleIds: [] }
        )
      ),
      find: jest.fn().mockResolvedValue([
        { workspaceId: WORKSPACE, userId: OWNER, roleIds: [OWNER_ROLE.id] },
        { workspaceId: WORKSPACE, userId: MEMBER, roleIds: [] },
      ]),
      save: jest.fn(),
    };
    const roleRepo = {
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([OWNER_ROLE]),
      save: jest.fn(),
    };
    const workspaceRepo = {
      findOne: jest.fn().mockResolvedValue({ id: WORKSPACE, slug: 'ws', name: 'Workspace' }),
      find: jest.fn().mockResolvedValue([]),
      save: jest.fn(),
    };
    const noop = { findOne: jest.fn(), find: jest.fn().mockResolvedValue([]) };
    const redis = { publishChannelEvent: jest.fn().mockResolvedValue(undefined) };

    Object.assign(memberRepo, {
      manager: fakeDepartureManager(() => ({ channelRepo, memberRepo, roleRepo })),
    });
    const service = new ChannelService(
      workspaceRepo as unknown as Repository<Workspace>,
      channelRepo as unknown as Repository<Channel>,
      roleRepo as unknown as Repository<ChannelRole>,
      memberRepo as unknown as Repository<ChannelMember>,
      noop as unknown as Repository<ChannelMessage>,
      noop as unknown as Repository<WorkspaceInvite>,
      redis as unknown as RedisService
    );
    jest.spyOn(service['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
    jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);
    return { service, redis };
  }

  const previousSecret = process.env.INTERNAL_SECRET;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    // A private salon MINTS ITS GROUP on the way through, and that call may abort the creation - so
    // it is answered here or the test fails on an unreachable key service instead of on the
    // announcement it is about.
    process.env.INTERNAL_SECRET = 'internal-secret-for-tests';
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ groupId: 'g-1', created: true })),
      } as unknown as Response)
    ) as unknown as typeof fetch;
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (previousSecret === undefined) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = previousSecret;
  });

  /** Every `channel.member.joined` publish, as `[data, audience]` pairs. */
  const joins = (redis: { publishChannelEvent: jest.Mock }) =>
    redis.publishChannelEvent.mock.calls
      .filter(([type]: [string]) => type === 'channel.member.joined')
      .map(([, data, audience]: [string, Record<string, unknown>, string[]]) => ({
        data,
        audience,
      }));

  /**
   * THE DEFECT ITSELF. The creator holds more than one device and only the one that made the salon
   * knows it exists; the audience is by USER, so naming them is what reaches the others.
   */
  it('announces a private salon to its roster, which is the creator alone', async () => {
    const { service, redis } = makeService();

    await service.createChannel({
      workspaceId: WORKSPACE,
      actorUserId: OWNER,
      name: 'c25',
      visibility: 'private',
    } as Parameters<typeof service.createChannel>[0]);

    const sent = joins(redis);
    expect(sent.length).toBe(1);
    expect(sent[0].audience).toEqual([OWNER]);
    expect(sent[0].data).toMatchObject({
      channelId: 'ch-new',
      channelName: 'c25',
      workspaceId: WORKSPACE,
      visibility: 'private',
      // A row drawn from this event knows its policy and its verdict, like a listed one.
      writePolicy: 'everyone',
      viewerCanWrite: true,
    });
  });

  it('answers the creator with the policy and their own verdict', async () => {
    const { service } = makeService();

    const created = await service.createChannel({
      workspaceId: WORKSPACE,
      actorUserId: OWNER,
      name: 'c26',
      visibility: 'public',
    } as Parameters<typeof service.createChannel>[0]);

    expect(created).toMatchObject({ writePolicy: 'everyone', viewerCanWrite: true });
  });

  /**
   * A RESTRICTED SALON HEARD OF LIVE: one payload cannot carry a per-viewer verdict, so the
   * announcement is split by the answer - the administrator is told yes, the plain member no.
   */
  it('splits a restricted salon announcement by who may write', async () => {
    const { service, redis } = makeService();
    const channel = {
      id: 'ch-adm',
      workspaceId: WORKSPACE,
      name: 'annonces',
      isPrivate: false,
      writePolicy: 'admins',
    };

    await (
      service as unknown as {
        announceSalonJoined: (c: unknown, d: unknown, a: string[]) => Promise<void>;
      }
    ).announceSalonJoined(channel, { channelId: 'ch-adm' }, [OWNER, MEMBER]);

    const sent = joins(redis);
    expect(sent).toEqual([
      {
        data: { channelId: 'ch-adm', writePolicy: 'admins', viewerCanWrite: true },
        audience: [OWNER],
      },
      {
        data: { channelId: 'ch-adm', writePolicy: 'admins', viewerCanWrite: false },
        audience: [MEMBER],
      },
    ]);
  });

  /**
   * THE NEGATIVE CONTROL ON THE AUDIENCE, and the half with no MLS consequence: a public salon has
   * no group of its own, so nothing fails to decrypt - it simply did not appear for anybody until
   * their next workspace load. An audience derived from access rather than from the container is
   * what makes the two answers differ.
   */
  it('announces a public salon to the whole community', async () => {
    const { service, redis } = makeService();

    await service.createChannel({
      workspaceId: WORKSPACE,
      actorUserId: OWNER,
      name: 'general',
      visibility: 'public',
    } as Parameters<typeof service.createChannel>[0]);

    const sent = joins(redis);
    expect(sent.length).toBe(1);
    expect(sent[0].audience).toEqual([OWNER, MEMBER]);
    expect(sent[0].data).toMatchObject({ visibility: 'public', channelName: 'general' });
  });
});

/**
 * A ROSTER EDIT IS A GRANT TOO, and it was the one grant in this file that announced nothing.
 *
 * `updateChannelAccess` computed who a save DROPS - and cut them off one line later - with no
 * counterpart for the people it ADDS. Entitlement and routing were therefore two acts, and only one
 * of them ever happened: the row said the person was allowed in, and nothing told their devices.
 *
 * MEASURED ON PRODUCTION 2026-08-25 (COMM-23): a salon flipped to private came out with ONE delivery
 * row at epoch 0, against two rows at epoch 1 on the create path - only the device that performed
 * the flip was ever on the new group.
 *
 * THREE POPULATIONS, TWO REASONS, and only the first is a diff. What makes the flip cases different
 * is that `allowedUsers` is evidence about who could SEE the salon and never about who is on its
 * group: on the way in that group has just been minted and holds nobody, on the way out it is gone
 * and the community's own takes over.
 */
describe('ChannelService.updateChannelAccess - a roster edit is a grant', () => {
  const WORKSPACE = 'ws-1';
  const CHANNEL = 'ch-1';
  const ADMIN = 'u-admin';
  const MEMBER = 'u-member';

  const ADMIN_ROLE = {
    id: 'r-admin',
    workspaceId: WORKSPACE,
    name: 'Administrateur',
    permissions: [CHANNEL_PERMISSIONS.MANAGE_WORKSPACE, CHANNEL_PERMISSIONS.MANAGE_CHANNEL],
  };

  /** The salon as it stands BEFORE the call - the whole variable these cases turn on. */
  function makeService(start: { isPrivate: boolean; allowedUsers: string[] }) {
    const channel = {
      id: CHANNEL,
      workspaceId: WORKSPACE,
      name: 'general',
      isPrivate: start.isPrivate,
      allowedUsers: [...start.allowedUsers],
      writePolicy: 'everyone' as string,
      distributionGroupId: start.isPrivate ? 'g-1' : (null as string | null),
      accessRevision: 0,
    };
    const channelRepo = {
      findOne: jest.fn().mockResolvedValue(channel),
      find: jest.fn().mockResolvedValue([channel]),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      save: jest.fn((c: Record<string, unknown>) => Promise.resolve(c)),
    };
    const memberRepo = {
      findOne: jest.fn((opts: { where: { userId: string } }) =>
        Promise.resolve({
          workspaceId: WORKSPACE,
          userId: opts.where.userId,
          roleIds: [ADMIN_ROLE.id],
        })
      ),
      find: jest.fn().mockResolvedValue([
        { id: 'm-admin', workspaceId: WORKSPACE, userId: ADMIN, roleIds: [ADMIN_ROLE.id] },
        { id: 'm-member', workspaceId: WORKSPACE, userId: MEMBER, roleIds: [] },
      ]),
      save: jest.fn(),
    };
    const roleRepo = {
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([ADMIN_ROLE]),
      save: jest.fn(),
    };
    const workspaceRepo = {
      findOne: jest.fn().mockResolvedValue({ id: WORKSPACE, slug: 'ws', name: 'Workspace' }),
      find: jest.fn().mockResolvedValue([]),
      save: jest.fn(),
    };
    const noop = { findOne: jest.fn(), find: jest.fn().mockResolvedValue([]) };
    const redis = { publishChannelEvent: jest.fn().mockResolvedValue(undefined) };

    const manager = fakeDepartureManager(() => ({ channelRepo, memberRepo, roleRepo }));
    Object.assign(memberRepo, { manager });
    const service = new ChannelService(
      workspaceRepo as unknown as Repository<Workspace>,
      channelRepo as unknown as Repository<Channel>,
      roleRepo as unknown as Repository<ChannelRole>,
      memberRepo as unknown as Repository<ChannelMember>,
      noop as unknown as Repository<ChannelMessage>,
      noop as unknown as Repository<WorkspaceInvite>,
      redis as unknown as RedisService
    );
    jest.spyOn(service['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
    jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);
    return { service, redis, channel, manager, memberRepo };
  }

  const previousSecret = process.env.INTERNAL_SECRET;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    // Minting and retiring a group both cross the key service. Answered here so a case about the
    // announcement fails on the announcement.
    process.env.INTERNAL_SECRET = 'internal-secret-for-tests';
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ groupId: 'g-1', created: true })),
      } as unknown as Response)
    ) as unknown as typeof fetch;
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (previousSecret === undefined) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = previousSecret;
  });

  /** Every `channel.member.joined` publish, as `[data, audience]` pairs. */
  const joins = (redis: { publishChannelEvent: jest.Mock }) =>
    redis.publishChannelEvent.mock.calls
      .filter(([type]: [string]) => type === 'channel.member.joined')
      .map(([, data, audience]: [string, Record<string, unknown>, string[]]) => ({
        data,
        audience,
      }));

  /**
   * A MEMBER DROPPED FROM A PRIVATE SALON IS EVICTED TWICE: before the save (which may abort it), and
   * again once the save has removed them from `allowedUsers` - the eviction chat-delivery orders a
   * racing external commit's activation against (channel-encryption, "WP-21").
   */
  it('evicts a dropped member before the save and again after it', async () => {
    const { service } = makeService({ isPrivate: true, allowedUsers: [ADMIN, MEMBER] });
    const order: string[] = [];
    (global.fetch as unknown as jest.Mock).mockImplementation(
      (url: unknown, init?: { method?: string }) => {
        if (init?.method === 'DELETE' && String(url).includes(`/members/${MEMBER}`)) {
          order.push(
            String(url).includes('phase=after_roster_write&departure=3') ? 'settle' : 'evict'
          );
        }
        // The first eviction begins departure 3 and names it.
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () =>
            Promise.resolve(
              JSON.stringify({
                evicted: true,
                memberships: 1,
                queued: 0,
                routes: 1,
                groupId: 'g-chan',
                departure: 3,
              })
            ),
        } as unknown as Response);
      }
    );
    const channelRepo = service['channelRepo'] as unknown as { save: jest.Mock };
    channelRepo.save.mockImplementation((c: Record<string, unknown>) => {
      order.push('save');
      return Promise.resolve(c);
    });

    await service.updateChannelAccess(CHANNEL, ADMIN, true, [ADMIN], undefined, 0);

    // One departure: the save is its roster write, and the second eviction settles departure 3.
    expect(order).toEqual(['evict', 'save', 'settle']);
  });

  it('drops the "named you" entries of a member a roster edit removes, in the same save', async () => {
    const { service } = makeService({ isPrivate: true, allowedUsers: [ADMIN, MEMBER] });

    await service.updateChannelAccess(CHANNEL, ADMIN, true, [ADMIN], undefined, 0);

    const { mentionDrops } = (
      service['memberRepo'] as unknown as {
        manager: { mentionDrops: { params: unknown[] }[] };
      }
    ).manager;
    // Everyone NOT on the new roster loses their entries of this salon.
    expect(mentionDrops).toEqual([{ params: [CHANNEL, [ADMIN]] }]);
  });

  it('a salon going public takes no entry from anybody', async () => {
    const { service } = makeService({ isPrivate: true, allowedUsers: [ADMIN] });

    await service.updateChannelAccess(CHANNEL, ADMIN, false, [], undefined, 0);

    const { mentionDrops } = (
      service['memberRepo'] as unknown as {
        manager: { mentionDrops: { params: unknown[] }[] };
      }
    ).manager;
    expect(mentionDrops).toEqual([]);
  });

  it('announces a private salon to the member a roster edit just added, and to nobody else', async () => {
    const { service, redis } = makeService({ isPrivate: true, allowedUsers: [ADMIN] });

    await service.updateChannelAccess(CHANNEL, ADMIN, true, [ADMIN, MEMBER], undefined, 0);

    const sent = joins(redis);
    expect(sent.length).toBe(1);
    expect(sent[0].audience).toEqual([MEMBER]);
    expect(sent[0].data).toMatchObject({
      channelId: CHANNEL,
      workspaceId: WORKSPACE,
      visibility: 'private',
    });
  });

  /**
   * A BADGE COUNTS WHAT ARRIVED FOR YOU (owner, 2026-11-16, principle 3): whoever this save lets see
   * a salon's past has their private unread floor raised to the save, in its transaction, and nobody
   * else - going private gains nobody, they all saw it. The rows they will write are locked
   * `FOR UPDATE`, in id order, so two such saves never each upgrade a shared lock on the same row.
   */
  it.each([
    ['a private salon adds a name', true, [ADMIN], true, [ADMIN, MEMBER], ['m-member']],
    ['a private salon goes public', true, [ADMIN], false, [], ['m-member']],
    ['a public salon goes private', false, [], true, [ADMIN, MEMBER], []],
    ['the roster does not move', true, [ADMIN], true, [ADMIN], []],
  ])(
    'floors the unread count of whoever gains sight when %s',
    async (_case, wasPrivate, before, isPrivate, roster, floored) => {
      const { service, manager, memberRepo } = makeService({
        isPrivate: wasPrivate,
        allowedUsers: before,
      });

      await service.updateChannelAccess(CHANNEL, ADMIN, isPrivate, roster, undefined, 0);

      expect(manager.floors).toEqual(
        floored.length > 0 ? [{ channelId: CHANNEL, memberIds: floored }] : []
      );
      const lockedRead = memberRepo.find.mock.calls
        .map(([opts]: [{ lock?: unknown }]) => opts)
        .find((opts: { lock?: unknown }) => opts.lock !== undefined);
      expect(lockedRead).toMatchObject({
        order: { id: 'ASC' },
        lock: { mode: floored.length > 0 ? 'pessimistic_write' : 'pessimistic_read' },
      });
    }
  );

  /**
   * THE COMM-23 CASE. Both users could already see the salon, so nothing is gained in access terms
   * and diffing the rosters would announce to nobody. The group was minted seconds ago and holds no
   * leaf but the flipper's, which is why the whole roster is addressed rather than the difference.
   */
  it('announces to the WHOLE roster when a public salon becomes private', async () => {
    const { service, redis } = makeService({ isPrivate: false, allowedUsers: [] });

    await service.updateChannelAccess(CHANNEL, ADMIN, true, [ADMIN, MEMBER], undefined, 0);

    const sent = joins(redis);
    expect(sent.length).toBe(1);
    expect(sent[0].audience).toEqual([ADMIN, MEMBER]);
    expect(sent[0].data).toMatchObject({ visibility: 'private' });
  });

  /**
   * THE FLIP GRANTS WHOEVER MADE IT, as a creation does. The panel offers the allowlist only once
   * the salon IS private, so the flip always arrives empty - and an empty private salon is one
   * nobody can open, its maker included.
   */
  it('grants the actor, and announces to them, when a public salon is made private with no roster', async () => {
    const { service, redis, channel } = makeService({ isPrivate: false, allowedUsers: [] });

    await service.updateChannelAccess(CHANNEL, ADMIN, true, []);

    expect(channel.allowedUsers).toEqual([ADMIN]);
    const sent = joins(redis);
    expect(sent.length).toBe(1);
    expect(sent[0].audience).toEqual([ADMIN]);
  });

  /**
   * THE MIRROR IMAGE, with no MLS consequence and a screen consequence all the same: the salon does
   * not exist for these people, and `channel.updated` maps over the rows a client already holds
   * without ever creating one.
   */
  it('announces to the community members who could not see a salon before it became public', async () => {
    const { service, redis } = makeService({ isPrivate: true, allowedUsers: [ADMIN] });

    await service.updateChannelAccess(CHANNEL, ADMIN, false, []);

    const sent = joins(redis);
    expect(sent.length).toBe(1);
    expect(sent[0].audience).toEqual([MEMBER]);
    expect(sent[0].data).toMatchObject({ visibility: 'public' });
  });

  /**
   * A SAVE THAT LET NOBODY IN SENDS NOTHING. `publishChannelEvent` addresses an event by naming its
   * recipients, so an empty list is not "nobody" to every reader downstream - and the settings panel
   * saves whether or not the roster moved.
   */
  it('says nothing when the roster did not move', async () => {
    const { service, redis } = makeService({ isPrivate: true, allowedUsers: [ADMIN] });

    await service.updateChannelAccess(CHANNEL, ADMIN, true, [ADMIN], 'admins');

    expect(joins(redis).length).toBe(0);
  });

  /**
   * NOT AN INVITATION. A receiving client writes an "X added Y" system message when the event
   * carries both `invitedBy` and `joinedBy`, so carrying them here would put one line per member
   * into the transcript of a salon nobody had joined.
   */
  it('carries no inviter, so nothing is written into the transcript', async () => {
    const { service, redis } = makeService({ isPrivate: false, allowedUsers: [] });

    await service.updateChannelAccess(CHANNEL, ADMIN, true, [ADMIN, MEMBER], undefined, 0);

    const sent = joins(redis);
    expect(sent[0].data.invitedBy).toBeUndefined();
    expect(sent[0].data.joinedBy).toBeUndefined();
  });
});
