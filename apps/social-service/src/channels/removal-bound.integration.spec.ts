/**
 * A REMOVAL'S CHECK AND ITS SAVE, AGAINST A REAL POSTGRESQL - one transaction, under one lock.
 *
 * `updateChannelAccess`, `kickFromWorkspace`, `removeMemberFromChannel` and a private
 * `createChannel` compare the actor's permissions with the target's, then save. Each save runs in ONE
 * transaction holding the community's removal lock (a transaction-scoped advisory lock, opened by
 * `departDistributionGroups` or `withCommunityRemovalLock`), and the comparison reads every
 * membership and role row it uses with a shared row lock - so a role change cannot land between the
 * check and the save. An access-list rewrite also re-reads the salon `FOR UPDATE` there. A mock cannot judge a lock, so the interleavings are made deterministic here:
 * a raw client holds the conflicting write open, and the test waits until the server reports the
 * service PARKED on it (never a sleep) before committing.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; CI's
 * `test-social-integration` sets it. Locally, against a throwaway PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- removal-bound.integration
 *
 * Everything happens in a throwaway schema created BEFORE the DataSource initializes (see
 * `channel-unread-clear.integration.spec.ts` for why that order), dropped at the end.
 */
import * as crypto from 'crypto';
import { HttpException, Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import {
  CHANNEL_ACCESS_CHANGED,
  CHANNEL_GRANTEE_NOT_MEMBER,
  ChannelService,
} from './channel.service';
import {
  CHANNEL_NOT_FOUND,
  COMMUNITY_PERMISSION_MISSING,
  NOT_A_COMMUNITY_MEMBER,
} from './community-refusals';
import { Workspace } from './entities/workspace.entity';
import { Channel } from './entities/channel.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelMessage } from './entities/channel-message.entity';
import { WorkspaceInvite } from './entities/workspace-invite.entity';
import { ContentReport } from '../moderation/entities/content-report.entity';
import type { RedisService } from '../common/redis';
import { applyChannelSideTables } from '../common/testing/channel-schema.it-fixture';
import { ACTIVITY_DUMP_SQL, untilWaiting } from '../common/lock-wait.it-fixture';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

/**
 * The workspace of the suite, FRESH PER RUN: its removal lock (`community_removal:<id>`) is an advisory
 * lock, which is database-wide, and the suites share one database - a fixed id would be a key any
 * other suite could probe or take.
 */
const WS = crypto.randomUUID();
const ADMIN_ROLE = '00000000-0000-4000-8000-0000000000f2';
const MOD_ROLE = '00000000-0000-4000-8000-0000000000f3';
const SALONS_ROLE = '00000000-0000-4000-8000-0000000000f4';
const BASE_ROLE = '00000000-0000-4000-8000-0000000000f5';

maybe('a removal against PostgreSQL', () => {
  const schema = `removal_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: ChannelService;
  let salonSeq = 0;
  let previousFetch: typeof fetch;
  let previousSecret: string | undefined;
  /** How many holders of THIS community's removal lock existed at each call to chat-delivery. */
  const locksAtCall: number[] = [];
  /** chat-delivery's group per salon, minted once (its create is idempotent per scope). */
  const groups = new Map<string, string>();
  /** Run once by the next group create, before it answers - a test's way into that moment. */
  /** Run once by the next call to chat-delivery whose URL contains `beforeCall.on`. */
  let beforeCall: { on: string; run: () => Promise<void> } | null = null;
  /** The events the service published, by name. */
  let published: jest.Mock;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

  /** Adds a member holding `roleId`, so every test names its own targets. */
  const member = async (userId: string, roleId: string) => {
    const members = ds.getRepository(ChannelMember);
    await members.save(members.create({ workspaceId: WS, userId, roleIds: [roleId] }));
  };
  /** A fresh private salon listing `allowed`. */
  const salon = async (allowed: string[]): Promise<string> => {
    const channels = ds.getRepository(Channel);
    const row = await channels.save(
      channels.create({
        workspaceId: WS,
        name: `prive-${salonSeq++}`,
        isPrivate: true,
        allowedUsers: allowed,
      })
    );
    return row.id;
  };
  const allowedOn = async (channelId: string): Promise<string[]> =>
    (await ds.getRepository(Channel).findOneByOrFail({ id: channelId })).allowedUsers;
  /** A refusal's typed code; the exception itself when it carries none. */
  const codeOf = (e: unknown): unknown =>
    (e instanceof HttpException ? (e.getResponse() as { code?: unknown }).code : undefined) ?? e;

  beforeAll(async () => {
    previousSecret = process.env.INTERNAL_SECRET;
    process.env.INTERNAL_SECRET = 'it-secret';
    previousFetch = global.fetch;
    for (const level of ['log', 'warn', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [
        Workspace,
        Channel,
        ChannelRole,
        ChannelMember,
        ChannelMessage,
        WorkspaceInvite,
        ContentReport,
      ],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    await ds.synchronize();
    await applyChannelSideTables(q);
    // What an invitation asks before anything else: nobody here blocks anybody.
    await q(`CREATE TABLE user_blocks ("blockerId" varchar(255), "blockedId" varchar(255))`);
    service = new ChannelService(
      ds.getRepository(Workspace),
      ds.getRepository(Channel),
      ds.getRepository(ChannelRole),
      ds.getRepository(ChannelMember),
      ds.getRepository(ChannelMessage),
      ds.getRepository(WorkspaceInvite),
      {
        publishChannelEvent: (published = jest.fn().mockResolvedValue(undefined)),
      } as unknown as RedisService
    );
    // chat-delivery, as a departure sees it: every eviction finds no group (the salons here have
    // none), and each call records how many advisory locks the server held when it was made.
    // chat-delivery, as this file needs it: a group create answers the salon's one group id (the
    // real mint runs, its row write included); an eviction finds no group; and each call records
    // how many holders the community's removal lock had - that key only, read from `pg_locks`.
    global.fetch = jest.fn(async (url: unknown, init?: { method?: string; body?: unknown }) => {
      if (beforeCall && String(url).includes(beforeCall.on)) {
        const hook = beforeCall;
        beforeCall = null;
        await hook.run();
      }
      // An invitee's device count: they have one.
      if (String(url).includes('/count')) {
        return new Response(JSON.stringify({ count: 1 }), { status: 200 });
      }
      locksAtCall.push(
        Number(
          (
            await q(
              `SELECT count(*) AS n FROM pg_locks
               WHERE locktype = 'advisory' AND granted
                 AND ((classid::bigint << 32) | objid::bigint)
                   = hashtextextended('community_removal:' || $1, 0)`,
              [WS]
            )
          )[0].n
        )
      );
      if (init?.method === 'POST' && typeof init.body === 'string') {
        const { scopeId } = JSON.parse(init.body) as { scopeId: string };
        if (!groups.has(scopeId)) groups.set(scopeId, crypto.randomUUID());
        return new Response(JSON.stringify({ groupId: groups.get(scopeId) }), { status: 200 });
      }
      return new Response(JSON.stringify({ evicted: false }), { status: 200 });
    }) as unknown as typeof fetch;
    // The grant announcements call chat-delivery for things this file does not judge.
    jest
      .spyOn(service as never, 'announceChannelAccessGranted' as never)
      .mockResolvedValue(undefined as never);
    await q(
      `INSERT INTO channel_workspaces (id, name, slug, "createdBy") VALUES ($1, 'W', 'w-removal', 'owner')`,
      [WS]
    );
    await q(
      `INSERT INTO channel_roles (id, "workspaceId", name, priority, permissions) VALUES
         ($1, $5, 'Administrateur', 100, 'workspace.manage'),
         ($2, $5, 'Moderateur', 50, 'member.kick,member.invite'),
         ($3, $5, 'Salons', 30, 'channel.manage'),
         ($4, $5, 'Membre', 10, '')`,
      [ADMIN_ROLE, MOD_ROLE, SALONS_ROLE, BASE_ROLE, WS]
    );
    await member('owner', ADMIN_ROLE);
    await member('salons', SALONS_ROLE);
    await member('kicker', MOD_ROLE);
    await member('owner2', ADMIN_ROLE);
    // No budget here: every integration spec has one, `jest-integration-budget.cjs`.
  });

  afterAll(async () => {
    global.fetch = previousFetch;
    if (previousSecret === undefined) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = previousSecret;
    jest.restoreAllMocks();
    if (ds?.isInitialized) await ds.destroy();
    if (!admin) return;
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  /**
   * Resolves once `count` backends are WAITING on a lock `holder` (a backend pid) holds - read
   * from the server's own lock table, so no other session can answer for it. When `settled` says
   * the call finished without waiting, or a bound of reads goes by, it FAILS with a message
   * ({@link untilWaiting}): that is the defect under test, never a silent return. Each round is a
   * real query, never a sleep.
   */
  const blockedBy = (holder: number, settled: () => boolean, count = 1) =>
    untilWaiting({
      what: 'the call under test',
      atLeast: count,
      settled,
      waiting: async () =>
        (
          await q(`SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY (pg_blocking_pids(pid))`, [
            holder,
          ])
        ).length,
      dump: () => q(ACTIVITY_DUMP_SQL),
    });

  /** A raw client in the test schema, holding a transaction the test commits when it chooses. */
  const holder = async (): Promise<{ client: Client; pid: number }> => {
    const client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`SET search_path TO ${schema}`);
    const pid = Number((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    return { client, pid };
  };

  /** Starts `call`, recording when it settles, with its error (or `'allowed'`) as the outcome. */
  const started = (call: Promise<unknown>) => {
    let done = false;
    const outcome = call.then(
      () => 'allowed' as unknown,
      (e: unknown) => codeOf(e)
    );
    void outcome.finally(() => {
      done = true;
    });
    return { outcome, settled: () => done };
  };

  it('drops a plain member from a private salon and saves the list', async () => {
    await member('plain', BASE_ROLE);
    const id = await salon(['salons', 'plain']);
    await service.updateChannelAccess(id, 'salons', true, ['salons'], undefined, 0);
    expect(await allowedOn(id)).toEqual(['salons']);
  });

  it('judges a role change committed while the check waits on it, and refuses', async () => {
    // A role change has promoted the target and not committed when the access-list rewrite starts.
    // The check waits on the target's row, reads the committed role, and saves nothing.
    await member('promoted', BASE_ROLE);
    const id = await salon(['salons', 'promoted']);
    const change = await holder();
    try {
      await change.client.query('BEGIN');
      await change.client.query(
        `UPDATE channel_members SET "roleIds" = $1 WHERE "workspaceId" = $2 AND "userId" = 'promoted'`,
        [MOD_ROLE, WS]
      );
      const rewrite = started(
        service.updateChannelAccess(id, 'salons', true, ['salons'], undefined, 0)
      );
      await blockedBy(change.pid, rewrite.settled);
      await change.client.query('COMMIT');
      expect(await rewrite.outcome).toBe('REMOVAL_EXCEEDS_ACTOR');
      expect(await allowedOn(id)).toEqual(['salons', 'promoted']);
    } finally {
      await change.client.query('ROLLBACK').catch(() => undefined);
      await change.client.end();
    }

    takeLogged(
      'warn',
      /^\[WORKSPACE\] refused removal - target holds more than the actor workspace=[0-9a-f-]{36} target=promoted by=salons locked=true$/
    );
    takeLogged(
      'warn',
      '[KEY_DISTRIBUTION] departure ABANDONED reason=access_updated begun=0: This member holds permissions you do not have. - settling what it began'
    );
  });

  it('judges a role whose permissions grew while the check waits on it, and refuses', async () => {
    const grown = '00000000-0000-4000-8000-0000000000f6';
    await q(
      `INSERT INTO channel_roles (id, "workspaceId", name, priority, permissions)
       VALUES ($1, $2, 'Aide', 11, '')`,
      [grown, WS]
    );
    await member('helper', grown);
    const id = await salon(['salons', 'helper']);
    const change = await holder();
    try {
      await change.client.query('BEGIN');
      await change.client.query(
        `UPDATE channel_roles SET permissions = 'member.kick' WHERE id = $1`,
        [grown]
      );
      const rewrite = started(
        service.updateChannelAccess(id, 'salons', true, ['salons'], undefined, 0)
      );
      await blockedBy(change.pid, rewrite.settled);
      await change.client.query('COMMIT');
      expect(await rewrite.outcome).toBe('REMOVAL_EXCEEDS_ACTOR');
      expect(await allowedOn(id)).toEqual(['salons', 'helper']);
    } finally {
      await change.client.query('ROLLBACK').catch(() => undefined);
      await change.client.end();
    }

    takeLogged(
      'warn',
      /^\[WORKSPACE\] refused removal - target holds more than the actor workspace=[0-9a-f-]{36} target=helper by=salons locked=true$/
    );
    takeLogged(
      'warn',
      '[KEY_DISTRIBUTION] departure ABANDONED reason=access_updated begun=0: This member holds permissions you do not have. - settling what it began'
    );
  });

  it('a kick and a salon removal wait for the community removal lock', async () => {
    await member('leaver', BASE_ROLE);
    await member('dropped', BASE_ROLE);
    const id = await salon(['salons', 'dropped']);
    const other = await holder();
    try {
      await other.client.query('BEGIN');
      await other.client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended('community_removal:' || $1, 0))`,
        [WS]
      );
      const kick = started(service.kickFromWorkspace(WS, 'leaver', 'kicker'));
      await blockedBy(other.pid, kick.settled);
      const removal = started(service.removeMemberFromChannel(id, 'dropped', 'salons'));
      await blockedBy(other.pid, removal.settled, 2);
      expect(kick.settled()).toBe(false);
      expect(removal.settled()).toBe(false);
      await other.client.query('COMMIT');
      expect(await kick.outcome).toBe('allowed');
      expect(await removal.outcome).toBe('allowed');
      expect(await allowedOn(id)).toEqual(['salons']);
    } finally {
      await other.client.query('ROLLBACK').catch(() => undefined);
      await other.client.end();
    }

    takeLogged(
      'warn',
      /^\[KEY_DISTRIBUTION\] no distribution group to cut scope=workspace:[0-9a-f-]{36} user=leaver reason=kicked - pre-Graine community, or its group is gone$/
    );
  });
  it('calls chat-delivery for a kick with no advisory lock held', async () => {
    // The first eviction runs before the removal lock is taken, the second after its commit.
    await member('cut', BASE_ROLE);
    locksAtCall.length = 0;
    expect(await started(service.kickFromWorkspace(WS, 'cut', 'kicker')).outcome).toBe('allowed');
    expect(locksAtCall.length).toBeGreaterThan(0);
    expect(locksAtCall.every((n) => n === 0)).toBe(true);

    takeLogged(
      'warn',
      /^\[KEY_DISTRIBUTION\] no distribution group to cut scope=workspace:[0-9a-f-]{36} user=cut reason=kicked - pre-Graine community, or its group is gone$/
    );
  });

  it('refuses a rewrite whose salon changed after it was read, and saves nothing', async () => {
    // Another rewrite holds the row and adds 'late'; this one computed its removals from the row
    // before it, so it waits on the row lock, sees the change, and is refused whole.
    await member('late', BASE_ROLE);
    await member('kept', BASE_ROLE);
    const id = await salon(['salons', 'kept']);
    const other = await holder();
    try {
      await other.client.query('BEGIN');
      // Another access write, as every writer makes one: the list AND its revision.
      await other.client.query(
        `UPDATE channels SET "allowedUsers" = $1, "accessRevision" = "accessRevision" + 1
         WHERE id = $2`,
        ['salons,kept,late', id]
      );
      const rewrite = started(
        service.updateChannelAccess(id, 'salons', true, ['salons'], undefined, 0)
      );
      await blockedBy(other.pid, rewrite.settled);
      await other.client.query('COMMIT');
      expect(await rewrite.outcome).toBe(CHANNEL_ACCESS_CHANGED);
      expect(await allowedOn(id)).toEqual(['salons', 'kept', 'late']);
    } finally {
      await other.client.query('ROLLBACK').catch(() => undefined);
      await other.client.end();
    }

    takeLogged(
      'warn',
      /^\[CHANNEL_ACCESS\] refused - the salon changed since it was read channel=[0-9a-f-]{36} by=salons base=0 current=1$/
    );
    takeLogged(
      'warn',
      '[KEY_DISTRIBUTION] departure ABANDONED reason=access_updated begun=0: The salon access changed meanwhile, retry. - settling what it began'
    );
  });

  it('refuses a flip computed from a public row another admin made private meanwhile', async () => {
    // Admin B reads the salon public; admin A then commits it private (group G, A and Bob listed)
    // before B's transaction takes the row. B's group mint runs INSIDE that transaction, under the
    // row lock, so A can no longer commit "while B's mint is in flight" (what this test used to
    // drive, and what the lock now forbids): B parks on the row, sees A's revision, and is refused
    // whole WITHOUT minting - and A's row stands, B's stale public copy never written back.
    await member('bob', BASE_ROLE);
    const channels = ds.getRepository(Channel);
    const { id } = await channels.save(
      channels.create({ workspaceId: WS, name: `public-${salonSeq++}`, isPrivate: false })
    );
    const group = crypto.randomUUID();
    groups.set(id, group);
    const posts = () =>
      (global.fetch as unknown as jest.Mock).mock.calls.filter(
        ([, init]: [unknown, { method?: string }?]) => init?.method === 'POST'
      ).length;
    const postsBefore = posts();
    const other = await holder();
    try {
      await other.client.query('BEGIN');
      await other.client.query(
        `UPDATE channels SET "isPrivate" = true, "allowedUsers" = 'owner,bob', "distributionGroupId" = $1,
                "accessRevision" = "accessRevision" + 1
         WHERE id = $2`,
        [group, id]
      );
      const flip = started(service.updateChannelAccess(id, 'owner2', true, []));
      await blockedBy(other.pid, flip.settled);
      await other.client.query('COMMIT');
      expect(await flip.outcome).toBe(CHANNEL_ACCESS_CHANGED);
    } finally {
      await other.client.query('ROLLBACK').catch(() => undefined);
      await other.client.end();
    }
    expect(posts()).toBe(postsBefore);
    const row = await channels.findOneByOrFail({ id });
    expect(row.isPrivate).toBe(true);
    expect(row.allowedUsers).toEqual(['owner', 'bob']);
    expect(row.distributionGroupId).toBe(group);

    takeLogged(
      'warn',
      /^\[CHANNEL_ACCESS\] refused - the salon changed since it was read channel=[0-9a-f-]{36} by=owner2 base=0 current=1$/
    );
    takeLogged(
      'warn',
      '[KEY_DISTRIBUTION] departure ABANDONED reason=access_updated begun=0: The salon access changed meanwhile, retry. - settling what it began'
    );
    takeLogged(
      'warn',
      /^\[CHANNEL_GRAINE\] privacy refused before any group was minted channel=[0-9a-f-]{36} by=owner2$/
    );
  });

  it('sends nothing for an invitation into a private salon deleted before its grant', async () => {
    // The salon is read private, then deleted while the invitee's devices are counted. Granting
    // nothing is not enough: announcing the invitation as a PUBLIC salon would hand the private
    // salon's name to the whole community.
    const id = await salon(['owner']);
    beforeCall = {
      on: '/count',
      run: async () => {
        await q(`DELETE FROM channels WHERE id = $1`, [id]);
      },
    };
    published.mockClear();
    const outcome = await started(
      service.inviteToChannel(id, { targetUserId: 'invitee-gone', actorUserId: 'owner' })
    ).outcome;
    expect(outcome).toBe(CHANNEL_NOT_FOUND);
    expect(published).not.toHaveBeenCalled();
    // And no half-made invitation: the membership the call created is taken back.
    const rows: unknown[] = await q(
      `SELECT 1 FROM channel_members WHERE "workspaceId" = $1 AND "userId" = 'invitee-gone'`,
      [WS]
    );
    expect(rows).toHaveLength(0);

    takeLogged(
      'warn',
      /^\[CHANNEL\] grant refused channel=[0-9a-f-]{36} user=invitee- outcome=gone$/
    );
    takeLogged(
      'warn',
      /^\[KEY_DISTRIBUTION\] no distribution group to cut scope=workspace:[0-9a-f-]{36} user=invitee- reason=invite_withdrawn - pre-Graine community, or its group is gone$/
    );
  });

  it('refuses an admin join when the admin was demoted while it was in flight', async () => {
    // The join read the admin's roles; a demotion holds their membership row uncommitted. The grant
    // share-locks that row, so it waits, reads the committed demotion, and grants nothing.
    await member('admin-x', ADMIN_ROLE);
    const id = await salon(['owner']);
    const demotion = await holder();
    try {
      await demotion.client.query('BEGIN');
      await demotion.client.query(
        `UPDATE channel_members SET "roleIds" = $1 WHERE "workspaceId" = $2 AND "userId" = 'admin-x'`,
        [BASE_ROLE, WS]
      );
      const join = started(service.joinPrivateChannelAsAdmin(id, 'admin-x'));
      await blockedBy(demotion.pid, join.settled);
      await demotion.client.query('COMMIT');
      expect(await join.outcome).toBe(COMMUNITY_PERMISSION_MISSING);
      expect(await allowedOn(id)).toEqual(['owner']);
    } finally {
      await demotion.client.query('ROLLBACK').catch(() => undefined);
      await demotion.client.end();
    }

    takeLogged(
      'warn',
      /^\[CHANNEL\] grant refused channel=[0-9a-f-]{36} user=admin-x outcome=not_allowed$/
    );
  });

  it('retries a kick whose target was granted a private salon since its read, and completes', async () => {
    // Between the kick's read of the salons its target holds and its roster write, the target is
    // granted another private salon, whose group that departure never cut. The departure is
    // superseded, and the kick tries again from a fresh read - which takes the salon too.
    await member('granted-late', BASE_ROLE);
    const id = await salon(['owner']);
    beforeCall = {
      on: 'members/granted-late',
      run: async () => {
        await q(`UPDATE channels SET "allowedUsers" = 'owner,granted-late' WHERE id = $1`, [id]);
      },
    };
    expect(await started(service.kickFromWorkspace(WS, 'granted-late', 'kicker')).outcome).toBe(
      'allowed'
    );
    expect(beforeCall).toBeNull();
    const rows: unknown[] = await q(
      `SELECT 1 FROM channel_members WHERE "workspaceId" = $1 AND "userId" = 'granted-late'`,
      [WS]
    );
    expect(rows).toHaveLength(0);
    expect(await allowedOn(id)).toEqual(['owner']);

    takeLogged(
      'warn',
      /^\[KEY_DISTRIBUTION\] no distribution group to cut scope=workspace:[0-9a-f-]{36} user=granted- reason=kicked - pre-Graine community, or its group is gone$/,
      2
    );
    takeLogged(
      'warn',
      /^\[KEY_DISTRIBUTION\] departure SUPERSEDED - granted a private salon since its read workspace=[0-9a-f-]{36} user=granted- reason=kicked salons=1$/
    );
    takeLogged(
      'warn',
      '[KEY_DISTRIBUTION] departure ABANDONED reason=kicked begun=0: The departure could not be completed, retry. - settling what it began'
    );
    takeLogged(
      'warn',
      /^\[KEY_DISTRIBUTION\] departure superseded, retrying workspace=[0-9a-f-]{36} user=granted- reason=kicked attempt=1\/3$/
    );
  });

  /**
   * A KICK COMMITTED WHILE A GRANT WAITS ON THE REMOVAL LOCK (cross-client row RM-5). The kick read
   * the salons its target held - none - and its roster write committed; the access-list rewrite that
   * names the same person had read its row before, so it parks on the community's removal lock and
   * then finds the revision unmoved (the kick cut no salon). Saving it would leave a non-member on
   * the allowlist. Refused whole, typed, nothing written.
   */
  it('refuses a grant whose grantee was kicked while it waited on the removal lock', async () => {
    await member('kicked-mid-grant', BASE_ROLE);
    const id = await salon(['salons', 'owner']);
    const panel = await service.getChannelAccess(id, 'salons');
    const kick = await holder();
    try {
      // The kick's roster write, as it commits: the removal lock, then the membership row deleted -
      // and no salon touched, since it held none when the kick read them.
      await kick.client.query('BEGIN');
      await kick.client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended('community_removal:' || $1, 0))`,
        [WS]
      );
      await kick.client.query(
        `DELETE FROM channel_members WHERE "workspaceId" = $1 AND "userId" = 'kicked-mid-grant'`,
        [WS]
      );
      const grant = started(
        service.updateChannelAccess(
          id,
          'salons',
          true,
          [...panel.allowedUsers, 'kicked-mid-grant'],
          undefined,
          panel.accessRevision
        )
      );
      await blockedBy(kick.pid, grant.settled);
      await kick.client.query('COMMIT');
      expect(await grant.outcome).toBe(CHANNEL_GRANTEE_NOT_MEMBER);
      expect(await allowedOn(id)).toEqual(['salons', 'owner']);
      expect((await ds.getRepository(Channel).findOneByOrFail({ id })).accessRevision).toBe(
        panel.accessRevision
      );
    } finally {
      await kick.client.query('ROLLBACK').catch(() => undefined);
      await kick.client.end();
    }

    takeLogged(
      'warn',
      /^\[CHANNEL_ACCESS\] refused - the rewrite grants 1 non-member\(s\) channel=[0-9a-f-]{36} by=salons first=kicked-m revision=0 locked=true$/
    );
    takeLogged(
      'warn',
      '[KEY_DISTRIBUTION] departure ABANDONED reason=access_updated begun=0: Someone this list grants is not a member of the community. - settling what it began'
    );
  });

  it('the same grant committed BEFORE the kick is taken back by the kick', async () => {
    // The other order, unchanged: the kick reads the salon naming its target and cuts it.
    await member('granted-then-kicked', BASE_ROLE);
    const id = await salon(['salons', 'owner']);
    await service.updateChannelAccess(
      id,
      'salons',
      true,
      ['salons', 'owner', 'granted-then-kicked'],
      undefined,
      0
    );
    expect(await allowedOn(id)).toEqual(['salons', 'owner', 'granted-then-kicked']);
    expect(
      await started(service.kickFromWorkspace(WS, 'granted-then-kicked', 'kicker')).outcome
    ).toBe('allowed');
    expect(await allowedOn(id)).toEqual(['salons', 'owner']);

    takeLogged(
      'warn',
      /^\[KEY_DISTRIBUTION\] no distribution group to cut scope=workspace:[0-9a-f-]{36} user=granted- reason=kicked - pre-Graine community, or its group is gone$/
    );
  });

  it('keeps an entry that outlived its membership when a save does not add it', async () => {
    // Only who a save ADDS is asked: an entry the row already holds is not re-judged by an edit
    // that does not add it.
    await member('kept-member', BASE_ROLE);
    const id = await salon(['salons', 'gone-before']);
    await service.updateChannelAccess(
      id,
      'salons',
      true,
      ['salons', 'gone-before', 'kept-member'],
      undefined,
      0
    );
    expect(await allowedOn(id)).toEqual(['salons', 'gone-before', 'kept-member']);
  });

  it('grants a member whose membership row keeps its id in mixed case', async () => {
    // An allowlist entry is lowercased; a membership row keeps its id as written.
    await member('Mixed-Case-Grantee', BASE_ROLE);
    const id = await salon(['salons']);
    await service.updateChannelAccess(
      id,
      'salons',
      true,
      ['salons', 'Mixed-Case-Grantee'],
      undefined,
      0
    );
    expect(await allowedOn(id)).toEqual(['salons', 'mixed-case-grantee']);
  });

  it('refuses a grant of a non-member before minting a group for a salon going private', async () => {
    // The early preview: a crafted list naming someone outside the community is refused before any
    // call to chat-delivery, so no group is minted for a flip that will not happen.
    const channels = ds.getRepository(Channel);
    const { id } = await channels.save(
      channels.create({ workspaceId: WS, name: `public-${salonSeq++}`, isPrivate: false })
    );
    (global.fetch as unknown as jest.Mock).mockClear();
    const outcome = await started(
      service.updateChannelAccess(id, 'owner', true, ['owner', 'never-a-member'], undefined, 0)
    ).outcome;
    expect(outcome).toBe(CHANNEL_GRANTEE_NOT_MEMBER);
    expect((global.fetch as unknown as jest.Mock).mock.calls).toHaveLength(0);
    expect(await channels.findOneByOrFail({ id })).toMatchObject({ isPrivate: false });

    takeLogged(
      'warn',
      /^\[CHANNEL_ACCESS\] refused - the rewrite grants 1 non-member\(s\) channel=[0-9a-f-]{36} by=owner first=never-a- revision=0 locked=false$/
    );
  });

  it("answers a flip whose actor was kicked while it waited with the actor's 403", async () => {
    // The actor is asked before the grantees under the lock: a flip grants its actor, so the
    // grantee check would otherwise answer first, and about the wrong person.
    await member('flip-admin', ADMIN_ROLE);
    const channels = ds.getRepository(Channel);
    const { id } = await channels.save(
      channels.create({ workspaceId: WS, name: `public-${salonSeq++}`, isPrivate: false })
    );
    const kick = await holder();
    try {
      await kick.client.query('BEGIN');
      await kick.client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended('community_removal:' || $1, 0))`,
        [WS]
      );
      await kick.client.query(
        `DELETE FROM channel_members WHERE "workspaceId" = $1 AND "userId" = 'flip-admin'`,
        [WS]
      );
      const flip = started(service.updateChannelAccess(id, 'flip-admin', true, [], undefined, 0));
      await blockedBy(kick.pid, flip.settled);
      await kick.client.query('COMMIT');
      expect(await flip.outcome).toBe(NOT_A_COMMUNITY_MEMBER);
      expect(await channels.findOneByOrFail({ id })).toMatchObject({
        isPrivate: false,
        accessRevision: 0,
      });
    } finally {
      await kick.client.query('ROLLBACK').catch(() => undefined);
      await kick.client.end();
    }

    takeLogged(
      'warn',
      '[KEY_DISTRIBUTION] departure ABANDONED reason=access_updated begun=0: Not a member of this workspace - settling what it began'
    );
    takeLogged(
      'warn',
      /^\[CHANNEL_GRAINE\] privacy refused, minted group kept channel=[0-9a-f-]{36} group=[0-9a-f-]{36} by=flip-adm$/
    );
  });

  it('refuses a private creation that leaves off someone who holds more than its creator', async () => {
    // 'owner' is an administrator: a member holding only `channel.manage` cannot hide a salon from
    // them, and an administrator can.
    const named = async (name: string): Promise<number> =>
      Number((await q(`SELECT count(*) AS n FROM channels WHERE name = $1`, [name]))[0].n);
    const create = (name: string, actorUserId: string) =>
      started(service.createChannel({ workspaceId: WS, name, visibility: 'private', actorUserId }))
        .outcome;
    expect(await create('cache', 'salons')).toBe('REMOVAL_EXCEEDS_ACTOR');
    expect(await named('cache')).toBe(0);
    expect(await create('bureau', 'owner')).toBe('allowed');
    expect(await named('bureau')).toBe(1);

    takeLogged(
      'warn',
      /^\[WORKSPACE\] refused removal - target holds more than the actor workspace=[0-9a-f-]{36} target=helper by=salons locked=true$/
    );
  });

  /**
   * THE SETTINGS PANEL'S BASE. Admin A opens the access tab (one read), admin B grants someone, and
   * A then edits the write policy - sending the whole list it read. Without a base, the server
   * diffed that list against its own fresh read and cut B's grantee off, answering 200.
   */
  describe('an access rewrite names the revision it edited', () => {
    const revisionOf = async (channelId: string): Promise<number> =>
      (await ds.getRepository(Channel).findOneByOrFail({ id: channelId })).accessRevision;
    /** Every call to chat-delivery that names `userId` - an eviction is a DELETE on their member. */
    const evictionsOf = (userId: string): unknown[] =>
      (global.fetch as unknown as jest.Mock).mock.calls.filter(
        ([url, init]: [unknown, { method?: string } | undefined]) =>
          init?.method === 'DELETE' && String(url).includes(`/members/${userId}`)
      );
    /**
     * A private salon WITH a key-distribution group, so a removal from it is a real cut (an eviction
     * call to chat-delivery) rather than a roster write with nothing to evict.
     */
    const keyedSalon = async (allowed: string[]): Promise<string> => {
      const id = await salon(allowed);
      const group = crypto.randomUUID();
      groups.set(id, group);
      await q(`UPDATE channels SET "distributionGroupId" = $1 WHERE id = $2`, [group, id]);
      return id;
    };
    const departuresOf = async (userId: string): Promise<number> =>
      Number(
        (
          await q(`SELECT count(*) AS n FROM distribution_departures WHERE "userId" = $1`, [userId])
        )[0].n
      );

    /**
     * THE PINNED REGRESSION, reproduced on dev 2026-10-25 through the panel's own gestures: panel A
     * shows two allowed members; B grants W4 from its own panel (the server holds three); A, still
     * showing two, grants W5. A's PATCH was answered 200, W4's key distribution was cut
     * (`reason=access_updated`, a `departed` row) and the list became A's edit, with nothing said
     * on either screen. Now A is refused, W4 is untouched, and nothing is cut.
     */
    it('refuses the stale panel that grants W5 after B granted W4, and cuts nobody', async () => {
      await member('w4', BASE_ROLE);
      await member('w5', BASE_ROLE);
      const id = await keyedSalon(['salons', 'owner']);
      const panelA = await service.getChannelAccess(id, 'salons');
      const panelB = await service.getChannelAccess(id, 'owner');
      expect(panelA.allowedUsers).toEqual(['salons', 'owner']);

      // B's "Add": its own list plus W4, at the revision it read.
      await service.updateChannelAccess(
        id,
        'owner',
        true,
        [...panelB.allowedUsers, 'w4'],
        undefined,
        panelB.accessRevision
      );
      expect(await allowedOn(id)).toEqual(['salons', 'owner', 'w4']);
      (global.fetch as unknown as jest.Mock).mockClear();

      // A's "Add": the list it still shows, plus W5, at the revision it read.
      const refusal = await started(
        service.updateChannelAccess(
          id,
          'salons',
          true,
          [...panelA.allowedUsers, 'w5'],
          undefined,
          panelA.accessRevision
        )
      ).outcome;

      expect(refusal).toBe(CHANNEL_ACCESS_CHANGED);
      expect(await allowedOn(id)).toEqual(['salons', 'owner', 'w4']);
      expect(evictionsOf('w4')).toHaveLength(0);
      expect(await departuresOf('w4')).toBe(0);
      expect(await revisionOf(id)).toBe(panelB.accessRevision + 1);

      takeLogged(
        'warn',
        /^\[CHANNEL_ACCESS\] refused - the salon changed since it was read channel=[0-9a-f-]{36} by=salons base=0 current=1$/
      );
    });

    it('the same sequence from a client that sends no base: W5 is granted, W4 is kept', async () => {
      await member('w4-old', BASE_ROLE);
      await member('w5-old', BASE_ROLE);
      const id = await keyedSalon(['salons', 'owner']);
      const panelA = await service.getChannelAccess(id, 'salons');
      await service.updateChannelAccess(id, 'owner', true, ['salons', 'owner', 'w4-old']);
      (global.fetch as unknown as jest.Mock).mockClear();

      await service.updateChannelAccess(id, 'salons', true, [...panelA.allowedUsers, 'w5-old']);

      expect(new Set(await allowedOn(id))).toEqual(
        new Set(['salons', 'owner', 'w4-old', 'w5-old'])
      );
      expect(evictionsOf('w4-old')).toHaveLength(0);
      expect(await departuresOf('w4-old')).toBe(0);

      takeLogged(
        'warn',
        /^\[CHANNEL_ACCESS\] baseless rewrite \(client older than the access revision\) - 1 name\(s\) of its list ignored, granted=1 channel=[0-9a-f-]{36} by=salons revision=1$/
      );
    });

    /**
     * NO BASE, AND A STALE VISIBILITY (review ADV1). A's old panel read the salon private; B made it
     * public; A saves a write policy, which that panel sends with the visibility and list it read.
     * Taken as meant, it made the salon private again - a group minted, the community cut.
     */
    it('refuses an old panel that would make private again a salon made public since', async () => {
      const id = await keyedSalon(['owner2', 'owner']);
      const stale = await service.getChannelAccess(id, 'owner');
      await service.updateChannelAccess(id, 'owner2', false, [], undefined, stale.accessRevision);
      const outcome = await started(
        service.updateChannelAccess(id, 'owner', stale.isPrivate, stale.allowedUsers, 'admins')
      ).outcome;
      expect(outcome).toBe(CHANNEL_ACCESS_CHANGED);
      const row = await ds.getRepository(Channel).findOneByOrFail({ id });
      expect(row).toMatchObject({ isPrivate: false, allowedUsers: [], writePolicy: 'everyone' });

      takeLogged(
        'warn',
        /^\[CHANNEL_ACCESS\] refused - the salon changed since it was read channel=[0-9a-f-]{36} by=owner base=none current=1$/
      );
    });

    /** The mirror (review ADV2): an old panel that read public would make B's private salon public. */
    it('refuses an old panel that would make public a salon made private since', async () => {
      const channels = ds.getRepository(Channel);
      const { id } = await channels.save(
        channels.create({ workspaceId: WS, name: `public-${salonSeq++}`, isPrivate: false })
      );
      const stale = await service.getChannelAccess(id, 'owner');
      await service.updateChannelAccess(id, 'owner2', true, [], undefined, stale.accessRevision);
      const outcome = await started(
        service.updateChannelAccess(id, 'owner', stale.isPrivate, stale.allowedUsers, 'admins')
      ).outcome;
      expect(outcome).toBe(CHANNEL_ACCESS_CHANGED);
      expect(await channels.findOneByOrFail({ id })).toMatchObject({
        isPrivate: true,
        allowedUsers: ['owner2'],
        writePolicy: 'everyone',
      });

      takeLogged(
        'warn',
        /^\[CHANNEL_ACCESS\] refused - the salon changed since it was read channel=[0-9a-f-]{36} by=owner base=none current=1$/
      );
    });

    /**
     * NO BASE, AND A NAME REVOKED SINCE (review ADV3). The old panel's Add sends the list it read plus
     * its pick, LAST; a name in that list may have been revoked through the per-member route since,
     * and granting the whole list put it back - with its key distribution.
     */
    it("grants an old panel's pick alone, never a name revoked since its read", async () => {
      await member('revoked-y', BASE_ROLE);
      await member('picked-z', BASE_ROLE);
      const id = await keyedSalon(['owner2', 'owner', 'revoked-y']);
      const stale = await service.getChannelAccess(id, 'owner');
      await service.removeMemberFromChannel(id, 'revoked-y', 'owner');
      await service.updateChannelAccess(id, 'owner', true, [...stale.allowedUsers, 'picked-z']);
      expect(await allowedOn(id)).toEqual(['owner2', 'owner', 'picked-z']);

      takeLogged(
        'warn',
        /^\[CHANNEL_ACCESS\] baseless rewrite \(client older than the access revision\) - 1 name\(s\) of its list ignored, granted=1 channel=[0-9a-f-]{36} by=owner revision=1$/
      );
    });

    /**
     * THE PER-MEMBER ANSWER IS THE LOCKED ROW, WHOLE (review F3). The removal read the salon private;
     * before its row lock, another admin made it public. The strip then changes nothing (no bump),
     * so the answer is one revision past the panel's - and its visibility must be the locked one,
     * or the panel adopts "private" for a public salon.
     */
    it('answers a removal with the visibility of the row it locked', async () => {
      await member('dropped-f3', BASE_ROLE);
      const id = await keyedSalon(['salons', 'dropped-f3']);
      const panel = await service.getChannelAccess(id, 'salons');
      beforeCall = {
        on: '/members/dropped-f3',
        run: async () => {
          await q(
            `UPDATE channels SET "isPrivate" = false, "allowedUsers" = '',
                    "accessRevision" = "accessRevision" + 1 WHERE id = $1`,
            [id]
          );
        },
      };
      const removed = await service.removeMemberFromChannel(id, 'dropped-f3', 'salons');
      expect(beforeCall).toBeNull();
      expect(removed).toMatchObject({
        isPrivate: false,
        allowedUsers: [],
        accessRevision: panel.accessRevision + 1,
      });
    });

    it('still cuts a member a CURRENT-base rewrite leaves off - the probe above sees a cut', async () => {
      // The control for the two cases above: the same list, sent at the revision the server holds,
      // is a deliberate removal, and the eviction it makes is exactly what `evictionsOf` counts.
      await member('w4-cut', BASE_ROLE);
      const id = await keyedSalon(['salons', 'owner', 'w4-cut']);
      (global.fetch as unknown as jest.Mock).mockClear();
      await service.updateChannelAccess(id, 'salons', true, ['salons', 'owner'], undefined, 0);
      expect(await allowedOn(id)).toEqual(['salons', 'owner']);
      expect(evictionsOf('w4-cut').length).toBeGreaterThan(0);
    });

    it("refuses A's stale rewrite after B's grant, and the grantee keeps access", async () => {
      await member('grantee', BASE_ROLE);
      const id = await salon(['salons', 'owner']);
      const panel = await service.getChannelAccess(id, 'salons');
      expect(panel.accessRevision).toBe(0);
      // B's grant: an administrator joining is one of the real writers of the list.
      await member('admin-b', ADMIN_ROLE);
      await service.joinPrivateChannelAsAdmin(id, 'admin-b');
      expect(await revisionOf(id)).toBe(1);

      const refusal = await service
        .updateChannelAccess(id, 'salons', true, panel.allowedUsers, 'admins', panel.accessRevision)
        .then(
          () => null,
          (e: unknown) => e
        );
      expect(codeOf(refusal)).toBe(CHANNEL_ACCESS_CHANGED);
      expect(((refusal as HttpException).getResponse() as { current: unknown }).current).toEqual(
        expect.objectContaining({
          allowedUsers: ['salons', 'owner', 'admin-b'],
          accessRevision: 1,
          writePolicy: 'everyone',
        })
      );
      expect(await allowedOn(id)).toEqual(['salons', 'owner', 'admin-b']);
      expect(await revisionOf(id)).toBe(1);

      takeLogged(
        'warn',
        /^\[CHANNEL_ACCESS\] refused - the salon changed since it was read channel=[0-9a-f-]{36} by=salons base=0 current=1$/
      );
    });

    it('saves a rewrite at the current revision, and raises it once', async () => {
      await member('next', BASE_ROLE);
      const id = await salon(['salons', 'owner']);
      const saved = await service.updateChannelAccess(
        id,
        'salons',
        true,
        ['salons', 'owner', 'next'],
        'admins',
        0
      );
      expect(saved).toMatchObject({ accessRevision: 1, allowedUsers: ['salons', 'owner', 'next'] });
      expect(await revisionOf(id)).toBe(1);
      // The same admin's next edit, at the revision the save answered, needs no reload.
      await service.updateChannelAccess(id, 'salons', true, saved.allowedUsers, 'everyone', 1);
      expect(await revisionOf(id)).toBe(2);
    });

    it('drops nobody on a baseless rewrite, and still saves its grant', async () => {
      await member('old-grant', BASE_ROLE);
      await member('old-new', BASE_ROLE);
      const id = await salon(['salons', 'owner', 'old-grant']);
      // An old panel that read the list before 'old-grant' was added, now granting 'old-new'.
      await service.updateChannelAccess(id, 'salons', true, ['salons', 'owner', 'old-new']);
      expect(new Set(await allowedOn(id))).toEqual(
        new Set(['salons', 'owner', 'old-grant', 'old-new'])
      );
      expect(await revisionOf(id)).toBe(1);

      takeLogged(
        'warn',
        /^\[CHANNEL_ACCESS\] baseless rewrite \(client older than the access revision\) - 1 name\(s\) of its list ignored, granted=1 channel=[0-9a-f-]{36} by=salons revision=0$/
      );
    });

    it('removes one member through the per-member route, and raises the revision', async () => {
      await member('revoked', BASE_ROLE);
      const id = await salon(['salons', 'revoked']);
      const removed = await service.removeMemberFromChannel(id, 'revoked', 'salons');
      expect(removed).toMatchObject({ success: true, accessRevision: 1, allowedUsers: ['salons'] });
      expect(await allowedOn(id)).toEqual(['salons']);
      expect(await revisionOf(id)).toBe(1);
    });

    it('answers exactly one of two rewrites made at the same revision', async () => {
      await member('race-a', BASE_ROLE);
      await member('race-b', BASE_ROLE);
      const id = await salon(['salons']);
      const outcomes = await Promise.all([
        started(service.updateChannelAccess(id, 'salons', true, ['salons', 'race-a'], undefined, 0))
          .outcome,
        started(service.updateChannelAccess(id, 'salons', true, ['salons', 'race-b'], undefined, 0))
          .outcome,
      ]);
      expect(outcomes.filter((o) => o === 'allowed')).toHaveLength(1);
      expect(outcomes.filter((o) => o === CHANNEL_ACCESS_CHANGED)).toHaveLength(1);
      const winner = outcomes[0] === 'allowed' ? 'race-a' : 'race-b';
      expect(await allowedOn(id)).toEqual(['salons', winner]);
      expect(await revisionOf(id)).toBe(1);

      takeLogged(
        'warn',
        /^\[CHANNEL_ACCESS\] refused - the salon changed since it was read channel=[0-9a-f-]{36} by=salons base=0 current=1$/
      );
      takeLogged(
        'warn',
        '[KEY_DISTRIBUTION] departure ABANDONED reason=access_updated begun=0: The salon access changed meanwhile, retry. - settling what it began'
      );
    });
  });
});
