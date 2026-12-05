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

const WS = '00000000-0000-4000-8000-0000000001a1';
const MOD_ROLE = '00000000-0000-4000-8000-0000000001b1';
const MOD = 'moderator';
/** A second moderator of the same community: nobody judges a report about their own case. */
const MODB = 'moderator-b';
const MEMBER = 'member';
const TARGET = 'target';
const BLOCKER = 'blocker';
const OUTSIDER = 'outsider';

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
    for (const userId of [MOD, MODB, MEMBER, TARGET, BLOCKER]) {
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
});
