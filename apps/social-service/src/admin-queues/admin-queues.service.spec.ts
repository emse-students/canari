import { Logger } from '@nestjs/common';
import { AdminQueuesService } from './admin-queues.service';
import { AdminQueuesController } from './admin-queues.controller';
import {
  LOCK_REPORT_SUBJECT_SQL,
  alumniQueueCountSql,
  reportAlreadyToldSql,
} from './admin-queue-sql';
import { REPORT_REGULATORS_SQL } from './admin-queue-signal.service';
import { REQUEST_MAY_DECIDE_SQL } from '../associations/association-request-decision-sql';
import { socialDeepLink } from '../push/push-target';
import { NotificationPushFailedError } from '../posts/post-notifications.service';

/**
 * The unit half of the admin queues (owner, 2026-11-18): which queues a caller is counted for, and
 * who the notice of a new item reaches. The SQL itself - the reach of each count, the bell gate that
 * clears a notice for every admin - is proved against PostgreSQL in `bde-moderation.integration.spec`
 * and `bell-target-rows.integration.spec`.
 */
describe('AdminQueuesService', () => {
  let error: jest.SpyInstance;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  function make(opts: {
    moderates?: boolean;
    validates?: boolean;
    /** The caller holds MANAGE_ASSO in some BDE (`isAssociationSuperAdmin`): the requests door. */
    decides?: boolean;
    admins?: string[];
    /** The moderators whose scope covers the report (`REPORT_REGULATORS_SQL`'s `scope` role). */
    inScope?: string[];
    /** The moderators of a reported nickname's community (its `community` role). */
    community?: string[];
    /** The regulators whose bell still holds a notice about the report's subject, by notice type. */
    holding?: Partial<Record<'admin_report' | 'community_nickname_report', string[]>>;
    row?: Record<string, number>;
    /** The duplicates the ledger already holds (claimed by an earlier call). */
    told?: string[];
  }) {
    const ledger = new Set(opts.told ?? []);
    const query = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql === LOCK_REPORT_SUBJECT_SQL) return [{}];
      for (const type of ['admin_report', 'community_nickname_report'] as const) {
        if (sql === reportAlreadyToldSql(type)) {
          const asked = params?.[1] as string[];
          return (opts.holding?.[type] ?? [])
            .filter((u) => asked.includes(u))
            .map((uid) => ({ uid }));
        }
      }
      if (sql.includes('DELETE FROM alumni_duplicate_announcements a')) return [];
      if (sql.includes('INSERT INTO alumni_duplicate_announcements')) {
        const fresh = [...new Set(params?.[0] as string[])].filter((u) => !ledger.has(u));
        fresh.forEach((u) => ledger.add(u));
        return fresh.map((uuid) => ({ uuid }));
      }
      if (sql === REPORT_REGULATORS_SQL) {
        return [
          ...(opts.admins ?? []).map((uid) => ({ uid, role: 'admin' })),
          ...(opts.inScope ?? []).map((uid) => ({ uid, role: 'scope' })),
          ...(opts.community ?? []).map((uid) => ({ uid, role: 'community' })),
        ];
      }
      if (sql.includes('FROM users WHERE admin = true')) {
        return (opts.admins ?? []).filter((id) => id !== params?.[0]).map((id) => ({ id }));
      }
      return [opts.row ?? {}];
    });
    const associations = {
      isContentModerator: jest.fn().mockResolvedValue(opts.moderates ?? false),
      isUserBdeAdmin: jest.fn().mockResolvedValue(opts.validates ?? false),
      isAssociationSuperAdmin: jest.fn().mockResolvedValue(opts.decides ?? false),
    };
    const notifications = {
      createNotifications: jest.fn(
        async (d: { recipientIds: string[]; type?: string; meta?: unknown; pushData?: unknown }) =>
          d.recipientIds.length
      ),
      // The Alumni duplicates' rows are written ON the claim's transaction, the push follows its commit.
      createNotificationRows: jest.fn(
        async (d: { rows: unknown[]; postId?: string }) => d.rows.length
      ),
      pushNotice: jest.fn(async () => 1),
    };
    const signal = {
      changed: jest.fn(async () => undefined),
      changedFor: jest.fn(async () => undefined),
    };
    const service = new AdminQueuesService(
      {
        manager: {
          query,
          // A transaction that fails rolls the claim back, as PostgreSQL does.
          transaction: async (fn: (tx: unknown) => unknown) => {
            const before = [...ledger];
            try {
              return await fn({ query });
            } catch (err) {
              ledger.clear();
              before.forEach((u) => ledger.add(u));
              throw err;
            }
          },
        },
      } as never,
      associations as never,
      notifications as never,
      signal as never
    );
    return { service, query, associations, notifications, signal, ledger };
  }

  describe('pendingCounts', () => {
    it('counts all four queues for a global admin, unscoped, without asking any door', async () => {
      const { service, query, associations } = make({
        row: { 'profile-corrections': 2, moderation: 1, agenda: 4, 'alumni-duplicates': 3 },
      });
      expect(await service.pendingCounts('adm', true)).toEqual({
        'profile-corrections': 2,
        moderation: 1,
        agenda: 4,
        'alumni-duplicates': 3,
      });
      // The count reads the ONE queue definition: the waiting flags plus every open merge.
      expect(query.mock.calls[0][0]).toContain(alumniQueueCountSql());
      expect(associations.isContentModerator).not.toHaveBeenCalled();
      expect(query.mock.calls[0][1]).toEqual(['adm', true]);
    });

    it('counts a BDE moderator its reports only, through the queue scope, and never the corrections', async () => {
      const { service, query } = make({ moderates: true, row: { moderation: 3 } });
      expect(await service.pendingCounts('mod', false)).toEqual({ moderation: 3 });
      const sql = query.mock.calls[0][0];
      expect(sql).toContain('content_reports');
      expect(sql).not.toContain('profile_correction_requests');
      expect(sql).not.toContain('alumni_duplicate_flags');
      expect(sql).not.toContain('association_calendar_events');
      expect(query.mock.calls[0][1]).toEqual(['mod', false]);
    });

    it('counts an event validator the agenda only', async () => {
      const { service, query } = make({ validates: true, row: { agenda: 1 } });
      expect(await service.pendingCounts('val', false)).toEqual({ agenda: 1 });
      expect(query.mock.calls[0][0]).not.toContain('content_reports');
    });

    it("counts the creation requests a BDE manager may decide, by the queue page's own predicate", async () => {
      const { service, query } = make({ decides: true, row: { 'association-requests': 2 } });
      expect(await service.pendingCounts('mgr', false)).toEqual({ 'association-requests': 2 });
      const sql = query.mock.calls[0][0] as string;
      expect(sql).toContain(REQUEST_MAY_DECIDE_SQL);
      expect(sql).toContain("r.status = 'pending'");
      expect(query.mock.calls[0][1]).toEqual(['mgr', false]);
    });

    it('counts the creation requests for a global admin too, and never for an account that decides none', async () => {
      const admin = make({ row: { 'association-requests': 1 } });
      expect(await admin.service.pendingCounts('adm', true)).toMatchObject({
        'association-requests': 1,
      });
      // An admin holding no seat with nothing to rescue has no queue: absent, not zero.
      const idle = make({ row: { 'association-requests': 0, moderation: 0 } });
      expect(await idle.service.pendingCounts('adm', true)).not.toHaveProperty(
        'association-requests'
      );
      // A student, or a moderator who holds no MANAGE_ASSO: the queue is ABSENT, never zero.
      const mod = make({ moderates: true, row: { moderation: 3 } });
      expect(await mod.service.pendingCounts('mod', false)).toEqual({ moderation: 3 });
      expect(mod.query.mock.calls[0][0]).not.toContain('association_creation_requests');
    });

    it('answers nothing, and reads nothing, for a member with no tier', async () => {
      const { service, query } = make({});
      expect(await service.pendingCounts('member', false)).toEqual({});
      expect(query).not.toHaveBeenCalled();
    });

    it('the route reads the global-admin header nginx sets, and nothing else', async () => {
      const { service } = make({ row: { moderation: 0 } });
      const spy = jest.spyOn(service, 'queueStatus');
      const route = new AdminQueuesController(service);
      await route.counts('u', 'true');
      await route.counts('u', 'TRUE');
      await route.counts('u', undefined);
      expect(spy.mock.calls.map((c) => c[1])).toEqual([true, false, false]);
    });
  });

  describe('what the navigation bar counts as new (owner, 2026-12-01)', () => {
    it('answers the unseen part of the agenda and of the reports next to the whole queue', async () => {
      const { service, query } = make({
        moderates: true,
        validates: true,
        row: { moderation: 3, moderation_unseen: 1, agenda: 2, agenda_unseen: 0 },
      });
      expect(await service.queueStatus('mod', false)).toEqual({
        counts: { moderation: 3, agenda: 2 },
        unseen: { moderation: 1, agenda: 0 },
      });
      const sql = query.mock.calls[0][0] as string;
      // The unseen count reads the durable marker of THE CALLER, never a clock.
      expect(sql).toContain('admin_queue_seen');
      expect(sql).toContain('"moderation_unseen"');
      expect(sql).toContain('"agenda_unseen"');
    });

    it("counts a global admin only the events no manager holds, a manager's own always (owner, 2026-12-16)", async () => {
      const { service, query } = make({ row: { agenda: 1 } });
      await service.queueStatus('adm', true);
      const sql = query.mock.calls[0][0] as string;
      // Admin AND an unmanaged PENDING SLICE (WP-E: no active manager holds it), OR the caller's own
      // right over a slice still waiting: the page lists all, the badge only this.
      expect(sql).toContain('um_space."bdeAssociationId" IS NULL OR NOT EXISTS');
      expect(sql).toContain('JOIN users um_u ON um_u.id = um_m."userId"');
      expect(sql).toContain('$2::boolean AND');
      expect(sql).toContain('EXISTS (SELECT 1 FROM association_members ev_member');
    });

    it('has no unseen for the queues that are not read on a page, and none for a member', async () => {
      const { service } = make({ row: { 'profile-corrections': 2, 'alumni-duplicates': 1 } });
      const admin = await service.queueStatus('adm', true);
      expect(admin.unseen).toEqual({});
      expect(admin.counts['profile-corrections']).toBe(2);
      const none = make({});
      expect(await none.service.queueStatus('member', false)).toEqual({ counts: {}, unseen: {} });
    });

    it('reads each seen queue in ONE scan: the whole count and the unseen count together', async () => {
      const { service, query } = make({ moderates: true, row: { moderation: 1 } });
      await service.queueStatus('mod', false);
      const sql = query.mock.calls[0][0] as string;
      expect(sql.match(/FROM content_reports r/g)).toHaveLength(1);
      expect(sql).toContain('FILTER (WHERE NOT');
    });

    it('marks only the ids the page drew, pending and in scope, and tells the account', async () => {
      const { service, query, signal } = make({ moderates: true, row: { moderation: 2 } });
      const id = '11111111-1111-4111-8111-111111111111';
      query.mockResolvedValueOnce([{ itemId: id }] as never);
      const answer = await service.markSeen('mod', false, 'moderation', [id, 'not-a-uuid', id]);
      expect(answer.marked).toBe(1);
      // The answer carries the status after the write, so the caller asks nothing more.
      expect(answer.counts).toEqual({ moderation: 2 });
      const [insert, params] = query.mock.calls[0];
      expect(insert).toContain('INSERT INTO admin_queue_seen');
      expect(insert).toContain('ON CONFLICT DO NOTHING');
      expect(insert).toContain("status = 'pending'");
      expect(params).toEqual(['mod', false, [id]]);
      expect(signal.changedFor).toHaveBeenCalledWith('mod');
    });

    it('tells nobody when nothing was newly marked, and writes nothing for an empty page', async () => {
      const { service, query, signal } = make({ validates: true, row: { agenda: 1 } });
      query.mockResolvedValueOnce([] as never);
      const id = '11111111-1111-4111-8111-111111111111';
      expect((await service.markSeen('val', false, 'agenda', [id])).marked).toBe(0);
      expect((await service.markSeen('val', false, 'agenda', [])).marked).toBe(0);
      expect(query.mock.calls.filter((c) => String(c[0]).includes('INSERT INTO'))).toHaveLength(1);
      expect(signal.changedFor).not.toHaveBeenCalled();
    });

    it('refuses a queue the caller cannot act on', async () => {
      const { service, query } = make({ validates: true });
      await expect(service.markSeen('val', false, 'moderation', [])).rejects.toThrow(
        'not open to this account'
      );
      expect(query).not.toHaveBeenCalled();
    });

    it('the route refuses a queue with no marker and a malformed list', async () => {
      const { service } = make({ moderates: true });
      const route = new AdminQueuesController(service);
      await expect(route.seen('profile-corrections', { ids: [] }, 'u')).rejects.toThrow(
        'No seen marker'
      );
      await expect(route.seen('moderation', { ids: 'x' }, 'u')).rejects.toThrow('"ids"');
      await expect(route.seen('moderation', { ids: [1] }, 'u')).rejects.toThrow('"ids"');
    });
  });

  describe('the notices', () => {
    it('tells every GLOBAL admin of a filed correction, as the platform, with no text, opening the queue', async () => {
      const { service, notifications } = make({ admins: ['a1', 'a2'] });
      expect(await service.announceProfileCorrection('req-1', 'person')).toBe(2);
      expect(notifications.createNotifications).toHaveBeenCalledWith({
        recipientIds: ['a1', 'a2'],
        type: 'admin_profile_correction',
        postId: 'req-1',
        actorId: 'system',
        actorName: 'Canari',
        text: '',
        pushData: { target: 'admin-profile-corrections' },
      });
      expect(socialDeepLink({ target: 'admin-profile-corrections' })).toBe(
        'fr.emse.canari://admin-profile-corrections'
      );
    });

    it('tells EVERY global admin of a found Alumni duplicate - rows on the claim transaction, then ONE push, as the platform, with no name', async () => {
      const { service, notifications, signal } = make({ admins: ['a1', 'a2'] });
      const duplicate = '0b9b4b8e-6c1e-4a54-9f2e-3c2d1a7e9f10';
      expect(await service.announceAlumniDuplicates([duplicate])).toEqual({
        told: 2,
        claimed: 1,
        skipped: 0,
        noAdmin: false,
      });
      expect(notifications.createNotificationRows).toHaveBeenCalledTimes(1);
      expect(notifications.createNotificationRows).toHaveBeenCalledWith({
        manager: expect.objectContaining({ query: expect.any(Function) }),
        type: 'admin_alumni_duplicate',
        postId: duplicate,
        actorId: 'system',
        actorName: 'Canari',
        text: '',
        rows: [
          { recipientId: 'a1', meta: { duplicateUuids: [duplicate] } },
          { recipientId: 'a2', meta: { duplicateUuids: [duplicate] } },
        ],
      });
      expect(notifications.pushNotice).toHaveBeenCalledTimes(1);
      expect(notifications.pushNotice).toHaveBeenCalledWith({
        recipientIds: ['a1', 'a2'],
        type: 'admin_alumni_duplicate',
        actorId: 'system',
        actorName: 'Canari',
        text: '',
        pushData: { target: 'admin-alumni-duplicates' },
      });
      expect(socialDeepLink({ target: 'admin-alumni-duplicates' })).toBe(
        'fr.emse.canari://admin-alumni-duplicates'
      );
      // The badges of the admins recount.
      expect(signal.changed).toHaveBeenCalledWith({ queue: 'alumni-duplicates' });
    });

    it('a batch is ONE push and ONE bell row per admin, keyed on its first duplicate: a backlog is no flood in every bell', async () => {
      const { service, notifications, signal } = make({ admins: ['a1', 'a2'] });
      const ids = [
        '0b9b4b8e-6c1e-4a54-9f2e-3c2d1a7e9f10',
        '1c9b4b8e-6c1e-4a54-9f2e-3c2d1a7e9f11',
        '2d9b4b8e-6c1e-4a54-9f2e-3c2d1a7e9f12',
      ];
      await service.announceAlumniDuplicates(ids);
      expect(notifications.createNotificationRows).toHaveBeenCalledTimes(1);
      expect(notifications.createNotificationRows.mock.calls[0][0]).toMatchObject({
        postId: ids[0],
        // The row names the WHOLE batch: its bell gate keeps it while any of them waits.
        rows: [
          { recipientId: 'a1', meta: { duplicateUuids: ids } },
          { recipientId: 'a2', meta: { duplicateUuids: ids } },
        ],
      });
      expect(notifications.pushNotice).toHaveBeenCalledTimes(1);
      expect(signal.changed).toHaveBeenCalledTimes(1);
    });

    it('CLAIMS before it notifies and tells ONLY the newly claimed: {A} lost then {A,B} tells B alone', async () => {
      const A = '0b9b4b8e-6c1e-4a54-9f2e-3c2d1a7e9f10';
      const B = '1c9b4b8e-6c1e-4a54-9f2e-3c2d1a7e9f11';
      const { service, notifications, ledger } = make({ admins: ['a1'] });
      // {A}: told, but its answer never reached the caller, which tells again with a grown set.
      await service.announceAlumniDuplicates([A]);
      expect(await service.announceAlumniDuplicates([A, B])).toEqual({
        told: 1,
        claimed: 1,
        skipped: 1,
        noAdmin: false,
      });
      expect(notifications.createNotificationRows.mock.calls.map((c) => c[0].postId)).toEqual([
        A,
        B,
      ]);
      expect([...ledger]).toEqual([A, B]);
      // A set that holds nothing new rings nothing at all, and the badges still recount.
      notifications.createNotificationRows.mockClear();
      notifications.pushNotice.mockClear();
      expect(await service.announceAlumniDuplicates([B, A])).toEqual({
        told: 0,
        claimed: 0,
        skipped: 2,
        noAdmin: false,
      });
      expect(notifications.createNotificationRows).not.toHaveBeenCalled();
      expect(notifications.pushNotice).not.toHaveBeenCalled();
    });

    it('the claim and the rows are ONE transaction: a failed write rolls the claim back with them, nothing is pushed, and the retry tells', async () => {
      const A = '0b9b4b8e-6c1e-4a54-9f2e-3c2d1a7e9f10';
      const B = '1c9b4b8e-6c1e-4a54-9f2e-3c2d1a7e9f11';
      const { service, notifications, ledger } = make({ admins: ['a1'], told: [A] });
      notifications.createNotificationRows.mockRejectedValueOnce(new Error('db down'));
      await expect(service.announceAlumniDuplicates([A, B])).rejects.toThrow('db down');
      // B was claimed by this call and rolled back with its rows; A, claimed earlier, stays.
      expect([...ledger]).toEqual([A]);
      expect(notifications.pushNotice).not.toHaveBeenCalled();
      await service.announceAlumniDuplicates([A, B]);
      expect(notifications.createNotificationRows).toHaveBeenCalledTimes(2);
      expect([...ledger].sort()).toEqual([A, B]);
    });

    it('a push that fails AFTER the commit leaves the rows and the claim (the bell has it) and is said at error', async () => {
      const A = '0b9b4b8e-6c1e-4a54-9f2e-3c2d1a7e9f10';
      const { service, notifications, ledger } = make({ admins: ['a1'] });
      notifications.pushNotice.mockRejectedValueOnce(new Error('fcm down'));
      expect(await service.announceAlumniDuplicates([A])).toEqual({
        told: 1,
        claimed: 1,
        skipped: 0,
        noAdmin: false,
      });
      expect([...ledger]).toEqual([A]);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('PUSH failed'));
    });

    it('a failed write still tells the badges, and the failure reaches the caller to retry', async () => {
      const { service, notifications, signal } = make({ admins: ['a1'] });
      notifications.createNotificationRows.mockRejectedValueOnce(new Error('db down'));
      await expect(
        service.announceAlumniDuplicates(['0b9b4b8e-6c1e-4a54-9f2e-3c2d1a7e9f10'])
      ).rejects.toThrow('db down');
      expect(signal.changed).toHaveBeenCalledTimes(1);
    });

    it('with no global admin nothing is claimed and the answer says so in a typed field (noAdmin), so the caller keeps the notice owed', async () => {
      const { service, notifications, ledger } = make({ admins: [] });
      expect(
        await service.announceAlumniDuplicates(['0b9b4b8e-6c1e-4a54-9f2e-3c2d1a7e9f10'])
      ).toEqual({
        told: 0,
        claimed: 0,
        skipped: 1,
        noAdmin: true,
      });
      expect([...ledger]).toEqual([]);
      expect(notifications.createNotificationRows).not.toHaveBeenCalled();
    });

    it('never tells the person who asked, even an admin', async () => {
      const { service, notifications } = make({ admins: ['a1', 'a2'] });
      await service.announceProfileCorrection('req-1', 'a2');
      expect(notifications.createNotifications.mock.calls[0][0].recipientIds).toEqual(['a1']);
    });

    it('writes nothing when there is no admin to tell', async () => {
      const { service, notifications } = make({ admins: [] });
      expect(await service.announceProfileCorrection('req-1', 'p')).toBe(0);
      expect(notifications.createNotifications).not.toHaveBeenCalled();
    });

    it("announces a report to each regulator unless their bell still holds its subject's notice, under the subject's lock, opening the moderation queue", async () => {
      const first = make({ admins: ['a1'] });
      await first.service.announceReport({ id: 'rep-1', reporterId: 'r' });
      expect(first.notifications.createNotifications).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'admin_report',
          postId: 'rep-1',
          pushData: { target: 'admin-moderation' },
        })
      );
      expect(socialDeepLink({ target: 'admin-moderation' })).toBe(
        'fr.emse.canari://admin-moderation'
      );
      const sqls = first.query.mock.calls.map((c) => c[0]);
      expect(sqls.indexOf(LOCK_REPORT_SUBJECT_SQL)).toBeLessThan(
        sqls.indexOf(reportAlreadyToldSql('admin_report'))
      );
      const again = make({ admins: ['a1'], holding: { admin_report: ['a1'] } });
      await again.service.announceReport({ id: 'rep-2', reporterId: 'r' });
      expect(again.notifications.createNotifications).not.toHaveBeenCalled();
      // A regulator whose bell holds none - named since the first report - is told; the other is not.
      const grown = make({ admins: ['a1'], inScope: ['m-new'], holding: { admin_report: ['a1'] } });
      await grown.service.announceReport({ id: 'rep-3', reporterId: 'r' });
      expect(grown.notifications.createNotifications.mock.calls[0][0].recipientIds).toEqual([
        'm-new',
      ]);
    });

    it("a notice of one kind never stands for the other: a nickname's community notice does not cover the admins' recourse", async () => {
      // The community's moderator was told, then lost the grant: the community has nobody left, the
      // admins are the recourse, and the community notice they never held covers nothing for them.
      const { service, notifications, query } = make({
        admins: ['a1'],
        community: [],
        holding: { community_nickname_report: ['cm1'] },
      });
      await service.announceReport({ id: 'rep-n2', reporterId: 'r' });
      expect(query).toHaveBeenCalledWith(reportAlreadyToldSql('admin_report'), ['rep-n2', ['a1']]);
      const told = notifications.createNotifications.mock.calls[0][0];
      expect([told.type, told.recipientIds]).toEqual(['admin_report', ['a1']]);
    });

    it('a report is told to every global admin AND the moderators whose scope covers it - BDE or institution alike (owner, 2026-12-01) - never its reporter', async () => {
      const { service, notifications, query } = make({
        admins: ['a1'],
        inScope: ['bde-mod', 'institution-mod', 'reporter-mod'],
      });
      await service.announceReport({ id: 'rep-1', reporterId: 'reporter-mod' });
      expect(query).toHaveBeenCalledWith(REPORT_REGULATORS_SQL, [['rep-1']]);
      const told = notifications.createNotifications.mock.calls[0][0];
      expect(told.recipientIds).toEqual(['a1', 'bde-mod', 'institution-mod']);
      expect([told.type, told.pushData]).toEqual(['admin_report', { target: 'admin-moderation' }]);
      expect(told.meta).toBeUndefined();
    });

    it("a reported nickname is told to its community's moderators by their own notice, not the admins, and opens the list (owner, 2026-12-01: admins as recourse)", async () => {
      const { service, notifications } = make({ admins: ['a1'], community: ['cm1', 'cm2'] });
      await service.announceReport({ id: 'rep-n', reporterId: 'cm2' });
      const told = notifications.createNotifications.mock.calls[0][0];
      expect(told.type).toBe('community_nickname_report');
      expect(told.recipientIds).toEqual(['cm1']);
      expect(told.meta).toBeUndefined();
      expect(told.pushData).toEqual({ target: 'notifications' });
      expect(socialDeepLink({ target: 'notifications' })).toBe('fr.emse.canari://notifications');
    });

    it('a reported nickname no community moderator can judge goes to the global admins, as any report', async () => {
      const { service, notifications } = make({ admins: ['a1', 'a2'], community: [] });
      await service.announceReport({ id: 'rep-n', reporterId: 'a2' });
      const told = notifications.createNotifications.mock.calls[0][0];
      expect([told.type, told.recipientIds]).toEqual(['admin_report', ['a1']]);
      expect(told.pushData).toEqual({ target: 'admin-moderation' });
    });

    it("a nickname reported by its community's only moderator tells nobody: they can act, so the admins' recourse does not apply", async () => {
      const { service, notifications } = make({ admins: ['a1'], community: ['cm1'] });
      await service.announceReport({ id: 'rep-n', reporterId: 'cm1' });
      expect(notifications.createNotifications).not.toHaveBeenCalled();
    });

    it("a profile correction stays the global admins' alone: the rulings of 2026-12-01 name reports only", async () => {
      const { service, notifications, query } = make({ admins: ['a1'], inScope: ['bde-mod'] });
      await service.announceProfileCorrection('req-1', 'p');
      expect(query).not.toHaveBeenCalledWith(REPORT_REGULATORS_SQL, expect.anything());
      expect(notifications.createNotifications.mock.calls[0][0].recipientIds).toEqual(['a1']);
    });

    it('a report whose notice fails is still filed: the failure is logged at error, never thrown', async () => {
      const { service, notifications } = make({ admins: ['a1'] });
      notifications.createNotifications.mockRejectedValue(new Error('db down'));
      await expect(
        service.announceReport({ id: 'rep-1', reporterId: 'r' })
      ).resolves.toBeUndefined();
      expect(error).toHaveBeenCalledWith(expect.stringContaining('NOT announced'));
    });

    it('rows written and only the push failed is said as exactly that, never as "NOT announced"', async () => {
      const { service, notifications } = make({ admins: ['a1', 'a2'] });
      notifications.createNotifications.mockRejectedValue(
        new NotificationPushFailedError(['a1', 'a2'], new Error('fcm down'))
      );
      expect(await service.announceProfileCorrection('req-1', 'p')).toBe(2);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('PUSH failed'));
      expect(error).not.toHaveBeenCalledWith(expect.stringContaining('NOT announced'));
    });
  });

  describe('the badges are told, never polled', () => {
    it('a filed report, announced or not, pings the moderation queue with its id', async () => {
      for (const holding of [{}, { admin_report: ['a1'] }]) {
        const { service, signal } = make({ admins: ['a1'], holding });
        await service.announceReport({ id: 'rep-1', reporterId: 'r' });
        expect(signal.changed).toHaveBeenCalledWith({ queue: 'moderation', reportIds: ['rep-1'] });
      }
    });

    it('a filed correction pings the corrections queue, even when telling the admins failed', async () => {
      const { service, signal, notifications } = make({ admins: ['a1'] });
      notifications.createNotifications.mockRejectedValue(new Error('db down'));
      await expect(service.announceProfileCorrection('req-1', 'p')).rejects.toThrow('db down');
      expect(signal.changed).toHaveBeenCalledWith({ queue: 'profile-corrections' });
    });
  });
});
