import { ForbiddenException, Logger } from '@nestjs/common';
import { FindOperator, Repository } from 'typeorm';
import { ChannelService } from './channel.service';
import { fakeDepartureManager } from './departure-transaction.fake-spec';
import { Workspace } from './entities/workspace.entity';
import { Channel } from './entities/channel.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelMessage } from './entities/channel-message.entity';
import { WorkspaceInvite } from './entities/workspace-invite.entity';
import { RedisService } from '../common/redis';
import {
  actorMayGrantRole,
  CHANNEL_PERMISSIONS,
  DEFAULT_ADMIN_PERMISSIONS,
  DEFAULT_MODERATOR_PERMISSIONS,
  roleGrantsRoleManagement,
} from './permissions';

/**
 * AN INVITATION GRANTS ONLY A ROLE THE INVITER MAY GRANT.
 *
 * `inviteToChannel` takes a role name from its body and, for a newcomer, writes that role. Inviting
 * is `member.invite` (or `channel.manage`); granting a role is role management, which is
 * `role.manage` (or `workspace.manage`). The invitation may therefore grant the community's base
 * role and nothing else, unless the inviter could have granted the role through role management
 * AND the role grants nothing the inviter does not hold. Both halves are `actorMayGrantRole`, the
 * one definition; the base role is the one an invite LINK grants, the lowest-priority role.
 */
