/**
 * WHO A SALON MESSAGE NAMES, KEPT ONLY UNTIL IT IS READ - AGAINST A REAL POSTGRESQL (migration 203).
 *
 * `channel-unread-counts.spec.ts` asserts the SQL's shape against a mock; this file RUNS it. A salon
 * set to "Mentions" must not count a message that names the member (owner report, 2026-12-08), and the
 * server must not keep "who mentioned whom" on the message either: one entry per named reader, written
 * in the send's transaction and deleted when the member's mark passes it, when the message goes, when
 * the member leaves, and at account erasure.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; CI's `test-social-integration`
 * sets it. Locally, against a throwaway PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- channel-unread-mentions.integration
 *
 * Everything happens in a throwaway schema, created BEFORE the DataSource initializes (see
 * `channel-unread-clear.integration.spec.ts`), and dropped at the end.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client, types } from 'pg';
import { DataSource, Repository } from 'typeorm';
import { ChannelService } from './channel.service';
import { ERASURE_STATEMENTS } from '../internal/account-erasure';
import { Workspace } from './entities/workspace.entity';
import { Channel } from './entities/channel.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelMessage } from './entities/channel-message.entity';
import { WorkspaceInvite } from './entities/workspace-invite.entity';
import type { RedisService } from '../common/redis';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migrations = ['093_channel_message_fanout.sql', '203_channel_unread_mentions.sql'].map((f) =>
  readFileSync(join(__dirname, '..', 'migrations', f), 'utf8')
);

const WS = '00000000-0000-4000-8000-0000000000b1';
const SALON = '00000000-0000-4000-8000-0000000000d1';
const SECRET = '00000000-0000-4000-8000-0000000000d2'; // private: only AUTHOR and INSIDER read it
const AUTHOR = 'author';
const ME = 'me';
const OTHER = 'other';
const INSIDER = 'insider';
const SIGNATURE = Buffer.alloc(64, 7).toString('base64');

maybe('the unread count of a salon at mentions, against PostgreSQL (migration 203)', () => {
  const schema = `mentions_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: ChannelService;
  let members: Repository<ChannelMember>;
  let index = 0;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);
  const entries = async (userId: string): Promise<number> =>
    Number(
      (
        await q(`SELECT count(*)::int AS n FROM channel_unread_mentions WHERE "userId" = $1`, [
          userId,
        ])
      )[0].n
    );
  const entriesOf = async (messageId: string, userId: string): Promise<number> =>
    Number(
      (
        await q(
          `SELECT count(*)::int AS n FROM channel_unread_mentions WHERE "messageId" = $1 AND "userId" = $2`,
          [messageId, userId]
        )
      )[0].n
    );
  const counted = async (userId: string, channelId = SALON) =>
    (await service.listUnreadCounts(userId)).counts[channelId] ?? 0;
  /** One send as the AUTHOR's client makes it, naming `mentioned` in the clear. */
  const send = async (mentioned: string[] | undefined, channelId = SALON) => {
    const row = await service.sendMessage(channelId, {
      senderId: AUTHOR,
      ciphertext: 'c2VhbGVk',
      nonce: 'bm9uY2U=',
      senderSessionId: 'session-author',
      messageIndex: index++,
      signature: SIGNATURE,
      ...(mentioned ? { mentionedUserIds: mentioned } : {}),
    } as never);
    return row.id;
  };
  const setLevel = (userId: string, level: string) =>
    q(
      `UPDATE channel_members SET "notifLevels" = jsonb_build_object($2::text, $3::text) WHERE "userId" = $1`,
      [userId, SALON, level]
    );

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    // Production stores "createdAt" as a bare timestamp (baseline.sql) and runs with PostgreSQL and
    // node both on UTC. Here node-pg would read that bare timestamp in the HOST zone, an hour off
    // on a Paris machine, and the service would bound a read mark it was rightly given. Pin both
    // sides to UTC (session zone below, parser here), as production is, so the spec means the same
    // on any host. The parser is per test file: jest gives each file its own module registry.
    types.setTypeParser(1114, (value: string) => new Date(`${value.replace(' ', 'T')}Z`));
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [Workspace, Channel, ChannelRole, ChannelMember, ChannelMessage, WorkspaceInvite],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema} -c timezone=UTC` },
    });
    await ds.initialize();
    await ds.synchronize();
    for (const sql of migrations) await ds.query(sql);
    // Applied twice: the CD step may repeat a file.
    await ds.query(migrations[1]);
    members = ds.getRepository(ChannelMember);
    service = new ChannelService(
      ds.getRepository(Workspace),
      ds.getRepository(Channel),
      ds.getRepository(ChannelRole),
      members,
      ds.getRepository(ChannelMessage),
      ds.getRepository(WorkspaceInvite),
      {
        publishChannelEvent: jest.fn().mockResolvedValue(undefined),
      } as unknown as RedisService
    );
    jest.spyOn(service as never, 'notifyChannelRecipients').mockResolvedValue(undefined as never);
    await q(
      `INSERT INTO channel_workspaces (id, name, slug, "createdBy") VALUES ($1, 'W', 'w', 'owner')`,
      [WS]
    );
    await q(
      `INSERT INTO channels (id, "workspaceId", name, "isPrivate", "allowedUsers") VALUES
         ($1, $3, 'general', false, ''), ($2, $3, 'secret', true, 'author,insider')`,
      [SALON, SECRET, WS]
    );
    for (const userId of [AUTHOR, ME, OTHER, INSIDER]) {
      await members.save(members.create({ workspaceId: WS, userId }));
    }
    // Joined long ago, so the arrival floor never hides what this file posts.
    await q(`UPDATE channel_members SET "createdAt" = '2026-01-01'`);
    await setLevel(ME, 'mentions');
    await setLevel(OTHER, 'mentions');
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
    if (!admin) return;
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  it('a send names its readers in a table, never on the message', async () => {
    const id = await send([ME.toUpperCase(), 'nobody-here']);
    const [row]: { metadata: Record<string, unknown> }[] = await q(
      `SELECT metadata FROM channel_messages WHERE id = $1`,
      [id]
    );
    // A flag says the row is tracked; no id of who it names is on the message.
    expect(row.metadata).toMatchObject({ mentionsTracked: true });
    // QUOTED ids: the flag's own name contains "me", so a bare substring would match it.
    expect(JSON.stringify(row.metadata)).not.toMatch(/"(me|nobody-here)"/i);
    const stored: { userId: string }[] = await q(
      `SELECT "userId" FROM channel_unread_mentions WHERE "messageId" = $1`,
      [id]
    );
    // Matched case-insensitively to the member, and a name that is no member leaves nothing.
    expect(stored).toEqual([{ userId: ME }]);
  });

  it('counts, at mentions, only what names the caller; at all, everything', async () => {
    await send(undefined); // names nobody
    await send([OTHER]); // names someone else
    // ME is at mentions: only the first send named them. OTHER (also at mentions): only the third.
    expect(await counted(ME)).toBe(1);
    expect(await counted(OTHER)).toBe(1);
    await setLevel(ME, 'all');
    expect(await counted(ME)).toBe(3);
    await setLevel(ME, 'mentions');
  });

  it('counts a vouched @tous and a row written before the table, hides a tracked row naming nobody', async () => {
    await q(
      `INSERT INTO channel_messages ("workspaceId", "channelId", "authorId", content, metadata)
       VALUES ($1, $2, 'author', 'x', '{"mentionsEveryone": true, "mentionsTracked": true}'),
              ($1, $2, 'author', 'x', '{}')`,
      [WS, SALON]
    );
    // before: 1 (the send naming ME); now + the @tous + the legacy row.
    expect(await counted(ME)).toBe(3);
    await q(
      `DELETE FROM channel_messages WHERE metadata = '{}'::jsonb OR metadata ? 'mentionsEveryone'`
    );
    expect(await counted(ME)).toBe(1);
  });

  it('a private salon names only a member who can read it', async () => {
    const id = await send([ME, INSIDER], SECRET);
    const stored: { userId: string }[] = await q(
      `SELECT "userId" FROM channel_unread_mentions WHERE "messageId" = $1`,
      [id]
    );
    expect(stored).toEqual([{ userId: INSIDER }]);
  });

  it('a silent row, and an author naming themselves, leave nothing', async () => {
    const before = Number((await q(`SELECT count(*)::int AS n FROM channel_unread_mentions`))[0].n);
    await send([AUTHOR]);
    await service.sendMessage(SALON, {
      senderId: AUTHOR,
      ciphertext: 'c2VhbGVk',
      nonce: 'bm9uY2U=',
      senderSessionId: 'session-author',
      messageIndex: index++,
      signature: SIGNATURE,
      silent: true,
      mentionedUserIds: [ME],
    } as never);
    expect(Number((await q(`SELECT count(*)::int AS n FROM channel_unread_mentions`))[0].n)).toBe(
      before
    );
  });

  it('is DELETED when the member reads past it, and only theirs', async () => {
    expect(await entries(ME)).toBeGreaterThan(0);
    const othersBefore = await entries(OTHER);
    const [newest]: { at: string }[] = await q(
      `SELECT floor(extract(epoch from max("createdAt")) * 1000)::bigint AS at FROM channel_messages WHERE "channelId" = $1`,
      [SALON]
    );
    await service.advanceChannelReadMark(SALON, ME, Number(newest.at));
    expect(await entries(ME)).toBe(0);
    expect(await counted(ME)).toBe(0);
    expect(await entries(OTHER)).toBe(othersBefore);
  });

  it('is DELETED by "mark everything as read" too', async () => {
    await send([OTHER, ME]);
    expect(await entries(OTHER)).toBeGreaterThan(0);
    const answer = await service.clearWorkspaceUnread(WS, OTHER, Date.now() + 1000);
    expect(Object.keys(answer.cleared)).toContain(SALON);
    expect(await entries(OTHER)).toBe(0);
    expect(await counted(OTHER)).toBe(0);
    // No push transport in the spec: the mark-all path logs its notify failure, as in the clear spec.
    takeLogged('warn', '[CHANNEL_PUSH] notify failed for user=other: unknown error');
  });

  it('goes with its message, and with the member who leaves', async () => {
    // By message id: an earlier test may leave an entry of ME that this one must not count.
    const id = await send([ME]);
    expect(await entriesOf(id, ME)).toBe(1);
    await q(`DELETE FROM channel_messages WHERE id = $1`, [id]);
    expect(await entriesOf(id, ME)).toBe(0);

    const kept = await send([ME]);
    expect(await entriesOf(kept, ME)).toBe(1);
    await ds.transaction((m) =>
      (service as never as { dropMentionsOfLeaver: Function }).dropMentionsOfLeaver(m, WS, ME)
    );
    expect(await entries(ME)).toBe(0);
  });

  it('goes at account erasure, by the account id', async () => {
    const id = await send([ME]);
    expect(await entriesOf(id, ME)).toBe(1);
    const statement = ERASURE_STATEMENTS.find((s) => s.label === 'channel_unread_mentions');
    expect(statement).toBeDefined();
    await q(statement!.sql, [ME]);
    expect(await entriesOf(id, ME)).toBe(0);
    expect(await entries(ME)).toBe(0);
  });
});
