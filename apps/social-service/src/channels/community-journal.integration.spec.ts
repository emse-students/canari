/**
 * THE COMMUNITY MODERATION JOURNAL AGAINST A REAL POSTGRESQL - migration 257 included (owner,
 * 2026-12-06 and 2026-12-26: a community's own moderation is journaled for its CURRENT moderators
 * only, kept 90 days; docs/wiki/community-moderation-journal.md).
 *
 * What a mock cannot see: the two acts writing a row in THEIR transaction (a moderator's delete of
 * someone else's message, a moderator's clear of someone else's nickname), the author's own delete
 * and a plain set writing none, the CHECKs of 257, the scope read from the role rows at every read
 * (a former moderator reads nothing, not even his own lines), the global journal never serving a
 * community row to anyone, and the retention window of the read.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; CI's
 * `test-social-integration` sets it. Everything happens in a throwaway schema.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { ChannelService } from './channel.service';
import type { ChatReelMediaClient } from './chat-reel-media.client';
import { CommunityJournalService } from './community-journal.service';
import { CommunityNicknamesService } from './community-nicknames.service';
import { Workspace } from './entities/workspace.entity';
import { Channel } from './entities/channel.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { ChannelMember } from './entities/channel-member.entity';
import { SealedNicknameRecord } from './entities/sealed-nickname-record.entity';
import { ChannelMessage } from './entities/channel-message.entity';
import { WorkspaceInvite } from './entities/workspace-invite.entity';
import { ContentReport } from '../moderation/entities/content-report.entity';
import { UserModeration } from '../moderation/entities/user-moderation.entity';
import { journalModerationAct, readJournal } from '../moderation/moderation-journal';
import type { RedisService } from '../common/redis';
import { createModerationJournal } from '../common/testing/moderation-journal.it-fixture';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const sql = (name: string) => readFileSync(join(__dirname, '..', 'migrations', name), 'utf8');

const WS = '00000000-0000-4000-8000-0000000002a1';
const WS_OTHER = '00000000-0000-4000-8000-0000000002a2';
const SALON = '00000000-0000-4000-8000-0000000002c1';
const ROLE = '00000000-0000-4000-8000-0000000002e1';
const ROLE_OTHER = '00000000-0000-4000-8000-0000000002e2';
const MOD = 'mod-one';
const MOD_B = 'mod-two';
const MOD_OTHER = 'mod-of-the-other-community';
const ALICE = 'alice';
const BOB = 'bob';
const SIGNATURE = Buffer.alloc(64, 7).toString('base64');

maybe('the community moderation journal against PostgreSQL (migration 257)', () => {
  const schema = `commjournal_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let channels: ChannelService;
  let nicknames: CommunityNicknamesService;
  let journal: CommunityJournalService;
  let index = 0;
  const q = (statement: string, params: unknown[] = []) => ds.query(statement, params);
  const page = { limit: 50, offset: 0 };

  const send = (senderId: string) =>
    channels.sendMessage(SALON, {
      senderId,
      ciphertext: 'c2VhbGVk',
      nonce: 'bm9uY2U=',
      senderSessionId: `session-${senderId}`,
      messageIndex: index++,
      signature: SIGNATURE,
    } as never);
  const rows = (workspaceId = WS) => journal.list(workspaceId, MOD, page);

  beforeAll(async () => {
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
        UserModeration,
        // A nickname write reads it: a version may stand in a sealed record alone.
        SealedNicknameRecord,
      ],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    await ds.synchronize();
    await q(sql('090_channel_message_client_id.sql'));
    await q(sql('093_channel_message_fanout.sql'));
    await createModerationJournal(ds);
    // The global read (`readJournal`) joins core's bio erasures, the users and the associations.
    await q(
      readFileSync(
        join(
          __dirname,
          '..',
          '..',
          '..',
          'core-service',
          'src',
          'migrations',
          '035_bio_erasures.sql'
        ),
        'utf8'
      )
    );
    await q(`CREATE TABLE users (id varchar(255) PRIMARY KEY, "displayName" varchar)`);
    await q(`CREATE TABLE associations (id uuid PRIMARY KEY, name varchar, type varchar)`);
    await q(`CREATE TABLE user_blocks ("blockerId" varchar(255), "blockedId" varchar(255))`);
    const members = ds.getRepository(ChannelMember);
    const roles = ds.getRepository(ChannelRole);
    const redis = { publishChannelEvent: jest.fn().mockResolvedValue(undefined) };
    channels = new ChannelService(
      ds.getRepository(Workspace),
      ds.getRepository(Channel),
      roles,
      members,
      ds.getRepository(ChannelMessage),
      ds.getRepository(WorkspaceInvite),
      redis as unknown as RedisService,
      {} as unknown as ChatReelMediaClient
    );
    jest.spyOn(channels as never, 'notifyChannelRecipients').mockResolvedValue(undefined as never);
    jest.spyOn(channels as never, 'fanoutInBackground').mockReturnValue(undefined as never);
    nicknames = new CommunityNicknamesService(members, roles, redis as unknown as RedisService);
    journal = new CommunityJournalService(members, roles);

    for (const [ws, slug] of [
      [WS, 'a'],
      [WS_OTHER, 'b'],
    ]) {
      await q(
        `INSERT INTO channel_workspaces (id, name, slug, "createdBy") VALUES ($1, $2, $2, 'owner')`,
        [ws, slug]
      );
    }
    await q(
      `INSERT INTO channels (id, "workspaceId", name, "isPrivate", "allowedUsers")
       VALUES ($1, $2, 'general', false, '')`,
      [SALON, WS]
    );
    for (const [id, ws] of [
      [ROLE, WS],
      [ROLE_OTHER, WS_OTHER],
    ]) {
      await roles.save(
        roles.create({
          id,
          workspaceId: ws,
          name: 'Moderateur',
          priority: 50,
          permissions: ['channel.moderate'],
        } as never)
      );
    }
    for (const [ws, userId, roleIds] of [
      [WS, MOD, [ROLE]],
      [WS, MOD_B, [ROLE]],
      [WS, ALICE, []],
      [WS, BOB, []],
      [WS_OTHER, MOD_OTHER, [ROLE_OTHER]],
      [WS_OTHER, ALICE, []],
    ] as [string, string, string[]][]) {
      await members.save(members.create({ workspaceId: ws, userId, roleIds }));
    }
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
    if (!admin) return;
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  beforeEach(async () => {
    await q(`DELETE FROM moderation_journal`);
  });

  it('migration 257 applies twice on the table 195 built, and refuses a community row with no community', async () => {
    await q(sql('257_community_moderation_journal.sql'));
    await expect(
      q(
        `INSERT INTO moderation_journal (act, "actedAs", "targetKind", "targetId", "actorId")
         VALUES ('community_message_removed', 'community', 'community_msg', 'm', 'x')`
      )
    ).rejects.toThrow(/CHK_moderation_journal_community_place/);
  });

  it("a moderator's delete of someone else's message writes ONE row of ids, in the delete's transaction", async () => {
    const sent = await send(ALICE);
    await channels.deleteChannelMessage(SALON, sent.id, MOD);
    const [row, ...rest] = await rows();
    expect(rest).toEqual([]);
    expect(row).toEqual({
      id: expect.any(String),
      act: 'community_message_removed',
      actorId: MOD,
      targetKind: 'community_msg',
      targetId: sent.id,
      parentId: SALON,
      createdAt: expect.any(String),
    });
    // Ids and kinds only: nothing of the message, no name, no association.
    const [raw] = await q(`SELECT * FROM moderation_journal`);
    expect(raw).toMatchObject({
      actedAs: 'community',
      placeCommunityId: WS,
      placeAssociationId: null,
      placeAuthorId: null,
      reason: null,
    });
  });

  it("an author's own delete writes no row, and a delete of an absent message writes none", async () => {
    const sent = await send(ALICE);
    await channels.deleteChannelMessage(SALON, sent.id, ALICE);
    await expect(channels.deleteChannelMessage(SALON, sent.id, MOD)).rejects.toMatchObject({
      response: { code: 'CHANNEL_MESSAGE_NOT_FOUND' },
    });
    expect(await rows()).toEqual([]);
  });

  it("a moderator's clear of another member's nickname is journaled; a set, an own clear and a self-clear are not", async () => {
    await nicknames.set(WS, MOD, ALICE, 'Capitaine');
    await nicknames.set(WS, MOD, ALICE, '');
    await nicknames.set(WS, MOD, BOB, 'Pirate');
    await nicknames.set(WS, BOB, BOB, '');
    await nicknames.set(WS, MOD, MOD, 'Moi');
    await nicknames.set(WS, MOD, MOD, '');
    const out = await rows();
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      act: 'nickname_cleared',
      actorId: MOD,
      targetKind: 'user',
      targetId: ALICE,
      parentId: null,
    });
  });

  it('journals a clear of a nickname held by a sealed record alone, never by one ahead of the row', async () => {
    const plaintextGone = async () => {
      await nicknames.set(WS, MOD, ALICE, 'Capitaine');
      const [[member]] = await q(
        `UPDATE channel_members SET nickname = NULL WHERE "workspaceId" = $1 AND "userId" = $2
          RETURNING id, "nicknameRev"`,
        [WS, ALICE]
      );
      return member as { id: string; nicknameRev: string };
    };
    const seal = (memberId: string, rev: number) =>
      q(
        `INSERT INTO sealed_nickname_records ("workspaceId", "memberId", "counter", "sessionId",
           "minterUserId", "basedOnPlainRev", "isReset", "nonce", "ciphertext", "signature")
         VALUES ($1, $2, 1, 's', $3, $4, false, '\\x00', '\\x00', '\\x00')
         ON CONFLICT ("memberId", "status") DO UPDATE SET "basedOnPlainRev" = $4`,
        [WS, memberId, MOD, rev]
      );
    // A record ahead of the row holds nothing: no act to journal.
    let member = await plaintextGone();
    await seal(member.id, Number(member.nicknameRev) + 1);
    await nicknames.set(WS, MOD, ALICE, '');
    expect(await rows()).toEqual([]);
    // One at the row's revision does: the `FOR UPDATE OF m` read with its EXISTS runs for real.
    member = await plaintextGone();
    await seal(member.id, Number(member.nicknameRev));
    await nicknames.set(WS, MOD, ALICE, '');
    expect(await rows()).toEqual([
      expect.objectContaining({ act: 'nickname_cleared', targetId: ALICE }),
    ]);
    await q(`DELETE FROM sealed_nickname_records`);
  });

  it("a community's journal is read by its CURRENT moderators only, and by none of another community", async () => {
    const sent = await send(ALICE);
    await channels.deleteChannelMessage(SALON, sent.id, MOD);
    // A co-moderator reads the line; a member, a stranger and the other community's moderator do not.
    expect(await journal.list(WS, MOD_B, page)).toHaveLength(1);
    await expect(journal.list(WS, ALICE, page)).rejects.toMatchObject({
      response: { code: 'JOURNAL_REQUIRES_MODERATION' },
    });
    await expect(journal.list(WS, MOD_OTHER, page)).rejects.toMatchObject({
      response: { code: 'NOT_A_COMMUNITY_MEMBER' },
    });
    expect(await journal.list(WS_OTHER, MOD_OTHER, page)).toEqual([]);
    takeLogged(
      'warn',
      /^\[JOURNAL\] refused community=[0-9a-f-]{8} user=alice: no moderation grant$/
    );
    takeLogged('warn', /^\[JOURNAL\] refused community=[0-9a-f-]{8} user=mod-of-t: not a member$/);
  });

  it('a former moderator loses the journal at once, even for the lines of his own acts', async () => {
    const sent = await send(BOB);
    await channels.deleteChannelMessage(SALON, sent.id, MOD_B);
    expect(await journal.list(WS, MOD_B, page)).toHaveLength(1);
    await q(
      `UPDATE channel_members SET "roleIds" = '' WHERE "workspaceId" = $1 AND "userId" = $2`,
      [WS, MOD_B]
    );
    try {
      await expect(journal.list(WS, MOD_B, page)).rejects.toMatchObject({
        response: { code: 'JOURNAL_REQUIRES_MODERATION' },
      });
      // The remaining moderator still reads the same line.
      expect(await journal.list(WS, MOD, page)).toHaveLength(1);
    } finally {
      await q(
        `UPDATE channel_members SET "roleIds" = $3 WHERE "workspaceId" = $1 AND "userId" = $2`,
        [WS, MOD_B, ROLE]
      );
    }
    takeLogged(
      'warn',
      /^\[JOURNAL\] refused community=[0-9a-f-]{8} user=mod-two: no moderation grant$/
    );
  });

  it('the global journal serves a community row to no one, the platform admin included (the actor and peer reads share the same filter, pinned in moderation-journal.spec)', async () => {
    const sent = await send(ALICE);
    await channels.deleteChannelMessage(SALON, sent.id, MOD);
    expect(await readJournal(ds, { userId: 'platform-admin', isGlobalAdmin: true }, page)).toEqual(
      []
    );
  });

  it('keeps a line 90 days and not longer: the read stops at the window the weekly purge deletes by', async () => {
    const sent = await send(ALICE);
    await channels.deleteChannelMessage(SALON, sent.id, MOD);
    await q(`UPDATE moderation_journal SET "createdAt" = now() - interval '89 days'`);
    expect(await rows()).toHaveLength(1);
    await q(`UPDATE moderation_journal SET "createdAt" = now() - interval '91 days'`);
    expect(await rows()).toEqual([]);
  });

  it('refuses an entry whose capacity and community disagree, and writes nothing', async () => {
    await expect(
      journalModerationAct(ds, {
        act: 'community_message_removed',
        capacity: 'community',
        actorId: MOD,
        target: { kind: 'community_msg', id: 'm', channelId: SALON },
      })
    ).rejects.toThrow('go together');
    await expect(
      journalModerationAct(ds, {
        act: 'nickname_cleared',
        capacity: 'moderator',
        communityId: WS,
        actorId: MOD,
        target: { kind: 'user', id: ALICE },
      })
    ).rejects.toThrow('go together');
    expect(await q(`SELECT 1 FROM moderation_journal`)).toEqual([]);
    takeLogged(
      'error',
      /^\[JOURNAL\] community_message_removed by mod-one: capacity community and communityId none disagree - refused$/
    );
    takeLogged(
      'error',
      /^\[JOURNAL\] nickname_cleared by mod-one: capacity moderator and communityId [0-9a-f-]{36} disagree - refused$/
    );
  });
});