describe('the role an invitation grants', () => {
  const CHANNEL = 'ch-1';
  const WORKSPACE = 'ws-1';
  const TARGET = 'u-target';

  const ROLES: ChannelRole[] = [
    {
      id: 'r-admin',
      name: 'Administrateur',
      priority: 100,
      permissions: DEFAULT_ADMIN_PERMISSIONS,
    },
    { id: 'r-mod', name: 'Modérateur', priority: 50, permissions: DEFAULT_MODERATOR_PERMISSIONS },
    {
      id: 'r-rolemgr',
      name: 'Gestion',
      priority: 60,
      permissions: [
        CHANNEL_PERMISSIONS.MANAGE_ROLES,
        CHANNEL_PERMISSIONS.INVITE_MEMBERS,
        CHANNEL_PERMISSIONS.MANAGE_MESSAGES,
      ],
    },
    {
      id: 'r-anim',
      name: 'Animateur',
      priority: 20,
      permissions: [CHANNEL_PERMISSIONS.MANAGE_MESSAGES],
    },
    {
      id: 'r-salons',
      name: 'Salons',
      priority: 30,
      permissions: [CHANNEL_PERMISSIONS.MANAGE_CHANNEL],
    },
    { id: 'r-member', name: 'Membre', priority: 10, permissions: [] },
  ] as unknown as ChannelRole[];

  const PUBLIC_SALON = {
    id: CHANNEL,
    workspaceId: WORKSPACE,
    name: 'general',
    isPrivate: false,
    allowedUsers: [] as string[],
    accessRevision: 0,
  };

  /** A service whose actor holds `actorRoleId`, inviting a person who is not yet a member. */
  function makeService(
    actorRoleId: string,
    roles: ChannelRole[] = ROLES,
    /** The salon row as each successive read sees it (the last repeats): a flip between two reads. */
    channelReads: Record<string, unknown>[] = []
  ) {
    const reads = [...channelReads];
    const redis = {
      publishChannelEvent: jest.fn((..._args: unknown[]) => Promise.resolve()),
    };
    const channelRepo = {
      findOne: jest.fn(() =>
        Promise.resolve(reads.length > 1 ? reads.shift() : (reads[0] ?? PUBLIC_SALON))
      ),
      find: jest.fn().mockResolvedValue([]),
      save: jest.fn((c: Record<string, unknown>) => Promise.resolve(c)),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      // No block between the two people.
      manager: { query: jest.fn().mockResolvedValue([]) },
    };
    const workspaceRepo = { findOne: jest.fn().mockResolvedValue({ id: WORKSPACE, slug: 'ws' }) };
    // The invitee's row, once the invitation wrote it (a later locked read finds it).
    let savedTarget: Record<string, unknown> | null = null;
    const memberRepo = {
      findOne: jest.fn(({ where }: { where: { userId: string } }) =>
        Promise.resolve(
          where.userId === TARGET && !savedTarget
            ? null
            : { workspaceId: WORKSPACE, userId: where.userId, roleIds: [actorRoleId] }
        )
      ),
      // The community's rows, for the announcement's audience (the actor and, once written, the invitee).
      find: jest.fn(() =>
        Promise.resolve([
          { workspaceId: WORKSPACE, userId: 'u-actor', roleIds: [actorRoleId] },
          ...(savedTarget ? [{ workspaceId: WORKSPACE, userId: TARGET, roleIds: [] }] : []),
        ])
      ),
      create: jest.fn((x: Record<string, unknown>) => x),
      save: jest.fn((x: Record<string, unknown>) => {
        if (x.userId === TARGET) savedTarget = x;
        return Promise.resolve(x);
      }),
      // An admission re-checks under the removal lock that the community still has members.
      count: jest.fn().mockResolvedValue(1),
      maximum: jest.fn().mockResolvedValue(null),
    };
    const roleRepo = {
      find: jest.fn(
        ({ where }: { where: { id?: FindOperator<string[]>; workspaceId?: string } }) => {
          if (where.id) {
            const ids = where.id.value as unknown as string[];
            return Promise.resolve(roles.filter((r) => ids.includes(r.id)));
          }
          return Promise.resolve(roles);
        }
      ),
      findOne: jest.fn(({ where }: { where: { name: string } }) =>
        Promise.resolve(roles.find((r) => r.name === where.name) ?? null)
      ),
    };
    const noop = { findOne: jest.fn(), find: jest.fn().mockResolvedValue([]) };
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
    return { service, memberRepo, redis };
  }

  const invite = (actorRoleId: string, roleName?: string, roles: ChannelRole[] = ROLES) => {
    const made = makeService(actorRoleId, roles);
    const result = made.service
      .inviteToChannel(CHANNEL, { targetUserId: TARGET, actorUserId: 'u-actor', roleName })
      .catch((e: unknown) => e);
    return { ...made, result };
  };

  /** The roles written for the invitee, or `null` when nothing was written. */
  const grantedRoleIds = (memberRepo: { save: jest.Mock }): string[] | null => {
    const call = memberRepo.save.mock.calls.find(
      ([m]: [{ userId: string }]) => m.userId === TARGET
    );
    return call ? (call[0] as { roleIds: string[] }).roleIds : null;
  };

  beforeEach(() => {
    process.env.INTERNAL_SECRET = 'internal-secret-for-tests';
    // The invitee has a device: the device guard is not what these tests are about.
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ count: 1 })),
      } as unknown as Response)
    ) as never;
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  /** What a refused invitation left: its typed code, and the roles written for the invitee. */
  async function refusal(
    result: Promise<unknown>,
    memberRepo: { save: jest.Mock }
  ): Promise<{ refused: boolean; code: unknown; granted: string[] | null }> {
    const err = await result;
    return {
      refused: err instanceof ForbiddenException,
      code: (err as { getResponse?: () => { code?: unknown } }).getResponse?.()?.code,
      granted: grantedRoleIds(memberRepo),
    };
  }

  const REFUSED = { refused: true, code: 'INVITE_ROLE_NOT_GRANTABLE', granted: null };

  it('refuses an Administrateur grant from a moderator', async () => {
    const { result, memberRepo } = invite('r-mod', 'Administrateur');
    expect(await refusal(result, memberRepo)).toEqual(REFUSED);
  });

  it('refuses a Moderateur grant from a moderator, who cannot manage roles', async () => {
    const { result, memberRepo } = invite('r-mod', 'moderator');
    expect(await refusal(result, memberRepo)).toEqual(REFUSED);
  });

  it('refuses an Administrateur grant from a salon manager', async () => {
    const { result, memberRepo } = invite('r-salons', 'admin');
    expect(await refusal(result, memberRepo)).toEqual(REFUSED);
  });

  it('refuses a role manager a role granting what they do not hold', async () => {
    const admin = invite('r-rolemgr', 'Administrateur');
    expect(await refusal(admin.result, admin.memberRepo)).toEqual(REFUSED);
    // Modérateur carries `member.kick`, which this role manager does not.
    const mod = invite('r-rolemgr', 'Modérateur');
    expect(await refusal(mod.result, mod.memberRepo)).toEqual(REFUSED);
  });

  it('lets a role manager grant a role within their own permissions', async () => {
    const { result, memberRepo } = invite('r-rolemgr', 'Animateur');
    expect(await result).toMatchObject({ success: true });
    expect(grantedRoleIds(memberRepo)).toEqual(['r-anim']);
  });

  it('lets any inviter grant the base role, named or not', async () => {
    const named = invite('r-mod', 'Membre');
    expect(await named.result).toMatchObject({ success: true });
    expect(grantedRoleIds(named.memberRepo)).toEqual(['r-member']);

    const unnamed = invite('r-mod');
    expect(await unnamed.result).toMatchObject({ success: true });
    expect(grantedRoleIds(unnamed.memberRepo)).toEqual(['r-member']);
  });

  it('grants a role literally named Membre above the base role, as any other role', async () => {
    // No client above the floor sends "Membre" for an ordinary invitation (#2277 sends no role),
    // so the name now means the community's own Membre role, under the same right as any other.
    const roles = [
      ...ROLES,
      { id: 'r-guest', name: 'Invite', priority: 5, permissions: [] },
    ] as unknown as ChannelRole[];
    const granted = invite('r-rolemgr', 'Membre', roles);
    expect(await granted.result).toMatchObject({ success: true });
    expect(grantedRoleIds(granted.memberRepo)).toEqual(['r-member']);

    // A moderator cannot manage roles, so the role above the base is refused, not downgraded.
    const refused = invite('r-mod', 'Membre', roles);
    expect(await refusal(refused.result, refused.memberRepo)).toEqual(REFUSED);
  });

  it('reads "Membre" as the base role where no role carries that name', async () => {
    const roles = [
      ...ROLES.filter((r) => r.id !== 'r-member'),
      { id: 'r-guest', name: 'Invite', priority: 5, permissions: [] },
    ] as unknown as ChannelRole[];
    const { result, memberRepo } = invite('r-mod', 'member', roles);
    expect(await result).toMatchObject({ success: true });
    expect(grantedRoleIds(memberRepo)).toEqual(['r-guest']);
  });

  it('matches the base role by its own name', async () => {
    const roles = [
      ...ROLES,
      { id: 'r-guest', name: 'Invite', priority: 5, permissions: [] },
    ] as unknown as ChannelRole[];
    const { result, memberRepo } = invite('r-mod', 'Invite', roles);
    expect(await result).toMatchObject({ success: true });
    expect(grantedRoleIds(memberRepo)).toEqual(['r-guest']);
  });

  it('lets an administrator grant Administrateur', async () => {
    const { result, memberRepo } = invite('r-admin', 'Administrateur');
    expect(await result).toMatchObject({ success: true });
    expect(grantedRoleIds(memberRepo)).toEqual(['r-admin']);
  });

  it('announces a salon read public and made private meanwhile as private, and names the invitee', async () => {
    // THE LOCKED ROW DECIDES. The top read saw a public salon; a flip committed before the grant,
    // which used to be skipped for that stale read: the invitee was announced `public` and granted
    // nothing, so the private salon opened to nobody they could reach.
    const made = makeService('r-admin', ROLES, [
      PUBLIC_SALON,
      { ...PUBLIC_SALON, isPrivate: true, allowedUsers: ['u-actor'], accessRevision: 3 },
    ]);
    const result = await made.service
      .inviteToChannel(CHANNEL, { targetUserId: TARGET, actorUserId: 'u-actor' })
      .catch((e: unknown) => e);
    expect(result).toMatchObject({ success: true });
    const joined = made.redis.publishChannelEvent.mock.calls.find(
      ([name]) => name === 'channel.joined' || String(name).includes('joined')
    ) as unknown as [string, { visibility: string; accessRevision: number }] | undefined;
    expect(joined?.[1]).toMatchObject({ visibility: 'private', accessRevision: 4 });
  });
});

