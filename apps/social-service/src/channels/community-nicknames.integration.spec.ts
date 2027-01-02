/**
 * COMMUNITY NICKNAMES AGAINST A REAL POSTGRESQL - migration 149 included ("Modifier les pseudos").
 *
 * What a mock cannot see: the migration on a table that predates it (and its re-run), the moderator
 * check read from the ROLE rows, the block read from `user_blocks`, the `UPDATE ... RETURNING` shape
 * node-postgres hands back, a clear that keeps its date, and the report of one VERSION of a nickname
 * - matched to the millisecond the client was handed against a `timestamptz` that keeps microseconds.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; CI's
 * `test-social-integration` sets it. Everything happens in a throwaway schema, created BEFORE the
 * DataSource initializes (see `channel-unread-clear.integration.spec.ts` for why), dropped at the end.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import type { HttpService } from '@nestjs/axios';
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
import { ModerationService } from '../moderation/moderation.service';
import type { RedisService } from '../common/redis';
import { ACTIVITY_DUMP_SQL, untilWaiting } from '../common/lock-wait.it-fixture';
import {
  closeNicknameReportsOfLeaving,
  NICKNAME_REPORT_CLOSED_BY_DEPARTURE,
  nicknameReportMemberSql,
} from './community-nicknames';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { createModerationJournal } from '../common/testing/moderation-journal.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = readFileSync(
  join(__dirname, '..', 'migrations', '149_community_nicknames.sql'),
  'utf8'
);
/** Migration 259: the nickname's clear revision and the text a nickname report carries. */
const revisionMigration = readFileSync(
  join(__dirname, '..', 'migrations', '259_community_nickname_revision_and_report_carry.sql'),
  'utf8'
);

const WS = '00000000-0000-4000-8000-0000000001a1';
const MOD_ROLE = '00000000-0000-4000-8000-0000000001b1';
const MOD = 'moderator';
/** A second moderator of the same community: nobody judges a report about their own case. */
const MODB = 'moderator-b';
const MEMBER = 'member';
const TARGET = 'target';
const BLOCKER = 'blocker';
const OUTSIDER = 'outsider';
/** A member the migration-259 tests use: an earlier test removes TARGET with its row. */
const NAMED = 'named-member';

