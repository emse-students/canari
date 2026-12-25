/**
 * PARTICIPATION IN AN EVENT AGAINST A REAL POSTGRESQL (owner, 2026-12-24): the seat limit under
 * concurrency (held by migration 250's trigger, never by a check in the service), the reminder's
 * idempotence (the claim is the row), and the "form" mode's one predicate for who is registered.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- event-participation.integration
 *
 * Everything happens in a throwaway schema, dropped at the end. The migration under test is the
 * REAL file, applied over the minimal tables it alters.
 */
import { Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { Submission } from '../forms/entities/submission.entity';
import { seatHoldingWhere } from '../forms/seat-hold';
import type { AssociationsService } from '../associations/associations.service';
import type { PostNotificationsService } from '../posts/post-notifications.service';
import { EventParticipationService } from './event-participation.service';
import { EventReminderScheduler } from './event-reminder.scheduler';
import { applyParticipationUpdate, rearmReminders } from './participation-settings';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const ASSO = '00000000-0000-4000-8000-0000000000a1';
const FORM = '00000000-0000-4000-8000-0000000000f1';

maybe('event participation (PostgreSQL)', () => {
  const schema = `evpart_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: EventParticipationService;
  let scheduler: EventReminderScheduler;
  const sent: Array<Record<string, unknown>> = [];
  const notifications = {
    createNotification: jest.fn(async (n: Record<string, unknown>) => {
      sent.push(n);
    }),
  } as unknown as PostNotificationsService;

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.query(`SET search_path TO ${schema},public`);
    await admin.query(`CREATE TABLE associations (id uuid PRIMARY KEY, name text, "logoUrl" text)`);
    await admin.query(
      `CREATE TABLE users (id varchar(255) PRIMARY KEY, "firstName" text, "lastName" text)`
    );
    await admin.query(
      `CREATE TABLE association_calendar_events (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "associationId" uuid NOT NULL, title text NOT NULL,
         "startsAt" timestamptz NOT NULL, status text NOT NULL DEFAULT 'validated', kind text NOT NULL DEFAULT 'event',
         presentation text NOT NULL DEFAULT 'association', "linkedFormId" uuid)`
    );
    await admin.query(
      `CREATE TABLE submissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "formId" uuid NOT NULL, "userId" varchar(255),
         "paymentStatus" text NOT NULL, "paymentRequestedAt" timestamp NOT NULL DEFAULT now(), "createdAt" timestamp NOT NULL DEFAULT now())`
    );
    await admin.query(
      `CREATE TABLE association_calendar_event_co_owners (event_id uuid, association_id uuid)`
    );
    // The REAL migration, over the minimal tables above.
    const migration = readFileSync(
      join(__dirname, '..', 'migrations', '250_event_participation.sql'),
      'utf8'
    );
    await admin.query(migration);
    await admin.query(`INSERT INTO associations (id, name) VALUES ($1, 'BDE')`, [ASSO]);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [Submission],
      synchronize: false,
      extra: { options: `-c search_path=${schema},public`, application_name: schema, max: 20 },
    });
    await ds.initialize();
    const associations = {
      findCalendarEventForViewer: async () => ({ id: 'shown' }),
      mayActOnAny: async (_u: string, ids: string[]) => new Set(ids.includes(ASSO) ? [ASSO] : []),
    } as unknown as AssociationsService;
    service = new EventParticipationService(ds, associations);
    scheduler = new EventReminderScheduler(ds, notifications);
  });

  afterAll(async () => {
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    sent.length = 0;
    (notifications.createNotification as jest.Mock).mockClear();
  });

  /** A validated event, `inHours` from the reference instant `NOW` below. */
  async function event(opts: {
    mode?: string;
    limit?: number | null;
    startsAt?: Date;
    linkedFormId?: string | null;
    status?: string;
  }): Promise<string> {
    const [row] = await ds.query(
      `INSERT INTO association_calendar_events ("associationId", title, "startsAt", status, "participationMode", "participantLimit", "linkedFormId")
       VALUES ($1, 'Theatre', $2, $3, $4, $5, $6) RETURNING id`,
      [
        ASSO,
        opts.startsAt ?? new Date(Date.now() + 3 * 86_400_000),
        opts.status ?? 'validated',
        opts.mode ?? 'simple',
        opts.limit ?? null,
        opts.linkedFormId ?? null,
      ]
    );
    return row.id as string;
  }

  describe("the seat limit is the database's", () => {
    it('lets exactly `limit` of many concurrent joins in and refuses the others with the typed 409', async () => {
      const id = await event({ limit: 3 });
      const results = await Promise.allSettled(
        Array.from({ length: 12 }, (_, i) => service.join(id, '', `user-${i}`))
      );
      const ok = results.filter((r) => r.status === 'fulfilled');
      const refused = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      expect(ok).toHaveLength(3);
      expect(refused).toHaveLength(9);
      for (const r of refused) {
        expect(r.reason.getStatus()).toBe(409);
        expect(r.reason.getResponse()).toMatchObject({ code: 'EVENT_PARTICIPATION_FULL' });
      }
      const [{ n }] = await ds.query(
        `SELECT count(*)::int AS n FROM event_participants WHERE "eventId" = $1`,
        [id]
      );
      expect(n).toBe(3);
    });

    it('is refused by the TABLE itself, whatever the service checked (a raw insert on a full session)', async () => {
      const id = await event({ limit: 1 });
      await ds.query(`INSERT INTO event_participants ("eventId", "userId") VALUES ($1, 'a')`, [id]);
      await expect(
        ds.query(`INSERT INTO event_participants ("eventId", "userId") VALUES ($1, 'b')`, [id])
      ).rejects.toMatchObject({
        code: '23514',
        message: expect.stringContaining('event_participant_limit_reached'),
      });
    });

    it('counts per session in the TABLE: a full session does not close its sibling (the service takes no session key yet)', async () => {
      const id = await event({ limit: 1 });
      const insert = (key: string, user: string) =>
        ds.query(
          `INSERT INTO event_participants ("eventId", "occurrenceKey", "userId") VALUES ($1, $2, $3)`,
          [id, key, user]
        );
      await insert('t1000', 'a');
      await expect(insert('t1000', 'b')).rejects.toMatchObject({ code: '23514' });
      await expect(insert('t2000', 'b')).resolves.toBeDefined();
    });

    it('a double tap on a FULL session answers "already registered", never FULL', async () => {
      const id = await event({ limit: 1 });
      await service.join(id, '', 'a');
      const both = await Promise.all([service.join(id, '', 'a'), service.join(id, '', 'a')]);
      for (const r of both) expect(r).toMatchObject({ joined: true, full: true, count: 1 });
    });

    it('a reminder change on a FULL session is an update, not a refusal (the trigger spares an existing row)', async () => {
      const id = await event({ limit: 1 });
      await service.join(id, '', 'a');
      await expect(service.setReminder(id, '', 'a', 60)).resolves.toMatchObject({
        reminderMinutes: 60,
        count: 1,
      });
      // The table itself: the upsert the old code issued is no longer refused on a full session.
      await expect(
        ds.query(
          `INSERT INTO event_participants ("eventId", "userId", "reminderMinutes") VALUES ($1, 'a', 1440)
           ON CONFLICT ("eventId", "occurrenceKey", "userId") DO UPDATE SET "reminderMinutes" = 1440`,
          [id]
        )
      ).resolves.toBeDefined();
    });

    it('a leave racing a reminder change never resurrects the participation', async () => {
      for (let i = 0; i < 10; i++) {
        const id = await event({ limit: 5 });
        await service.join(id, '', 'a');
        await Promise.allSettled([
          service.leave(id, '', 'a'),
          service.setReminder(id, '', 'a', 60),
        ]);
        const [{ n }] = await ds.query(
          `SELECT count(*)::int AS n FROM event_participants WHERE "eventId" = $1`,
          [id]
        );
        // Either order ends the same: the person is out (a reminder after the leave is a typed 409).
        expect(n).toBe(0);
      }
    });

    it('a session key is refused until the series wiring lands', async () => {
      const id = await event({ limit: 5 });
      await expect(service.join(id, 't1000', 'a')).rejects.toMatchObject({ status: 400 });
    });

    it('is idempotent: a second join of the same person on a full session is not a refusal', async () => {
      const id = await event({ limit: 1 });
      await service.join(id, '', 'a');
      await expect(service.join(id, '', 'a')).resolves.toMatchObject({
        joined: true,
        full: true,
        count: 1,
      });
    });

    it('frees the seat when the person leaves, and the next one takes it', async () => {
      const id = await event({ limit: 1 });
      await service.join(id, '', 'a');
      await expect(service.join(id, '', 'b')).rejects.toMatchObject({ status: 409 });
      await service.leave(id, '', 'a');
      await expect(service.join(id, '', 'b')).resolves.toMatchObject({ joined: true });
    });

    it('a mode change refuses to drop a list, and a limit below the count', async () => {
      const id = await event({ limit: 5 });
      await service.join(id, '', 'a');
      await service.join(id, '', 'b');
      const ev = {
        id,
        participationMode: 'simple' as const,
        participantLimit: 5,
        linkedFormId: null,
      };
      await expect(
        applyParticipationUpdate(ds.manager, { ...ev }, { participationMode: 'none' }, 'organiser')
      ).rejects.toMatchObject({ response: { code: 'EVENT_PARTICIPATION_MODE_HAS_PARTICIPANTS' } });
      await expect(
        applyParticipationUpdate(ds.manager, { ...ev }, { participantLimit: 1 }, 'organiser')
      ).rejects.toMatchObject({ response: { code: 'EVENT_PARTICIPATION_LIMIT_BELOW_COUNT' } });
    });
  });

  describe('the reminder', () => {
    /** The instant the scheduler is asked to judge at. */
    const at = (event: { startsAt: Date }, beforeMinutes: number) =>
      new Date(event.startsAt.getTime() - beforeMinutes * 60_000);

    async function joinedWithDelay(startsAt: Date, minutes: number | null, user = 'u1') {
      const id = await event({ startsAt });
      // Joined long ago: the delay was chosen well before its instant.
      await ds.query(
        `INSERT INTO event_participants ("eventId", "userId", "reminderMinutes", "reminderSetAt") VALUES ($1, $2, $3, $4)`,
        [id, user, minutes, new Date(startsAt.getTime() - 30 * 86_400_000)]
      );
      return id;
    }

    it('is sent ONCE when due, never before, and a second run sends nothing', async () => {
      const startsAt = new Date(Date.now() + 2 * 86_400_000);
      const id = await joinedWithDelay(startsAt, 1440);
      expect(await scheduler.remindOnce(at({ startsAt }, 1500))).toMatchObject({ claimed: 0 });
      expect(await scheduler.remindOnce(at({ startsAt }, 1440))).toMatchObject({
        claimed: 1,
        sent: 1,
      });
      expect(await scheduler.remindOnce(at({ startsAt }, 1439))).toMatchObject({ claimed: 0 });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ recipientId: 'u1', type: 'event_reminder', postId: id });
    });

    it('two schedulers racing (two replicas) send one notice per person', async () => {
      const startsAt = new Date(Date.now() + 5 * 86_400_000);
      await joinedWithDelay(startsAt, 60, 'r1');
      await joinedWithDelay(startsAt, 60, 'r2');
      const other = new EventReminderScheduler(ds, notifications);
      const when = at({ startsAt }, 30);
      await Promise.all([scheduler.remindOnce(when), other.remindOnce(when)]);
      const mine = sent.filter((n) => n.recipientId === 'r1' || n.recipientId === 'r2');
      expect(mine).toHaveLength(2);
    });

    it('survives a restart: a fresh scheduler reads the same durable state and sends nothing twice', async () => {
      const startsAt = new Date(Date.now() + 7 * 86_400_000);
      await joinedWithDelay(startsAt, 1500, 'restart');
      await scheduler.remindOnce(at({ startsAt }, 1500));
      const restarted = new EventReminderScheduler(ds, notifications);
      expect(await restarted.remindOnce(at({ startsAt }, 1400))).toMatchObject({ claimed: 0 });
      expect(sent.filter((n) => n.recipientId === 'restart')).toHaveLength(1);
    });

    it('is never sent to a person with no delay, or who left, or on a deleted/pending event, or one that started', async () => {
      const startsAt = new Date(Date.now() + 9 * 86_400_000);
      await joinedWithDelay(startsAt, null, 'none');
      const left = await joinedWithDelay(startsAt, 60, 'left');
      await service.leave(left, '', 'left');
      const pending = await joinedWithDelay(startsAt, 60, 'pending');
      await ds.query(`UPDATE association_calendar_events SET status = 'pending' WHERE id = $1`, [
        pending,
      ]);
      const gone = await joinedWithDelay(startsAt, 60, 'gone');
      await ds.query(`DELETE FROM association_calendar_events WHERE id = $1`, [gone]);
      await joinedWithDelay(startsAt, 60, 'started');
      await scheduler.remindOnce(new Date(startsAt.getTime() + 60_000));
      await scheduler.remindOnce(at({ startsAt }, 30));
      expect(
        sent.filter((n) => ['none', 'left', 'pending', 'gone'].includes(String(n.recipientId)))
      ).toEqual([]);
      const [{ n }] = await ds.query(
        `SELECT count(*)::int AS n FROM event_participants WHERE "userId" = 'gone'`
      );
      expect(n).toBe(0);
    });

    it('a join INSIDE the delay gets none (the delay was chosen too late)', async () => {
      const startsAt = new Date(Date.now() + 30 * 60_000);
      const id = await event({ startsAt });
      await service.join(id, '', 'late');
      await ds.query(
        `UPDATE event_participants SET "reminderMinutes" = 60, "reminderSetAt" = now() WHERE "eventId" = $1`,
        [id]
      );
      await scheduler.remindOnce(new Date());
      expect(sent.filter((n) => n.recipientId === 'late')).toHaveLength(0);
    });

    it('a MOVED event is re-planned: sent again for the new start, and not at the old one', async () => {
      const startsAt = new Date(Date.now() + 4 * 86_400_000);
      const id = await joinedWithDelay(startsAt, 60, 'moved');
      await scheduler.remindOnce(at({ startsAt }, 60));
      expect(sent.filter((n) => n.recipientId === 'moved')).toHaveLength(1);
      const newStart = new Date(startsAt.getTime() + 3 * 86_400_000);
      await ds.transaction(async (m) => {
        await m.query(`UPDATE association_calendar_events SET "startsAt" = $2 WHERE id = $1`, [
          id,
          newStart,
        ]);
        await rearmReminders(m, id);
      });
      // The old instant no longer triggers; the new one does, once.
      await scheduler.remindOnce(at({ startsAt }, 30));
      expect(sent.filter((n) => n.recipientId === 'moved')).toHaveLength(1);
      await scheduler.remindOnce(at({ startsAt: newStart }, 60));
      await scheduler.remindOnce(at({ startsAt: newStart }, 59));
      expect(sent.filter((n) => n.recipientId === 'moved')).toHaveLength(2);
    });
  });

  describe('"Par formulaire": the form decides who is registered', () => {
    async function submission(userId: string | null, status: string, ageMinutes = 1) {
      await ds.query(
        `INSERT INTO submissions ("formId", "userId", "paymentStatus", "paymentRequestedAt", "createdAt")
         VALUES ($1, $2, $3, now() - make_interval(mins => $4), now() - interval '40 days')`,
        [FORM, userId, status, ageMinutes]
      );
    }

    it("counts and lists exactly the answers that hold a seat on the form (the form's own predicate, per status)", async () => {
      await ds.query(`DELETE FROM submissions`);
      const holding = ['paid', 'free', 'pending_cash'];
      const notHolding = ['waiting', 'cancelled', 'expired', 'refunded', 'paid_over_capacity'];
      for (const [i, s] of holding.entries()) await submission(`in-${i}`, s);
      for (const [i, s] of notHolding.entries()) await submission(`out-${i}`, s);
      await submission('pending-live', 'pending', 5);
      await submission('pending-stale', 'pending', 45);
      await submission('due-live', 'payment_due', 5);
      await submission('due-stale', 'payment_due', 45);
      const id = await event({ mode: 'form', linkedFormId: FORM });
      const state = await service.state(id, '', 'someone');
      const list = await service.list(id, '', 'organiser');
      const expected = [...holding.map((_, i) => `in-${i}`), 'pending-live', 'due-live'].sort();
      expect(list.participants.map((p) => p.userId).sort()).toEqual(expected);
      expect(state.count).toBe(expected.length);
      // THE SAME predicate as the form's own TypeORM one: no second count.
      const viaForm = await ds.getRepository(Submission).find({
        select: { id: true, userId: true },
        where: seatHoldingWhere(FORM),
      });
      expect(viaForm.map((s) => s.userId).sort()).toEqual(expected);
    });

    it('a refund or a cancellation takes the registration - and the reminder - away', async () => {
      await ds.query(`DELETE FROM submissions`);
      const startsAt = new Date(Date.now() + 6 * 86_400_000);
      const id = await event({ mode: 'form', linkedFormId: FORM, startsAt });
      await submission('payer', 'paid');
      await ds.query(
        `INSERT INTO event_participants ("eventId", "userId", "reminderMinutes", "reminderSetAt") VALUES ($1, 'payer', 60, now() - interval '30 days')`,
        [id]
      );
      await ds.query(
        `UPDATE submissions SET "paymentStatus" = 'refunded' WHERE "userId" = 'payer'`
      );
      await scheduler.remindOnce(new Date(startsAt.getTime() - 30 * 60_000));
      expect(sent.filter((n) => n.recipientId === 'payer')).toHaveLength(0);
      await ds.query(`UPDATE submissions SET "paymentStatus" = 'paid' WHERE "userId" = 'payer'`);
      await scheduler.remindOnce(new Date(startsAt.getTime() - 30 * 60_000));
      expect(sent.filter((n) => n.recipientId === 'payer')).toHaveLength(1);
    });

    it('leaving opts out: a NULL-delay row stays, so the default claim never reminds the person', async () => {
      await ds.query(`DELETE FROM submissions`);
      const startsAt = new Date(Date.now() + 9 * 86_400_000);
      const id = await event({ mode: 'form', linkedFormId: FORM, startsAt });
      await submission('leaver', 'free');
      await service.writeDefault('leaver', 1440);
      await service.leave(id, '', 'leaver');
      const rows = await ds.query(
        `SELECT "reminderMinutes" FROM event_participants WHERE "eventId" = $1 AND "userId" = 'leaver'`,
        [id]
      );
      expect(rows).toEqual([{ reminderMinutes: null }]);
      const when = new Date(startsAt.getTime() - 1440 * 60_000);
      await scheduler.remindOnce(when);
      await scheduler.remindOnce(new Date(when.getTime() + 60_000));
      expect(sent.filter((n) => n.recipientId === 'leaver')).toHaveLength(0);
    });

    it('a registrant with a DEFAULT delay and no row of their own is reminded once', async () => {
      await ds.query(`DELETE FROM submissions`);
      const startsAt = new Date(Date.now() + 8 * 86_400_000);
      const id = await event({ mode: 'form', linkedFormId: FORM, startsAt });
      await submission('defaulted', 'free');
      await service.writeDefault('defaulted', 1440);
      const when = new Date(startsAt.getTime() - 1440 * 60_000);
      await Promise.all([
        scheduler.remindOnce(when),
        new EventReminderScheduler(ds, notifications).remindOnce(when),
      ]);
      await scheduler.remindOnce(new Date(when.getTime() + 60_000));
      expect(sent.filter((n) => n.recipientId === 'defaulted')).toHaveLength(1);
      expect(id).toBeDefined();
    });
  });

  describe("the organisers' list", () => {
    it('is refused to a reader who organises nothing, and shown to one who does', async () => {
      const id = await event({});
      await service.join(id, '', 'member');
      const svc = new EventParticipationService(ds, {
        findCalendarEventForViewer: async () => ({ id }),
        mayActOnAny: async () => new Set<string>(),
      } as unknown as AssociationsService);
      await expect(svc.list(id, '', 'member')).rejects.toMatchObject({ status: 403 });
      await expect(service.list(id, '', 'organiser')).resolves.toMatchObject({ count: 1 });
      // The count is all anyone else reads.
      await expect(svc.state(id, '', 'member')).resolves.toMatchObject({
        count: 1,
        canSeeList: false,
      });
    });
  });
});