describe('actorMayGrantRole - the one definition of who may hand out a role', () => {
  const P = CHANNEL_PERMISSIONS;

  it('is role management first: without it, nothing beyond the base role', () => {
    expect(roleGrantsRoleManagement([P.INVITE_MEMBERS, P.MANAGE_CHANNEL])).toBe(false);
    expect(actorMayGrantRole([P.INVITE_MEMBERS, P.KICK_MEMBERS], [P.KICK_MEMBERS])).toBe(false);
    expect(actorMayGrantRole([P.MANAGE_CHANNEL], [])).toBe(false);
  });

  it('bounds a role manager by what they hold', () => {
    expect(actorMayGrantRole([P.MANAGE_ROLES, P.KICK_MEMBERS], [P.KICK_MEMBERS])).toBe(true);
    expect(actorMayGrantRole([P.MANAGE_ROLES], [P.KICK_MEMBERS])).toBe(false);
    expect(actorMayGrantRole([P.MANAGE_ROLES], DEFAULT_ADMIN_PERMISSIONS)).toBe(false);
  });

  it('lets workspace.manage grant anything, since it holds every permission', () => {
    expect(roleGrantsRoleManagement([P.MANAGE_WORKSPACE])).toBe(true);
    expect(actorMayGrantRole([P.MANAGE_WORKSPACE], DEFAULT_ADMIN_PERMISSIONS)).toBe(true);
  });
});
