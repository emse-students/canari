import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { ChannelService } from './channel.service';
import { Workspace } from './entities/workspace.entity';
import { Channel } from './entities/channel.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelMessage } from './entities/channel-message.entity';
import { WorkspaceInvite } from './entities/workspace-invite.entity';
import type { RedisService } from '../common/redis';
import { applyChannelSideTables } from '../common/testing/channel-schema.it-fixture';
import { ACTIVITY_DUMP_SQL, settledFlag, untilWaiting } from '../common/lock-wait.it-fixture';
import { CHANNEL_PERMISSIONS } from './permissions';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';

/**
 * A SALON GROUP'S RETIREMENT AND A FLIP TO PRIVATE SERIALISE ON THE SALON ROW - against a real
 * PostgreSQL, with two real transactions.
 *
 * The unit spec (`distribution-group.spec.ts`) proves the ORDER of the calls under a fake that runs
 * transactions one at a time; it cannot prove that `FOR UPDATE` on THAT row gives that exclusion.
 * This does: the retirement parks on a row the flip holds, and the flip parks on a row the
 * retirement holds, read from the server's own lock table.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files.
 */
const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const WS = '00000000-0000-4000-8000-0000000000e1';
const SALON = '00000000-0000-4000-8000-0000000000e2';
const GROUP = '00000000-0000-4000-8000-0000000000e3';
const NEW_GROUP = '00000000-0000-4000-8000-0000000000e4';
const ACTOR = 'actor';

maybe('a group retirement against a flip to private (PostgreSQL)', () => {
  const schema = `flip_retire_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: ChannelService;
  let previousSecret: string | undefined;
  let previousFetch: typeof fetch;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

  const parked = (count: number, operation: Promise<unknown>) =>
    untilWaiting({
      what: 'the call under test',
      atLeast: count,
      settled: settledFlag(operation),
      waiting: async () => {
        const [row]: { n: string }[] = await q(
          `SELECT count(*) AS n FROM pg_stat_activity
           WHERE application_name = $1 AND cardinality(pg_blocking_pids(pid)) > 0`,
          [schema]
        );
        return Number(row.n);
      },
      dump: () => q(ACTIVITY_DUMP_SQL),
    });

  const holder = async (): Promise<Client> => {
    const client = new Client({ connectionString: URL, application_name: schema });
    await client.connect();
    await client.query(`SET search_path TO ${schema}`);
    await client.query('BEGIN');
    return client;
  };
  const release = async (client: Client) => {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  };

  const row = async (): Promise<{ isPrivate: boolean; distributionGroupId: string | null }> =>
    (await q(`SELECT "isPrivate", "distributionGroupId" FROM channels WHERE id = $1`, [SALON]))[0];

  /** The group service, recording each call; `gate` holds the named method until released. */
  const groupService = (gate?: { method: 'DELETE' | 'POST'; until: Promise<void> }) => {
    const calls: string[] = [];
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push(method);
      if (gate && method === gate.method) await gate.until;
      const body = method === 'DELETE' ? { deleted: true } : { groupId: NEW_GROUP, created: true };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    return calls;
  };
  const retire = () =>
    (
      service as unknown as {
        retireChannelDistributionGroup: (c: unknown, reason: string) => Promise<void>;
      }
    ).retireChannelDistributionGroup({ id: SALON, distributionGroupId: GROUP }, 'made_public');

  const reset = async (isPrivate: boolean, group: string | null) =>
    q(
      `UPDATE channels SET "isPrivate" = $2, "distributionGroupId" = $3,
              "allowedUsers" = $4 WHERE id = $1`,
      [SALON, isPrivate, group, isPrivate ? ACTOR : '']
    );

  beforeAll(async () => {
    previousSecret = process.env.INTERNAL_SECRET;
    process.env.INTERNAL_SECRET = 'it-secret';
    previousFetch = global.fetch;
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [Workspace, Channel, ChannelRole, ChannelMember, ChannelMessage, WorkspaceInvite],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema}`, application_name: schema },
    });
    await ds.initialize();
    await ds.synchronize();
    await applyChannelSideTables(q);
    service = new ChannelService(
      ds.getRepository(Workspace),
      ds.getRepository(Channel),
      ds.getRepository(ChannelRole),
      ds.getRepository(ChannelMember),
      ds.getRepository(ChannelMessage),
      ds.getRepository(WorkspaceInvite),
      { publishChannelEvent: jest.fn().mockResolvedValue(undefined) } as unknown as RedisService
    );
    await q(
      `INSERT INTO channel_workspaces (id, name, slug, "createdBy") VALUES ($1, 'W', 'w-flip', $2)`,
      [WS, ACTOR]
    );
    await q(
      `INSERT INTO channels (id, "workspaceId", name, "isPrivate", "allowedUsers", "distributionGroupId")
       VALUES ($1, $2, 'direction', false, '', $3)`,
      [SALON, WS, GROUP]
    );
    const roles = ds.getRepository(ChannelRole);
    const role = await roles.save(
      roles.create({
        workspaceId: WS,
        name: 'Admin',
        permissions: [CHANNEL_PERMISSIONS.MANAGE_WORKSPACE, CHANNEL_PERMISSIONS.MANAGE_CHANNEL],
        priority: 100,
      })
    );
    const members = ds.getRepository(ChannelMember);
    await members.save(members.create({ workspaceId: WS, userId: ACTOR, roleIds: [role.id] }));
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

  it('a retirement parked on a salon row a flip holds reads it private afterwards and deletes nothing', async () => {
    await reset(false, GROUP);
    const calls = groupService();
    // The flip's lock and its commit, as the retirement can only see them: the row is held, then
    // committed private.
    const flip = await holder();
    try {
      await flip.query(`SELECT id FROM channels WHERE id = $1 FOR UPDATE`, [SALON]);
      await flip.query(`UPDATE channels SET "isPrivate" = true WHERE id = $1`, [SALON]);
      const retiring = retire();
      await parked(1, retiring);
      expect(calls).toEqual([]);
      await flip.query('COMMIT');
      await retiring;
      expect(calls).toEqual([]);
      expect(await row()).toEqual({ isPrivate: true, distributionGroupId: GROUP });
      takeLogged(
        'warn',
        `[CHANNEL_GRAINE] group NOT retired channel=${SALON} group=${GROUP} reason=made_public: the salon is private again or names another group, the group is live`
      );
    } finally {
      await release(flip);
    }
  });

  it('a flip arriving while a retirement deletes waits for the row, then mints a fresh group', async () => {
    await reset(false, GROUP);
    let open!: () => void;
    const calls = groupService({
      method: 'DELETE',
      until: new Promise<void>((resolve) => (open = resolve)),
    });
    const retiring = retire();
    // The retirement holds the row and is inside its delete.
    while (!calls.includes('DELETE')) await new Promise((resolve) => setTimeout(resolve, 10));
    const flipping = service.updateChannelAccess(SALON, ACTOR, true, []);
    await parked(1, flipping);
    // The flip is parked on the row: it has minted nothing the delete could remove.
    expect(calls).toEqual(['DELETE']);
    open();
    await Promise.all([retiring, flipping]);
    expect(calls).toEqual(['DELETE', 'POST']);
    expect(await row()).toEqual({ isPrivate: true, distributionGroupId: NEW_GROUP });
  });
});