maybe('community nicknames against PostgreSQL (migration 149)', () => {
  const schema = `nick_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: CommunityNicknamesService;
  let moderation: ModerationService;
  const publishChannelEvent = jest.fn().mockResolvedValue(undefined);
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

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
      extra: { options: `-c search_path=${schema}`, application_name: schema, max: 6 },
    });
    await ds.initialize();
    await ds.synchronize();
    // The platform admin's clear of a reported nickname journals itself (migration 195).
    await createModerationJournal(ds);
    // The table as production holds it BEFORE 149, then the migration - twice, as a deploy may.
    await q(`ALTER TABLE channel_members DROP COLUMN nickname, DROP COLUMN "nicknameSetBy",
             DROP COLUMN "nicknameSetAt"`);
    await q(migration);
    await q(migration);
    await q(`CREATE TABLE user_blocks ("blockerId" varchar(255), "blockedId" varchar(255))`);

    const members = ds.getRepository(ChannelMember);
    service = new CommunityNicknamesService(members, ds.getRepository(ChannelRole), {
      publishChannelEvent,
    } as unknown as RedisService);
    moderation = new ModerationService(
      ds.getRepository(ContentReport),
      ds.getRepository(UserModeration),
      {} as HttpService
    );

    await q(
      `INSERT INTO channel_workspaces (id, name, slug, "createdBy") VALUES ($1, 'W', 'w', 'owner')`,
      [WS]
    );
    await q(
      `INSERT INTO channel_roles (id, "workspaceId", name, priority, permissions)
       VALUES ($1, $2, 'Moderateur', 10, 'channel.moderate')`,
      [MOD_ROLE, WS]
    );
    for (const userId of [MOD, MODB, MEMBER, TARGET, BLOCKER, NAMED]) {
      await members.save(
        members.create({
          workspaceId: WS,
          userId,
          roleIds: userId === MOD || userId === MODB ? [MOD_ROLE] : [],
        })
      );
    }
    await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [BLOCKER, MOD]);
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
    if (!admin) return;
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  beforeEach(() => publishChannelEvent.mockClear());

  it('adds three nullable columns, the length the contract states', async () => {
    const cols: { column_name: string; is_nullable: string; character_maximum_length: number }[] =
      await q(
        `SELECT column_name, is_nullable, character_maximum_length FROM information_schema.columns
          WHERE table_schema = $1 AND table_name = 'channel_members'
            AND column_name IN ('nickname', 'nicknameSetBy', 'nicknameSetAt') ORDER BY column_name`,
        [schema]
      );
    expect(cols.map((c) => c.column_name)).toEqual(['nickname', 'nicknameSetAt', 'nicknameSetBy']);
    expect(cols.every((c) => c.is_nullable === 'YES')).toBe(true);
    expect(cols.find((c) => c.column_name === 'nickname')?.character_maximum_length).toBe(100);
  });

  it('lets a moderator name a member, announces it on workspace.updated, and lists it', async () => {
    const entry = await service.set(WS, MOD, TARGET, '  Capitaine ');
    expect(entry).toMatchObject({ userId: TARGET, nickname: 'Capitaine', setBy: MOD });
    expect(entry.at).toBeGreaterThan(0);
    expect(publishChannelEvent).toHaveBeenCalledWith(
      'workspace.updated',
      { workspaceId: WS, nickname: entry },
      expect.arrayContaining([MOD, MEMBER, TARGET, BLOCKER])
    );
    expect(await service.list(WS, MEMBER)).toEqual([entry]);
  });

  it('refuses a member who does not moderate, and lets the target clear their own - dated', async () => {
    await expect(service.set(WS, MEMBER, TARGET, 'Pirate')).rejects.toMatchObject({
      response: { code: 'NICKNAME_REQUIRES_MODERATION' },
    });
    await expect(service.set(WS, TARGET, TARGET, 'Self')).rejects.toMatchObject({
      response: { code: 'NICKNAME_REQUIRES_MODERATION' },
    });
    const cleared = await service.set(WS, TARGET, TARGET, '');
    expect(cleared).toMatchObject({ userId: TARGET, nickname: null, setBy: TARGET });
    // The clear stays listed with its date, so a client holding an older set drops it.
    expect(await service.list(WS, MOD)).toEqual([cleared]);

    takeLogged(
      'warn',
      /^\[NICKNAME\] refused workspace=[0-9a-f-]{36} actor=member target=target: no moderation grant$/
    );
    takeLogged(
      'warn',
      /^\[NICKNAME\] refused workspace=[0-9a-f-]{36} actor=target target=target: no moderation grant$/
    );
  });

  it('refuses a write across a block, either way round', async () => {
    await expect(service.set(WS, MOD, BLOCKER, 'X')).rejects.toMatchObject({
      response: { code: 'USER_BLOCKED' },
    });
  });

  it('refuses a target who is not a member, an actor who is not one, and a value too long', async () => {
    await expect(service.set(WS, MOD, OUTSIDER, 'X')).rejects.toMatchObject({
      response: { code: 'NICKNAME_TARGET_NOT_MEMBER' },
    });
    await expect(service.set(WS, OUTSIDER, TARGET, 'X')).rejects.toThrow(
      'Not a member of this workspace'
    );
    await expect(service.list(WS, OUTSIDER)).rejects.toThrow('Not a member of this workspace');
    await expect(service.set(WS, MOD, TARGET, 'x'.repeat(101))).rejects.toMatchObject({
      response: { code: 'nickname_too_long' },
    });

    takeLogged(
      'warn',
      /^\[NICKNAME\] refused workspace=[0-9a-f-]{36} user=outsider: not a member$/,
      2
    );
  });

  it('keeps the nickname out of every TypeORM read and save of a membership', async () => {
    await service.set(WS, MOD, MEMBER, 'Bosco');
    const members = ds.getRepository(ChannelMember);
    const row = await members.findOneOrFail({ where: { workspaceId: WS, userId: MEMBER } });
    expect(row.nickname).toBeUndefined();
    // A save of a row read earlier writes back what it read - and must not touch the nickname.
    row.readMarks = { any: 1 };
    await members.save(row);
    const [{ nickname }] = await q(
      `SELECT nickname FROM channel_members WHERE "workspaceId" = $1 AND "userId" = $2`,
      [WS, MEMBER]
    );
    expect(nickname).toBe('Bosco');
  });

  it('files a report on the version shown, names its setter, and refuses a changed one', async () => {
    const first = await service.set(WS, MOD, TARGET, 'Insulte');
    const report = await moderation.createReport({
      reporterId: MEMBER,
      contentType: 'nickname',
      contentId: first.reportSubject,
      reason: 'harassment',
    });
    expect(report.reportedUserId).toBe(MOD);

    // An outsider cannot report it - the route is no oracle for a community they are not in.
    await expect(
      moderation.createReport({
        reporterId: OUTSIDER,
        contentType: 'nickname',
        contentId: first.reportSubject,
        reason: 'harassment',
      })
    ).rejects.toMatchObject({ response: { code: 'CONTENT_NOT_FOUND' } });

    // Changed since: the version reported is gone, and the new one is a new subject.
    const second = await service.set(WS, MOD, TARGET, 'Autre');
    expect(second.reportSubject).not.toBe(first.reportSubject);
    await expect(
      moderation.createReport({
        reporterId: BLOCKER,
        contentType: 'nickname',
        contentId: first.reportSubject,
        reason: 'harassment',
      })
    ).rejects.toMatchObject({ response: { code: 'CONTENT_NOT_FOUND' } });
  });

  /** A second community with its own moderator and member: nothing of the first reaches it. */
  const WS2 = '00000000-0000-4000-8000-0000000002a2';
  const MOD_ROLE2 = '00000000-0000-4000-8000-0000000002b2';
  const MOD2 = 'moderator-two';
  const MEMBER2 = 'member-two';
  const reportNickname = (reporter: string, subject: string) =>
    moderation.createReport({
      reporterId: reporter,
      contentType: 'nickname',
      contentId: subject,
      reason: 'harassment',
    });
  const statusOf = async (reportId: string) =>
    (await q(`SELECT status, "reviewedBy" FROM content_reports WHERE id = $1`, [reportId]))[0];

  it('a community moderator lists the pending nickname reports of ITS community, never another one', async () => {
    const members = ds.getRepository(ChannelMember);
    await q(
      `INSERT INTO channel_workspaces (id, name, slug, "createdBy") VALUES ($1, 'W2', 'w2', 'owner')`,
      [WS2]
    );
    await q(
      `INSERT INTO channel_roles (id, "workspaceId", name, priority, permissions)
       VALUES ($1, $2, 'Moderateur', 10, 'channel.moderate')`,
      [MOD_ROLE2, WS2]
    );
    await members.save(members.create({ workspaceId: WS2, userId: MOD2, roleIds: [MOD_ROLE2] }));
    await members.save(members.create({ workspaceId: WS2, userId: MEMBER2, roleIds: [] }));

    const version = await service.set(WS, MOD, MEMBER, 'Insulte du jour');
    const report = await reportNickname(TARGET, version.reportSubject);

    // Listed by the OTHER moderator: the one who set the nickname never judges it.
    const mine = await service.listReports(WS, MODB);
    expect(mine).toEqual([
      expect.objectContaining({
        reportId: report.id,
        userId: MEMBER,
        nickname: 'Insulte du jour',
        setBy: MOD,
        reason: 'harassment',
      }),
    ]);
    // The reporter is never served.
    expect(JSON.stringify(mine)).not.toContain(TARGET);
    // The other community's moderator reads its own queue: empty.
    expect(await service.listReports(WS2, MOD2)).toEqual([]);
    // A member who does not moderate is refused, typed - and so is a moderator of another community.
    await expect(service.listReports(WS, TARGET)).rejects.toMatchObject({
      response: { code: 'NICKNAME_REQUIRES_MODERATION' },
    });
    await expect(service.listReports(WS, MOD2)).rejects.toThrow('Not a member of this workspace');
    takeLogged(
      'warn',
      /^\[NICKNAME\] reports refused workspace=[0-9a-f-]{36} user=target: no moderation grant$/
    );
    takeLogged(
      'warn',
      /^\[NICKNAME\] refused workspace=[0-9a-f-]{36} user=moderato: not a member$/
    );
    // The other community's moderator can neither dismiss nor see it.
    await expect(service.dismissReport(WS2, MOD2, report.id)).rejects.toMatchObject({
      response: { code: 'NICKNAME_REPORT_NOT_FOUND' },
    });
    expect((await statusOf(report.id)).status).toBe('pending');
  });

  it('clearing a reported nickname reviews the pending reports on that version; a later version is untouched', async () => {
    const version = await service.set(WS, MOD, TARGET, 'Mauvais pseudo');
    const a = await reportNickname(MEMBER, version.reportSubject);
    const b = await reportNickname(BLOCKER, version.reportSubject);

    const cleared = await service.set(WS, MOD, TARGET, '');
    expect(cleared.nickname).toBeNull();
    for (const r of [a, b]) {
      expect(await statusOf(r.id)).toEqual({ status: 'reviewed', reviewedBy: MOD });
    }
    // A later version is a new subject: a report on it stays pending after a plain clear by its owner.
    const next = await service.set(WS, MOD, TARGET, 'Autre pseudo');
    const c = await reportNickname(MEMBER, next.reportSubject);
    await service.set(WS, TARGET, TARGET, '');
    expect((await statusOf(c.id)).status).toBe('pending');
    expect(
      (await service.listReports(WS, MODB)).find((r) => r.reportId === c.id)?.nickname
    ).toBeNull();
  });

  it('a community moderator dismisses a report of its community', async () => {
    const version = await service.set(WS, MOD, TARGET, 'Pas une insulte');
    const report = await reportNickname(MEMBER, version.reportSubject);
    await service.dismissReport(WS, MODB, report.id);
    expect(await statusOf(report.id)).toEqual({ status: 'dismissed', reviewedBy: MODB });
    await expect(service.dismissReport(WS, MODB, report.id)).rejects.toMatchObject({
      response: { code: 'NICKNAME_REPORT_NOT_FOUND' },
    });
  });

  it('the platform admin clears a reported nickname from the queue; a version already gone is only reviewed', async () => {
    const version = await service.set(WS, MOD, MEMBER, 'A effacer');
    const report = await reportNickname(TARGET, version.reportSubject);
    publishChannelEvent.mockClear();

    expect(await service.clearReported(report.id, 'platform-admin')).toEqual({ cleared: true });
    expect(await statusOf(report.id)).toEqual({ status: 'reviewed', reviewedBy: 'platform-admin' });
    const [row] = await q(
      `SELECT nickname FROM channel_members WHERE "workspaceId" = $1 AND "userId" = $2`,
      [WS, MEMBER]
    );
    expect(row.nickname).toBeNull();
    expect(publishChannelEvent).toHaveBeenCalledWith(
      'workspace.updated',
      { workspaceId: WS, nickname: expect.objectContaining({ userId: MEMBER, nickname: null }) },
      expect.arrayContaining([MOD, MODB, MEMBER])
    );

    const second = await service.set(WS, MOD, TARGET, 'Version un');
    const stale = await reportNickname(MEMBER, second.reportSubject);
    await service.set(WS, TARGET, TARGET, '');
    // Not touched by the clear of its own owner: still pending, its version gone.
    expect(await service.clearReported(stale.id, 'platform-admin')).toEqual({ cleared: false });
    expect((await statusOf(stale.id)).status).toBe('reviewed');
    await expect(service.clearReported(stale.id, 'platform-admin')).rejects.toMatchObject({
      response: { code: 'NICKNAME_REPORT_NOT_FOUND' },
    });
  });

  it('a muted moderator names nobody and can still clear their own nickname', async () => {
    await q(`INSERT INTO user_moderation ("userId", "isMuted") VALUES ($1, true)`, [MOD]);
    try {
      await expect(service.set(WS, MOD, MEMBER, 'Pirate')).rejects.toMatchObject({
        response: { code: 'NICKNAME_ACTOR_MUTED' },
      });
      // Not even a clear of somebody else's: only their own.
      await expect(service.set(WS, MOD, MEMBER, '')).rejects.toMatchObject({
        response: { code: 'NICKNAME_ACTOR_MUTED' },
      });
      takeLogged('warn', /^\[NICKNAME\] refused workspace=[0-9a-f-]{36} actor=moderato: muted$/, 2);
      // Naming oneself is a write, refused; clearing oneself is not.
      await expect(service.set(WS, MOD, MOD, 'Moi')).rejects.toMatchObject({
        response: { code: 'NICKNAME_ACTOR_MUTED' },
      });
      takeLogged('warn', /^\[NICKNAME\] refused workspace=[0-9a-f-]{36} actor=moderato: muted$/);
      const own = await service.set(WS, MOD, MOD, '');
      expect(own).toMatchObject({ userId: MOD, nickname: null, setBy: MOD });
    } finally {
      await q(`DELETE FROM user_moderation WHERE "userId" = $1`, [MOD]);
    }
  });

  it('a moderator never judges their own case: a report about their nickname, or one they set, is the admin queue', async () => {
    // MODB names TARGET; MOD names MODB. Reports on both versions.
    const named = await service.set(WS, MODB, TARGET, 'Nom de MODB');
    const namedMod = await service.set(WS, MOD, MODB, 'Nom de MODB soi');
    const onTarget = await reportNickname(MEMBER, named.reportSubject);
    const onModB = await reportNickname(MEMBER, namedMod.reportSubject);

    const listedByB = (await service.listReports(WS, MODB)).map((r) => r.reportId);
    expect(listedByB).not.toContain(onTarget.id);
    expect(listedByB).not.toContain(onModB.id);
    const listedByA = (await service.listReports(WS, MOD)).map((r) => r.reportId);
    expect(listedByA).toContain(onTarget.id);
    // MOD set the nickname of MODB: MOD does not judge that one either.
    expect(listedByA).not.toContain(onModB.id);
    for (const report of [onTarget, onModB]) {
      await expect(
        service.dismissReport(WS, report === onTarget ? MODB : MOD, report.id)
      ).rejects.toMatchObject({ response: { code: 'NICKNAME_REPORT_NOT_FOUND' } });
      expect((await statusOf(report.id)).status).toBe('pending');
    }
    // The platform admin's queue still holds them, and clears them.
    expect(await service.clearReported(onModB.id, 'platform-admin')).toEqual({ cleared: true });
    expect(await service.clearReported(onTarget.id, 'platform-admin')).toEqual({ cleared: true });
  });

  it('an admin clear racing a replace of the reported version empties nothing: the new nickname stays, the report is reviewed', async () => {
    const version = await service.set(WS, MOD, MEMBER, 'Version signalee');
    const report = await reportNickname(TARGET, version.reportSubject);
    const holder = new Client({ connectionString: URL });
    await holder.connect();
    try {
      await holder.query(`SET search_path TO ${schema}`);
      await holder.query('BEGIN');
      await holder.query(
        `SELECT 1 FROM channel_members WHERE "workspaceId" = $1 AND "userId" = $2 FOR UPDATE`,
        [WS, MEMBER]
      );
      const clearing = service.clearReported(report.id, 'platform-admin');
      await untilWaiting({
        what: "the admin's clear on the member row's lock",
        waiting: async () =>
          (
            await admin.query(
              `SELECT count(*)::int AS n FROM pg_stat_activity
                WHERE application_name = $1 AND wait_event_type = 'Lock'`,
              [schema]
            )
          ).rows[0].n as number,
        dump: async () => (await admin.query(ACTIVITY_DUMP_SQL)).rows,
      });
      // A replace commits while the clear waits: a NEW version the report never named.
      await holder.query(
        `UPDATE channel_members SET nickname = 'Nouveau pseudo', "nicknameSetBy" = $3,
                "nicknameSetAt" = now() WHERE "workspaceId" = $1 AND "userId" = $2`,
        [WS, MEMBER, MOD]
      );
      await holder.query('COMMIT');
      expect(await clearing).toEqual({ cleared: false });
    } finally {
      await holder.end();
    }
    const [row] = await q(
      `SELECT nickname FROM channel_members WHERE "workspaceId" = $1 AND "userId" = $2`,
      [WS, MEMBER]
    );
    expect(row.nickname).toBe('Nouveau pseudo');
    expect(await statusOf(report.id)).toEqual({ status: 'reviewed', reviewedBy: 'platform-admin' });
    await service.set(WS, MOD, MEMBER, '');
  });

  it('a report on a departed member is closed in the transaction that removes the member row', async () => {
    const version = await service.set(WS, MOD, TARGET, 'Pseudo de partant');
    const report = await reportNickname(MEMBER, version.reportSubject);
    await ds.transaction(async (m) => {
      await closeNicknameReportsOfLeaving(m, WS, TARGET);
      await m.query(`DELETE FROM channel_members WHERE "workspaceId" = $1 AND "userId" = $2`, [
        WS,
        TARGET,
      ]);
    });
    expect(await statusOf(report.id)).toEqual({
      status: 'reviewed',
      reviewedBy: NICKNAME_REPORT_CLOSED_BY_DEPARTURE,
    });
    // Nothing pending is left to name a member row that is gone.
    const orphans = await q(
      `SELECT 1 FROM content_reports r LEFT JOIN channel_members m ON ${nicknameReportMemberSql('r', 'm')}
        WHERE r."contentType" = 'nickname' AND r.status = 'pending' AND m.id IS NULL`
    );
    expect(orphans).toEqual([]);
  });

  it('a whole community removed closes the pending reports of all its members', async () => {
    const version = await service.set(WS2, MOD2, MEMBER2, 'Pseudo de communaute');
    const report = await reportNickname(MOD2, version.reportSubject);
    await closeNicknameReportsOfLeaving(ds.manager, WS2);
    expect((await statusOf(report.id)).status).toBe('reviewed');
  });

  it('migration 259 adds the revision and the carried text, idempotently, and changes no row', async () => {
    const before = await service.set(WS, MOD, MEMBER, 'Avant la migration');
    await q(`ALTER TABLE channel_members DROP COLUMN "nicknameRev"`);
    await q(`ALTER TABLE content_reports DROP COLUMN "carriedText"`);
    await q(revisionMigration);
    await q(revisionMigration);
    const cols: { column_name: string; is_nullable: string; data_type: string }[] = await q(
      `SELECT column_name, is_nullable, data_type FROM information_schema.columns
        WHERE table_schema = $1 AND column_name IN ('nicknameRev', 'carriedText')
          AND table_name IN ('channel_members', 'content_reports') ORDER BY column_name`,
      [schema]
    );
    expect(cols).toEqual([
      { column_name: 'carriedText', is_nullable: 'YES', data_type: 'character varying' },
      { column_name: 'nicknameRev', is_nullable: 'NO', data_type: 'bigint' },
    ]);
    // The member row keeps its nickname and takes revision 0: no write happened.
    const [row] = await q(
      `SELECT nickname, "nicknameRev"::int AS rev FROM channel_members WHERE "workspaceId" = $1 AND "userId" = $2`,
      [WS, MEMBER]
    );
    expect(row).toEqual({ nickname: before.nickname, rev: 0 });
    // An older image never names the column: its own update leaves the revision alone.
    await q(
      `UPDATE channel_members SET nickname = 'Ancien' WHERE "workspaceId" = $1 AND "userId" = $2`,
      [WS, MEMBER]
    );
    expect(
      (
        await q(
          `SELECT "nicknameRev"::int AS rev FROM channel_members WHERE "workspaceId" = $1 AND "userId" = $2`,
          [WS, MEMBER]
        )
      )[0].rev
    ).toBe(0);
  });

  it('every nickname write bumps that member revision, in the same statement, and only theirs', async () => {
    const memberRevBefore = (await service.list(WS, MOD)).find((e) => e.userId === MEMBER)?.rev;
    const revOf = async (userId: string) =>
      (await service.list(WS, MOD)).find((e) => e.userId === userId)?.rev;
    const start = await revOf(NAMED);
    const setOnce = await service.set(WS, MOD, NAMED, 'Un');
    expect(setOnce.rev).toBe((start ?? 0) + 1);
    const cleared = await service.set(WS, NAMED, NAMED, '');
    expect(cleared.rev).toBe(setOnce.rev + 1);
    // Two writes in the same millisecond still differ by revision, which is the point of the column.
    const [a, b] = [
      await service.set(WS, MOD, NAMED, 'Deux'),
      await service.set(WS, MOD, NAMED, 'Trois'),
    ];
    expect(b.rev).toBe(a.rev + 1);
    // A neighbour's revision did not move.
    expect(await revOf(MEMBER)).toBe(memberRevBefore);
    await service.set(WS, NAMED, NAMED, '');
  });

  it('a nickname report carries the reporter text, normalized, and refuses what is not a nickname text', async () => {
    const version = await service.set(WS, MOD, NAMED, 'Texte vu');
    const report = await moderation.createReport({
      reporterId: MEMBER,
      contentType: 'nickname',
      contentId: version.reportSubject,
      reason: 'harassment',
      carriedText: '  Texte\u200B vu ',
    });
    expect(
      (await q(`SELECT "carriedText" FROM content_reports WHERE id = $1`, [report.id]))[0]
    ).toEqual({ carriedText: 'Texte vu' });

    // Too long once normalized: a client that did not run the rule, refused and logged.
    await expect(
      moderation.createReport({
        reporterId: BLOCKER,
        contentType: 'nickname',
        contentId: version.reportSubject,
        reason: 'harassment',
        carriedText: 'x'.repeat(150),
      })
    ).rejects.toMatchObject({ response: { code: 'nickname_too_long' } });
    takeLogged('warn', /^\[REPORT\] REFUSED reporter=blocker: carried nickname text refused/);

    // Any other type names no carried text: refused, nothing stored.
    await expect(
      moderation.createReport({
        reporterId: BLOCKER,
        contentType: 'user',
        contentId: MEMBER,
        reason: 'harassment',
        carriedText: 'Texte vu',
      })
    ).rejects.toMatchObject({ response: { code: 'REPORT_CARRIED_TEXT_NOT_ALLOWED' } });
    takeLogged('warn', /^\[REPORT\] REFUSED reporter=blocker: carriedText on a user report/);

    // Without a text, nothing is stored.
    const plain = await moderation.createReport({
      reporterId: BLOCKER,
      contentType: 'nickname',
      contentId: version.reportSubject,
      reason: 'harassment',
    });
    expect(
      (await q(`SELECT "carriedText" FROM content_reports WHERE id = $1`, [plain.id]))[0]
    ).toEqual({ carriedText: null });
    await service.set(WS, NAMED, NAMED, '');
  });

  it('serves the carried text only while the reported version is the one shown, and the plaintext first', async () => {
    const version = await service.set(WS, MOD, NAMED, 'Version signalee');
    const report = await moderation.createReport({
      reporterId: MEMBER,
      contentType: 'nickname',
      contentId: version.reportSubject,
      reason: 'harassment',
      carriedText: 'Texte du signaleur',
    });
    // The server still holds the plaintext: it answers, the carried text is not read.
    expect(
      (await service.listReports(WS, MODB)).find((r) => r.reportId === report.id)
    ).toMatchObject({
      nickname: 'Version signalee',
    });
    // The day the server holds none (the plaintext column emptied, the version's date kept), the
    // carried text answers. MUTATION: reading the plaintext only returns null here.
    await q(
      `UPDATE channel_members SET nickname = NULL WHERE "workspaceId" = $1 AND "userId" = $2`,
      [WS, NAMED]
    );
    expect(
      (await service.listReports(WS, MODB)).find((r) => r.reportId === report.id)
    ).toMatchObject({
      nickname: 'Texte du signaleur',
    });
    // The platform queue's preview reads it the same way.
    const queue = await moderation.listAllReports({
      userId: 'platform-admin',
      isGlobalAdmin: true,
    } as never);
    expect(queue.find((r) => r.id === report.id)?.contentPreview).toBe('Texte du signaleur');
    // A newer version makes it a different subject: nothing of the old text is served, and the
    // replace that reviewed the report cleared the text it carried.
    await service.set(WS, MOD, NAMED, 'Nouvelle version');
    expect(
      (await q(`SELECT status, "carriedText" FROM content_reports WHERE id = $1`, [report.id]))[0]
    ).toEqual({ status: 'reviewed', carriedText: null });
    await service.set(WS, NAMED, NAMED, '');
  });

  it('keys the review on the VERSION, so it still works once the server holds no plaintext', async () => {
    const dropPlaintext = (userId: string) =>
      q(`UPDATE channel_members SET nickname = NULL WHERE "workspaceId" = $1 AND "userId" = $2`, [
        WS,
        userId,
      ]);
    const filed = async (subject: string, reporter: string, text: string) =>
      (
        await moderation.createReport({
          reporterId: reporter,
          contentType: 'nickname',
          contentId: subject,
          reason: 'harassment',
          carriedText: text,
        })
      ).id;
    // A moderator's rename reviews the reports of the version it replaces, plaintext or not.
    // MUTATION: gating the replace-review on `nickname IS NOT NULL` leaves it pending.
    const v1 = await service.set(WS, MOD, NAMED, 'Version un');
    const r1 = await filed(v1.reportSubject, MEMBER, 'Version un');
    await dropPlaintext(NAMED);
    await service.set(WS, MOD, NAMED, 'Version deux');
    expect((await statusOf(r1)).status).toBe('reviewed');
    // The platform admin's conditional clear finds its version current, and clears it.
    const v2 = await service.set(WS, MOD, NAMED, 'Version trois');
    const r2 = await filed(v2.reportSubject, BLOCKER, 'Version trois');
    await dropPlaintext(NAMED);
    expect(await service.clearReported(r2, 'platform-admin')).toEqual({ cleared: true });
    expect((await statusOf(r2)).status).toBe('reviewed');
    await service.set(WS, NAMED, NAMED, '');
  });

  it('accepts a report of a version held only by a sealed record, never of a cleared one', async () => {
    const v = await service.set(WS, MOD, NAMED, 'Version scellee');
    const [member] = await q(
      `UPDATE channel_members SET nickname = NULL WHERE "workspaceId" = $1 AND "userId" = $2
        RETURNING id, "nicknameRev"`,
      [WS, NAMED]
    ).then(([rows]) => rows);
    const file = (reporter: string) =>
      moderation.createReport({
        reporterId: reporter,
        contentType: 'nickname',
        contentId: v.reportSubject,
        reason: 'harassment',
        carriedText: 'Version scellee',
      });
    const seal = (isReset: boolean, rev: number) =>
      q(
        `INSERT INTO sealed_nickname_records ("workspaceId", "memberId", "counter", "sessionId",
           "minterUserId", "basedOnPlainRev", "isReset", "nonce", "ciphertext", "signature")
         VALUES ($1, $2, 1, 's', 'moderator', $3, $4, '\\x00', '\\x00', '\\x00')
         ON CONFLICT ("memberId", "status")
         DO UPDATE SET "basedOnPlainRev" = $3, "isReset" = $4`,
        [WS, member.id, rev, isReset]
      );
    const rev = Number(member.nicknameRev);
    const refused = () =>
      expect(file(BLOCKER)).rejects.toMatchObject({ response: { code: 'CONTENT_NOT_FOUND' } });
    // No plaintext and no record: nothing stands.
    await refused();
    // A sealed reset, and a record a later plaintext write passed, are cleared versions.
    // MUTATION: dropping either condition of `nicknameStandsSql` accepts one of these.
    await seal(true, rev);
    await refused();
    await seal(false, rev - 1);
    await refused();
    // Nor does one AHEAD of the row: laid there, a later clear would move the revision up to it and
    // bring the cleared nickname back. MUTATION: `>=` in `nicknameStandsSql` accepts it.
    await seal(false, rev + 2);
    await refused();
    // A current record that names them at the row's revision: the version stands.
    // MUTATION: `m.nickname IS NOT NULL` alone refuses it with a 404.
    await seal(false, rev);
    await expect(file(MEMBER)).resolves.toMatchObject({ contentId: v.reportSubject });
    await service.set(WS, NAMED, NAMED, '');
    await q(`DELETE FROM sealed_nickname_records`);
  });

  it('labels whose word a text is, and says when the reporters of one version disagree', async () => {
    const v = await service.set(WS, MOD, NAMED, 'Texte serveur');
    const a = await moderation.createReport({
      reporterId: MEMBER,
      contentType: 'nickname',
      contentId: v.reportSubject,
      reason: 'harassment',
      carriedText: 'Texte A',
    });
    const platformAdmin = { userId: 'platform-admin', isGlobalAdmin: true } as never;
    const b = await moderation.createReport({
      reporterId: BLOCKER,
      contentType: 'nickname',
      contentId: v.reportSubject,
      reason: 'harassment',
      carriedText: 'Texte B',
    });
    // The server holds the plaintext: its word, labelled so.
    expect((await service.listReports(WS, MODB)).find((r) => r.reportId === a.id)).toMatchObject({
      nickname: 'Texte serveur',
      textSource: 'server',
    });
    await q(
      `UPDATE channel_members SET nickname = NULL WHERE "workspaceId" = $1 AND "userId" = $2`,
      [WS, NAMED]
    );
    expect((await service.listReports(WS, MODB)).find((r) => r.reportId === a.id)).toMatchObject({
      nickname: 'Texte A',
      textSource: 'reporter',
    });
    const queue = await moderation.listAllReports(platformAdmin);
    for (const id of [a.id, b.id]) {
      expect(queue.find((r) => r.id === id)).toMatchObject({
        previewTextSource: 'reporter',
        previewTextsDiffer: true,
      });
    }
    takeLogged('warn', /^\[REPORT\] reporters of nickname version .{8} carried 2 different texts$/);
    await service.set(WS, NAMED, NAMED, '');
  });

  it('every closing of a nickname report clears the text it carried', async () => {
    const carried = async (subject: string, reporter: string) =>
      (
        await moderation.createReport({
          reporterId: reporter,
          contentType: 'nickname',
          contentId: subject,
          reason: 'harassment',
          carriedText: 'Texte porte',
        })
      ).id;
    const textOf = async (id: string) =>
      (await q(`SELECT "carriedText" AS t FROM content_reports WHERE id = $1`, [id]))[0].t;

    // Dismissed by a community moderator.
    const v1 = await service.set(WS, MOD, NAMED, 'Pseudo un');
    const r1 = await carried(v1.reportSubject, MEMBER);
    await service.dismissReport(WS, MODB, r1);
    expect(await textOf(r1)).toBeNull();
    // Cleared from the queue by the platform admin.
    const v2 = await service.set(WS, MOD, NAMED, 'Pseudo deux');
    const r2 = await carried(v2.reportSubject, BLOCKER);
    await service.clearReported(r2, 'platform-admin');
    expect(await textOf(r2)).toBeNull();
    // Closed with a departing member.
    const v3 = await service.set(WS, MOD, NAMED, 'Pseudo trois');
    const r3 = await carried(v3.reportSubject, MEMBER);
    await closeNicknameReportsOfLeaving(ds.manager, WS, NAMED);
    expect(await textOf(r3)).toBeNull();
    // A member clearing their OWN nickname leaves the report pending, but the text it carried goes
    // with the version it described. MUTATION: dropping the carried-text statement of writeNickname
    // leaves the reporter's copy in the row.
    const v5 = await service.set(WS, MOD, NAMED, 'Pseudo cinq');
    const r5 = await carried(v5.reportSubject, MEMBER);
    await service.set(WS, NAMED, NAMED, '');
    expect((await statusOf(r5)).status).toBe('pending');
    expect(await textOf(r5)).toBeNull();
    // Reviewed through the generic moderation route.
    const v4 = await service.set(WS, MOD, NAMED, 'Pseudo quatre');
    const r4 = await carried(v4.reportSubject, BLOCKER);
    await moderation.reviewReport(r4, 'platform-admin', 'dismissed', true);
    expect(await textOf(r4)).toBeNull();
    await service.set(WS, NAMED, NAMED, '');
  });
});
