/**
 * A WRITE TO A USER'S TAG, MODERATION RECORD, REPORT OR ROLE HISTORY NEVER SAVES THE ROW IT READ,
 * AGAINST A REAL POSTGRESQL.
 *
 * A grant or renewal of a tag and a mute are ONE `INSERT ... ON CONFLICT` statement; an unmute, a
 * report review and a role history edit write the COLUMNS they own, keyed by the row. A TypeORM
 * `save` of the entity read earlier is not that - it writes back every column changed since the
 * read, and inserts the row again when it was deleted meanwhile; and a read then an insert lets two
 * first writes both insert. Each case lets a concurrent writer commit between the service's read and
 * its write - the writer runs from inside the service's own repository call, so the interleaving is
 * deterministic (never a sleep).
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; CI's
 * `test-social-integration` sets it. Locally, against a throwaway PostgreSQL:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- user-grant-write-gone.integration
 *
 * Everything happens in a throwaway schema created BEFORE the DataSource initializes (see
 * `channel-unread-clear.integration.spec.ts` for why that order), dropped at the end.
 */
import * as crypto from 'crypto';
import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource, Repository } from 'typeorm';
import { UserTag } from './entities/user-tag.entity';
import { UserTagService } from './user-tag.service';
import { UserModeration } from '../moderation/entities/user-moderation.entity';
import { ContentReport } from '../moderation/entities/content-report.entity';
import { ModerationService } from '../moderation/moderation.service';
import { AssociationRoleHistory } from '../associations/entities/association-role-history.entity';
import { UserProfileService } from '../associations/user-profile.service';
import type { AssociationMember } from '../associations/entities/association-member.entity';
import type { Association } from '../associations/entities/association.entity';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { createModerationJournal } from '../common/testing/moderation-journal.it-fixture';
import { createNotificationPreferenceTable } from '../posts/post-notifications.it-schema';
import { settledFlag, untilWaiting } from '../common/lock-wait.it-fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe('a tag, moderation, report or role history write against PostgreSQL', () => {
  const schema = `grant_write_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let tags: Repository<UserTag>;
  let mutes: Repository<UserModeration>;
  let tagService: UserTagService;
  let moderation: ModerationService;
  let reports: Repository<ContentReport>;
  let history: Repository<AssociationRoleHistory>;
  let profiles: UserProfileService;

  /**
   * Runs `hook` once, at the first moment a concurrent writer can land between the service's read
   * of `repo` and its write: right after its next `findOne` has answered, or right before its
   * next `update`/`save`/`query` when it reads nothing first - or, with `opts.transaction`, right before
   * the transaction it opens on the repository's manager (a mute and an unmute journal themselves in
   * one, decision 13). Every spy is gone before `hook` runs, so the hook's own calls are real. Answers
   * whether it ran, so a case proves its interleaving.
   */
  const interleave = <T extends object>(
    repo: Repository<T>,
    hook: () => Promise<unknown>,
    opts: { transaction?: boolean } = {}
  ): (() => boolean) => {
    let ran = false;
    const spies: jest.SpyInstance[] = [];
    const fire = async () => {
      for (const sp of spies) sp.mockRestore();
      ran = true;
      await hook();
    };
    const target = repo as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    const read = target.findOne.bind(repo);
    spies.push(
      jest.spyOn(repo, 'findOne').mockImplementation((async (...args: unknown[]) => {
        const answer = await read(...args);
        await fire();
        return answer;
      }) as never)
    );
    for (const m of ['update', 'save', 'query'] as const) {
      const write = target[m].bind(repo);
      spies.push(
        jest.spyOn(repo, m).mockImplementation((async (...args: unknown[]) => {
          await fire();
          return write(...args);
        }) as never)
      );
    }
    if (opts.transaction) {
      const manager = repo.manager as unknown as Record<
        string,
        (...a: unknown[]) => Promise<unknown>
      >;
      const open = manager.transaction.bind(repo.manager);
      spies.push(
        jest.spyOn(repo.manager, 'transaction').mockImplementation((async (...args: unknown[]) => {
          await fire();
          return open(...args);
        }) as never)
      );
    }
    return () => ran;
  };

  /** The journal rows naming `userId` as their target, oldest first (`act:actor`). */
  const journaled = async (userId: string): Promise<string[]> =>
    (
      (await ds.query(
        `SELECT act, "actorId" FROM moderation_journal WHERE "targetId" = $1 ORDER BY "createdAt", act`,
        [userId]
      )) as { act: string; actorId: string }[]
    ).map((r) => `${r.act}:${r.actorId}`);

  // ONE issuer for every grant: a renewal is a grant by the association that issued the row (a
  // grant never renews a row another association issued).
  const ISSUER = crypto.randomUUID();
  const grant = (userId: string, grantedBy: string, metadata: Record<string, unknown>) =>
    tagService.grantOrRenew({
      userId,
      tagName: 'cotisant:it-2026-2027',
      issuingAssocId: ISSUER,
      grantedBy,
      expiresAt: new Date('2027-09-01T00:00:00Z'),
      metadata,
    });
  const tagOf = (userId: string) =>
    tags.findOne({ where: { userId, tagName: 'cotisant:it-2026-2027' } });

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [UserTag, UserModeration, ContentReport, AssociationRoleHistory],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    await ds.synchronize();
    await createModerationJournal(ds);
    await createNotificationPreferenceTable((sql) => ds.query(sql));
    // A mute is told to the muted account (`moderation_notice`, decision 14).
    await ds.query(
      `CREATE TABLE IF NOT EXISTS post_notifications (id serial PRIMARY KEY, "postId" varchar NOT NULL,
         "recipientId" varchar, type varchar NOT NULL DEFAULT '', "actorId" varchar,
         "actorName" varchar, meta jsonb, text varchar NOT NULL)`
    );
    tags = ds.getRepository(UserTag);
    mutes = ds.getRepository(UserModeration);
    tagService = new UserTagService(tags);
    reports = ds.getRepository(ContentReport);
    moderation = new ModerationService(reports, mutes, {} as never);
    history = ds.getRepository(AssociationRoleHistory);
    // The association reads only LABEL a role history row and check an id exists; the rows judged
    // here are the role history's, so those two answer from a stub.
    const assoStub = {
      exists: async () => true,
      createQueryBuilder: () => ({ where: () => ({ getMany: async () => [] }) }),
    } as unknown as Repository<Association>;
    profiles = new UserProfileService({} as Repository<AssociationMember>, assoStub, history);
    // No budget here: every integration spec has one, `jest-integration-budget.cjs`.
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (ds?.isInitialized) await ds.destroy();
    if (!admin) return;
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  it('a renewal across a revoke grants a NEW row, never the revoked one written back', async () => {
    const userId = crypto.randomUUID();
    const first = await grant(userId, 'first-grantor', { first: true });
    const ran = interleave(tags, () => tagService.revokeByName(userId, first.tagName, ISSUER));
    await grant(userId, 'second-grantor', { second: true });
    expect(ran()).toBe(true);
    const row = await tagOf(userId);
    expect(row?.id).not.toBe(first.id);
    expect(row).toMatchObject({ grantedBy: 'second-grantor', metadata: { second: true } });
  });

  it('two renewals of one tag keep both their metadata keys', async () => {
    const userId = crypto.randomUUID();
    await grant(userId, 'g', { origin: 1 });
    const ran = interleave(tags, () => grant(userId, 'g', { inner: 2 }));
    await grant(userId, 'g', { outer: 3 });
    expect(ran()).toBe(true);
    expect((await tagOf(userId))?.metadata).toEqual({ origin: 1, inner: 2, outer: 3 });
  });

  it('an unmute across a deletion of the record is refused and leaves no record', async () => {
    const userId = crypto.randomUUID();
    await moderation.muteUser(userId, 'moderator', 'reason', true);
    const ran = interleave(mutes, () => mutes.delete({ userId }), { transaction: true });
    const outcome = await moderation.unmuteUser(userId, 'moderator', true).then(
      () => 'unmuted',
      (e: unknown) => e
    );
    expect(ran()).toBe(true);
    expect(outcome).toBeInstanceOf(NotFoundException);
    expect(await mutes.findOne({ where: { userId } })).toBeNull();
    // The refused unmute rolled back with its journal row: the mute alone is journaled.
    expect(await journaled(userId)).toEqual(['user_muted:moderator']);

    takeLogged(
      'warn',
      /^\[MUTE\] unmute refused: no moderation record user=[0-9a-f]{6,8} affected=0$/
    );
  });

  it('a mute and an unmute with nobody racing them write their columns', async () => {
    const userId = crypto.randomUUID();
    await moderation.muteUser(userId, 'moderator', 'reason', true);
    await moderation.muteUser(userId, 'moderator-2', 'again', true);
    expect(await mutes.findOne({ where: { userId } })).toMatchObject({
      isMuted: true,
      mutedBy: 'moderator-2',
      mutedReason: 'again',
    });
    await moderation.unmuteUser(userId, 'moderator', true);
    expect(await mutes.findOne({ where: { userId } })).toMatchObject({
      isMuted: false,
      mutedBy: null,
      mutedReason: null,
    });
    // A mute row keeps only its last writer; the journal keeps every act, each with its actor.
    expect(await journaled(userId)).toEqual([
      'user_muted:moderator',
      'user_muted:moderator-2',
      'user_unmuted:moderator',
    ]);
  });

  it('two first grants of one tag leave ONE row and neither fails', async () => {
    const userId = crypto.randomUUID();
    const ran = interleave(tags, () => grant(userId, 'inner', { inner: 1 }));
    await grant(userId, 'outer', { outer: 2 });
    expect(ran()).toBe(true);
    expect(await tags.count({ where: { userId } })).toBe(1);
    expect((await tagOf(userId))?.metadata).toEqual({ inner: 1, outer: 2 });
  });

  it('two first mutes of one user leave ONE record holding the later mute', async () => {
    const userId = crypto.randomUUID();
    const ran = interleave(mutes, () => moderation.muteUser(userId, 'inner', 'first', true), {
      transaction: true,
    });
    await moderation.muteUser(userId, 'outer', 'second', true);
    expect(ran()).toBe(true);
    expect(await mutes.count({ where: { userId } })).toBe(1);
    expect(await mutes.findOne({ where: { userId } })).toMatchObject({
      isMuted: true,
      mutedBy: 'outer',
      mutedReason: 'second',
    });
  });

  /**
   * Sessions waiting on `mute:<userId>`, read from `pg_locks` on the key itself (never the whole
   * database) by `admin`, which is outside any transaction: inside one, the server's activity views
   * are a snapshot frozen at the first read and the wait could never be seen.
   */
  const waitingOnMuteKey = async (userId: string): Promise<number> =>
    (
      await admin.query(
        `SELECT count(*)::int AS n FROM pg_locks l, (SELECT hashtextextended($1, 0) AS h) k
          WHERE l.locktype = 'advisory' AND NOT l.granted
            AND l.classid = ((k.h >> 32) & 4294967295)::bigint::oid
            AND l.objid = (k.h & 4294967295)::bigint::oid`,
        [`mute:${userId}`]
      )
    ).rows[0].n as number;

  /** A second session holding `mute:<userId>` until `release()`: a mute caught in the middle of its work. */
  const holdMuteKey = async (userId: string) => {
    const holder = new Client({ connectionString: URL });
    await holder.connect();
    await holder.query('BEGIN');
    await holder.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`mute:${userId}`]);
    return {
      release: async () => {
        await holder.query('COMMIT');
        await holder.end();
      },
    };
  };

  it('two CONCURRENT first mutes of one user tell them exactly once and journal both', async () => {
    const userId = crypto.randomUUID();
    const told = async () =>
      (
        await ds.query(
          `SELECT count(*)::int AS n FROM post_notifications
            WHERE "recipientId" = $1 AND type = 'moderation_notice'`,
          [userId]
        )
      )[0].n as number;
    // The overlap is FORCED: both mutes are parked on the user's lock before either may read.
    const held = await holdMuteKey(userId);
    try {
      const first = moderation.muteUser(userId, 'one', 'first', true);
      await untilWaiting({
        what: 'the first mute',
        waiting: () => waitingOnMuteKey(userId),
        settled: settledFlag(first),
        dump: async () => admin.query(`SELECT pid, state, wait_event_type FROM pg_stat_activity`),
      });
      const second = moderation.muteUser(userId, 'two', 'second', true);
      await untilWaiting({
        what: 'the second mute',
        waiting: () => waitingOnMuteKey(userId),
        atLeast: 2,
        settled: settledFlag(second),
        dump: async () => admin.query(`SELECT pid, state, wait_event_type FROM pg_stat_activity`),
      });
      await held.release();
      await Promise.all([first, second]);
    } finally {
      await held.release().catch(() => undefined);
    }
    expect(await told()).toBe(1);
    expect(await journaled(userId)).toHaveLength(2);
    expect(await mutes.count({ where: { userId } })).toBe(1);
  });

  it('an UNMUTE waits for a mute in flight: it cannot commit between the mute read "muted" and its write', async () => {
    const userId = crypto.randomUUID();
    await moderation.muteUser(userId, 'first', 'first', true);
    // `held` stands for a re-mute that has read "muted" and not yet written (told: nobody).
    const held = await holdMuteKey(userId);
    try {
      const unmute = moderation.unmuteUser(userId, 'moderator', true);
      const waited = await untilWaiting({
        what: 'the unmute',
        waiting: () => waitingOnMuteKey(userId),
        settled: settledFlag(unmute),
      });
      expect(waited.outcome).toBe('waiting');
      await held.release();
      await unmute;
    } finally {
      await held.release().catch(() => undefined);
    }
    expect(await mutes.findOne({ where: { userId } })).toMatchObject({ isMuted: false });
  });

  const report = (): Promise<ContentReport> =>
    reports.save(
      reports.create({
        reporterId: crypto.randomUUID(),
        // About a person: the journal places a person's report without reading the post tables.
        contentType: 'user',
        contentId: crypto.randomUUID(),
        reason: 'spam',
        reportedUserId: crypto.randomUUID(),
      })
    );

  it('a review writes its three columns and keeps a party rewritten since its read', async () => {
    const filed = await report();
    const ran = interleave(
      reports,
      () =>
        reports.update({ id: filed.id }, { reporterId: '[deleted]', reportedUserId: '[deleted]' }),
      { transaction: true }
    );
    const reviewed = await moderation.reviewReport(filed.id, 'moderator', 'reviewed');
    expect(ran()).toBe(true);
    expect(await reports.findOne({ where: { id: filed.id } })).toMatchObject({
      status: 'reviewed',
      reviewedBy: 'moderator',
      reporterId: '[deleted]',
      reportedUserId: '[deleted]',
    });
    expect(reviewed.reporterId).toBe('[deleted]');
  });

  it('the same decision again is no new act: no second journal row, the first reviewer kept; a changed one is', async () => {
    const filed = await report();
    await moderation.reviewReport(filed.id, 'moderator', 'reviewed');
    await moderation.reviewReport(filed.id, 'moderator-2', 'reviewed');
    expect(await reports.findOne({ where: { id: filed.id } })).toMatchObject({
      status: 'reviewed',
      reviewedBy: 'moderator',
    });
    expect(await journaled(filed.id)).toEqual(['report_reviewed:moderator']);
    await moderation.reviewReport(filed.id, 'moderator-2', 'dismissed');
    expect(await journaled(filed.id)).toEqual([
      'report_reviewed:moderator',
      'report_dismissed:moderator-2',
    ]);
  });

  it('a review of a report deleted since is refused and leaves no report', async () => {
    const filed = await report();
    const ran = interleave(reports, () => reports.delete({ id: filed.id }), { transaction: true });
    const outcome = await moderation.reviewReport(filed.id, 'moderator', 'dismissed').then(
      () => 'reviewed',
      (e: unknown) => e
    );
    expect(ran()).toBe(true);
    expect(outcome).toBeInstanceOf(NotFoundException);
    expect(await reports.findOne({ where: { id: filed.id } })).toBeNull();

    takeLogged('warn', /^\[REPORT\] review refused: report=[0-9a-f]{6,8} gone affected=0$/);
  });

  const entry = (userId: string): Promise<AssociationRoleHistory> =>
    history.save(
      history.create({
        userId,
        associationId: crypto.randomUUID(),
        roleTitle: 'Tresorier',
        startYear: 2022,
        endYear: 2023,
      })
    );

  it('a role history edit of an entry deleted since is refused and leaves no entry', async () => {
    const userId = crypto.randomUUID();
    const row = await entry(userId);
    const ran = interleave(history, () => history.delete({ id: row.id }));
    const outcome = await profiles
      .updateRoleHistory(userId, row.id, { roleTitle: 'President' })
      .then(
        () => 'updated',
        (e: unknown) => e
      );
    expect(ran()).toBe(true);
    expect(outcome).toBeInstanceOf(NotFoundException);
    expect(await history.findOne({ where: { id: row.id } })).toBeNull();

    takeLogged(
      'warn',
      /^\[UserProfile\] role history update refused: id=[0-9a-f]{6,8} gone since its read$/
    );
  });

  it('a role history edit judged against years changed since is refused and keeps them', async () => {
    const userId = crypto.randomUUID();
    const row = await entry(userId);
    const ran = interleave(history, () =>
      history.update({ id: row.id }, { startYear: 2024, endYear: 2025 })
    );
    // Judged against the years it read (2022-2023), an end of 2023 is a valid range; against the
    // years now held (from 2024) it is not.
    const outcome = await profiles.updateRoleHistory(userId, row.id, { endYear: 2023 }).then(
      () => 'updated',
      (e: unknown) => e
    );
    expect(ran()).toBe(true);
    expect(outcome).toBeInstanceOf(ConflictException);
    expect(await history.findOne({ where: { id: row.id } })).toMatchObject({
      startYear: 2024,
      endYear: 2025,
    });

    takeLogged(
      'warn',
      /^\[UserProfile\] role history update refused: id=[0-9a-f]{6,8} judged year changed since its read$/
    );
  });

  it('a title-only edit across years moved since writes its title and keeps the years', async () => {
    const userId = crypto.randomUUID();
    const row = await entry(userId);
    const ran = interleave(history, () =>
      history.update({ id: row.id }, { startYear: 2024, endYear: 2025 })
    );
    const updated = await profiles.updateRoleHistory(userId, row.id, { roleTitle: 'President' });
    expect(ran()).toBe(true);
    expect(updated).toMatchObject({ roleTitle: 'President', startYear: 2024, endYear: 2025 });
  });

  it('an edit setting both years across years moved since writes its own range', async () => {
    const userId = crypto.randomUUID();
    const row = await entry(userId);
    const ran = interleave(history, () =>
      history.update({ id: row.id }, { startYear: 2024, endYear: 2025 })
    );
    const updated = await profiles.updateRoleHistory(userId, row.id, {
      startYear: 2019,
      endYear: 2020,
    });
    expect(ran()).toBe(true);
    expect(updated).toMatchObject({ startYear: 2019, endYear: 2020 });
  });

  it('a role history edit with nobody racing it writes its columns', async () => {
    const userId = crypto.randomUUID();
    const row = await entry(userId);
    const updated = await profiles.updateRoleHistory(userId, row.id, {
      roleTitle: 'President',
      endYear: 2024,
    });
    expect(updated).toMatchObject({ roleTitle: 'President', startYear: 2022, endYear: 2024 });
  });
});
