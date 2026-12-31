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
import { epochDayToDate, occurrenceKeyOf, parisWall } from '../associations/calendar-recurrence';
import {
  applyReaderMigrations,
  eventSliceSetupSql,
  eventSliceTablesDdl,
} from '../spaces/event-slices.it-fixture';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import {
  applyParticipationUpdate,
  rearmMovedSessions,
  rearmReminders,
  settleRegistrationsAfterRuleChange,
} from './participation-settings';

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
         "startsAt" timestamptz NOT NULL, "endsAt" timestamptz, recurrence jsonb,
         status text NOT NULL DEFAULT 'validated', kind text NOT NULL DEFAULT 'event',
         presentation text NOT NULL DEFAULT 'association', "linkedFormId" uuid)`
    );
    await admin.query(
      `CREATE TABLE association_calendar_event_exceptions (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid NOT NULL REFERENCES association_calendar_events (id) ON DELETE CASCADE,
         original_start timestamptz NOT NULL, scope varchar(16) NOT NULL, cancelled boolean NOT NULL DEFAULT false,
         title varchar(200), description text, shift_minutes integer, duration_minutes integer,
         move_status varchar(16), move_rejection_reason text)`
    );
    await admin.query(
      `CREATE TABLE submissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "formId" uuid NOT NULL, "userId" varchar(255),
         "paymentStatus" text NOT NULL, "paymentRequestedAt" timestamp NOT NULL DEFAULT now(), "createdAt" timestamp NOT NULL DEFAULT now())`
    );
    await admin.query(
      `CREATE TABLE association_calendar_event_co_owners (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid NOT NULL, association_id uuid NOT NULL)`
    );
    // The REAL migration, over the minimal tables above.
    const migration = readFileSync(
      join(__dirname, '..', 'migrations', '250_event_participation.sql'),
      'utf8'
    );
    await admin.query(migration);
    // The reminder asks the event's own slice predicate whether the person still SEES it: the tables it reads.
    await admin.query(`
      ALTER TABLE associations ADD COLUMN type varchar NOT NULL DEFAULT 'association',
        ADD COLUMN "isBDE" boolean NOT NULL DEFAULT false, ADD COLUMN archived boolean NOT NULL DEFAULT false;
      ALTER TABLE users ADD COLUMN admin boolean NOT NULL DEFAULT false, ADD COLUMN campus varchar(32),
        ADD COLUMN cursus jsonb NOT NULL DEFAULT '[]', ADD COLUMN promo int, ADD COLUMN formation varchar,
        ADD COLUMN posts text[] NOT NULL DEFAULT '{}';
      CREATE TABLE posts (id uuid PRIMARY KEY, "authorId" varchar(255) NOT NULL, "associationId" uuid,
        "studentsOnly" boolean NOT NULL DEFAULT false, anonymous boolean NOT NULL DEFAULT false);
      CREATE TABLE association_members (id serial PRIMARY KEY, "associationId" uuid NOT NULL,
        "userId" varchar(255) NOT NULL, permissions int NOT NULL DEFAULT 0);
    `);
    await admin.query(eventSliceTablesDdl());
    await applyReaderMigrations(admin);
    await admin.query(eventSliceSetupSql());
    await admin.query(`INSERT INTO associations (id, name) VALUES ($1, 'BDE')`, [ASSO]);
    // Every person of the older cases is a MEMBER of the association (D21: membership opens its events);
    // a user named 'out...' is NOT, and reads through a space only.
    await admin.query(`
      CREATE FUNCTION it_participant_user() RETURNS trigger AS $f$
      BEGIN
        INSERT INTO users (id) VALUES (NEW."userId") ON CONFLICT DO NOTHING;
        IF NEW."userId" NOT LIKE 'out%' AND NOT EXISTS (SELECT 1 FROM association_members
            WHERE "associationId" = '${ASSO}' AND "userId" = NEW."userId") THEN
          INSERT INTO association_members ("associationId", "userId") VALUES ('${ASSO}', NEW."userId");
        END IF;
        RETURN NEW;
      END $f$ LANGUAGE plpgsql;
      CREATE TRIGGER it_participant_user BEFORE INSERT ON event_participants
        FOR EACH ROW EXECUTE FUNCTION it_participant_user();
      CREATE TRIGGER it_submission_user BEFORE INSERT ON submissions
        FOR EACH ROW WHEN (NEW."userId" IS NOT NULL) EXECUTE FUNCTION it_participant_user();
    `);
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
    recurrence?: object | null;
  }): Promise<string> {
    const [row] = await ds.query(
      `INSERT INTO association_calendar_events ("associationId", title, "startsAt", status, "participationMode", "participantLimit", "linkedFormId", recurrence)
       VALUES ($1, 'Theatre', $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        ASSO,
        opts.startsAt ?? new Date(Date.now() + 3 * 86_400_000),
        opts.status ?? 'validated',
        opts.mode ?? 'simple',
        opts.limit ?? null,
        opts.linkedFormId ?? null,
        opts.recurrence ? JSON.stringify(opts.recurrence) : null,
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

    it('counts per session in the TABLE: a full session does not close its sibling', async () => {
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

    it('a session key on an event that is no series is refused', async () => {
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

  /** The rows a `DELETE ... RETURNING` answers (the driver wraps them with the count). */
  const rowsOf = (r: unknown): Record<string, unknown>[] =>
    (Array.isArray(r) && Array.isArray(r[0]) ? r[0] : r) as Record<string, unknown>[];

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

    it('is not sent to a person whose slice was RE-OPENED: they no longer see the event', async () => {
      await ds.query(
        `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, 'ICM', 'saint-etienne') ON CONFLICT DO NOTHING`,
        [ASSO]
      );
      await ds.query(
        `INSERT INTO users (id, campus, cursus) VALUES ('out1', 'saint-etienne', '[{"formation":"ICM","campus":"saint-etienne"}]') ON CONFLICT DO NOTHING`
      );
      const startsAt = new Date(Date.now() + 2 * 86_400_000);
      const join = async (id: string) => {
        for (const user of ['mem1', 'out1']) {
          await ds.query(
            `INSERT INTO event_participants ("eventId", "userId", "reminderMinutes", "reminderSetAt") VALUES ($1, $2, 1440, $3)`,
            [id, user, new Date(startsAt.getTime() - 30 * 86_400_000)]
          );
        }
      };
      // Seen through its validated slice: both are told.
      const seen = await event({ startsAt });
      await join(seen);
      expect(await scheduler.remindOnce(at({ startsAt }, 1440))).toMatchObject({ claimed: 2 });
      // The slice goes back to pending (a date move): the member (D21) is still told, the reader of the space is not.
      sent.length = 0;
      const reopened = await event({ startsAt });
      await join(reopened);
      const decisions = rowsOf(
        await ds.query(
          `DELETE FROM association_calendar_event_decisions WHERE event_id = $1 RETURNING *`,
          [reopened]
        )
      );
      expect(await scheduler.remindOnce(at({ startsAt }, 1440))).toMatchObject({ claimed: 1 });
      expect(sent.map((n) => n.recipientId)).toEqual(['mem1']);
      // The reader who lost the event to its slice is NOT consumed: the row stays due, nothing is re-claimed...
      const row = (user: string) =>
        ds.query(
          `SELECT "reminderSentAt" IS NOT NULL AS consumed FROM event_participants WHERE "eventId" = $1 AND "userId" = $2`,
          [reopened, user]
        );
      expect(await row('out1')).toEqual([{ consumed: false }]);
      sent.length = 0;
      expect(await scheduler.remindOnce(at({ startsAt }, 1439))).toMatchObject({ claimed: 0 });
      expect(sent).toEqual([]);
      // ...and it goes out ONCE, late, when the slice validates again before the start.
      for (const d of decisions) {
        await ds.query(
          `INSERT INTO association_calendar_event_decisions (event_id, governor_id, verdict, decided_by, decided_at, reason)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [reopened, d.governor_id, d.verdict, d.decided_by, d.decided_at, d.reason]
        );
      }
      expect(await scheduler.remindOnce(at({ startsAt }, 1438))).toMatchObject({ claimed: 1 });
      expect(sent.map((n) => n.recipientId)).toEqual(['out1']);
      expect(await scheduler.remindOnce(at({ startsAt }, 1437))).toMatchObject({ claimed: 0 });
      expect(sent).toHaveLength(1);
    });

    it('a registrant of a form event with a default delay, lost to a pending slice, gets no row written, and is reminded once the slice validates', async () => {
      await ds.query(
        `INSERT INTO users (id, campus, cursus) VALUES ('outdef', 'saint-etienne', '[{"formation":"ICM","campus":"saint-etienne"}]') ON CONFLICT DO NOTHING`
      );
      const startsAt = new Date(Date.now() + 2 * 86_400_000);
      const formEvent = await event({ mode: 'form', linkedFormId: FORM, startsAt });
      await ds.query(
        `INSERT INTO submissions ("formId", "userId", "paymentStatus", "createdAt") VALUES ($1, 'outdef', 'free', now() - interval '40 days')`,
        [FORM]
      );
      await service.writeDefault('outdef', 1440);
      const decisions = rowsOf(
        await ds.query(
          `DELETE FROM association_calendar_event_decisions WHERE event_id = $1 RETURNING *`,
          [formEvent]
        )
      );
      await scheduler.remindOnce(at({ startsAt }, 1440));
      expect(sent.filter((n) => n.recipientId === 'outdef')).toEqual([]);
      expect(
        await ds.query(
          `SELECT 1 FROM event_participants WHERE "eventId" = $1 AND "userId" = 'outdef'`,
          [formEvent]
        )
      ).toEqual([]);
      for (const d of decisions) {
        await ds.query(
          `INSERT INTO association_calendar_event_decisions (event_id, governor_id, verdict, decided_by, decided_at, reason)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [formEvent, d.governor_id, d.verdict, d.decided_by, d.decided_at, d.reason]
        );
      }
      await scheduler.remindOnce(at({ startsAt }, 1439));
      await scheduler.remindOnce(at({ startsAt }, 1438));
      expect(sent.filter((n) => n.recipientId === 'outdef')).toHaveLength(1);
      // The form is shared by every form event of this file: leave nothing due for the cases that follow.
      await ds.query(`DELETE FROM association_calendar_events WHERE id = $1`, [formEvent]);
      await ds.query(`DELETE FROM submissions WHERE "userId" = 'outdef'`);
    });

    it('a platform admin who joined and a seat holder of a form shared by link are still reminded while a slice is pending', async () => {
      // Neither is a reader of the event through a space, and neither lost it to a slice: only the slice cause drops a reminder.
      await ds.query(
        `INSERT INTO users (id, admin) VALUES ('outadmin', true) ON CONFLICT DO NOTHING`
      );
      const startsAt = new Date(Date.now() + 2 * 86_400_000);
      const joined = await event({ startsAt });
      await ds.query(
        `INSERT INTO event_participants ("eventId", "userId", "reminderMinutes", "reminderSetAt") VALUES ($1, 'outadmin', 1440, $2)`,
        [joined, new Date(startsAt.getTime() - 30 * 86_400_000)]
      );
      await ds.query(`DELETE FROM association_calendar_event_decisions WHERE event_id = $1`, [
        joined,
      ]);
      const formEvent = await event({ mode: 'form', linkedFormId: FORM, startsAt });
      await ds.query(
        `INSERT INTO submissions ("formId", "userId", "paymentStatus", "createdAt") VALUES ($1, 'outform', 'free', now() - interval '40 days')`,
        [FORM]
      );
      await service.writeDefault('outform', 1440);
      await ds.query(`DELETE FROM association_calendar_event_decisions WHERE event_id = $1`, [
        formEvent,
      ]);
      await scheduler.remindOnce(at({ startsAt }, 1440));
      expect(
        sent.map((n) => n.recipientId).sort((a, b) => String(a).localeCompare(String(b)))
      ).toEqual(['outadmin', 'outform']);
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

  describe('a series: one registration, one seat and one reminder PER SESSION', () => {
    const DAY = 86_400_000;
    /** Three weekly sessions, the first one `inDays` from today at 12:00 UTC. */
    async function series(opts: { limit?: number | null; inDays?: number } = {}) {
      const startsAt = new Date(
        Math.floor(Date.now() / DAY) * DAY + (opts.inDays ?? 5) * DAY + 12 * 3_600_000
      );
      const wall = parisWall(startsAt);
      const recurrence = {
        weekdays: [wall.isoWeekday],
        intervalWeeks: 1,
        until: epochDayToDate(wall.epochDay + 15),
      };
      const id = await event({ startsAt, limit: opts.limit ?? null, recurrence });
      const starts = [0, 1, 2].map((i) => new Date(startsAt.getTime() + i * 7 * DAY));
      return { id, startsAt, recurrence, starts, keys: starts.map(occurrenceKeyOf) };
    }

    /** A moved session: the stored exception row, as the BDE's validation leaves it. */
    async function exception(id: string, original: Date, over: Record<string, unknown>) {
      const row = {
        scope: 'one',
        cancelled: false,
        shift_minutes: null,
        move_status: null,
        ...over,
      };
      await ds.query(
        `INSERT INTO association_calendar_event_exceptions (event_id, original_start, scope, cancelled, shift_minutes, move_status)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, original, row.scope, row.cancelled, row.shift_minutes, row.move_status]
      );
      return {
        originalStart: original,
        scope: row.scope as 'one',
        cancelled: row.cancelled as boolean,
        title: null,
        description: null,
        shiftMinutes: row.shift_minutes as number | null,
        durationMinutes: null,
        moveStatus: row.move_status as 'validated' | 'pending' | null,
      };
    }

    async function joinedAt(id: string, key: string, minutes: number, user: string) {
      await ds.query(
        `INSERT INTO event_participants ("eventId", "occurrenceKey", "userId", "reminderMinutes", "reminderSetAt") VALUES ($1, $2, $3, $4, now() - interval '30 days')`,
        [id, key, user, minutes]
      );
    }
    const sentTo = (user: string) => sent.filter((n) => n.recipientId === user);

    it('counts and limits each session on its own: a full session does not close its sibling', async () => {
      const { id, keys } = await series({ limit: 1 });
      await service.join(id, keys[0], 'a');
      await expect(service.join(id, keys[0], 'b')).rejects.toMatchObject({
        response: { code: 'EVENT_PARTICIPATION_FULL' },
      });
      await expect(service.join(id, keys[1], 'b')).resolves.toMatchObject({
        joined: true,
        count: 1,
        occurrence: keys[1],
      });
      const state = await service.state(id, keys[0], 'a');
      expect(state.sessions!.map((x) => [x.count, x.full, x.joined])).toEqual([
        [1, true, true],
        [1, true, false],
        [0, false, false],
      ]);
    });

    it('"toutes les seances" joins what has room, never a full session, and a second tap completes it', async () => {
      const { id, keys } = await series({ limit: 1 });
      await service.join(id, keys[1], 'other');
      const r = await service.joinSeries(id, keys[0], 'me');
      expect(r).toMatchObject({ sessions: 3, joined: 2, full: 1, alreadyIn: 0 });
      await service.leave(id, keys[1], 'other');
      await expect(service.joinSeries(id, keys[0], 'me')).resolves.toMatchObject({
        joined: 1,
        alreadyIn: 2,
        full: 0,
      });
      await expect(service.leaveSeries(id, keys[0], 'me')).resolves.toMatchObject({ left: 3 });
    });

    it("sends the reminder of a session at THAT session's time, once, and not the siblings'", async () => {
      const { id, keys, starts } = await series();
      await joinedAt(id, keys[1], 60, 'u');
      const at = (d: Date, min: number) => new Date(d.getTime() - min * 60_000);
      expect(await scheduler.remindOnce(at(starts[0], 60))).toMatchObject({ claimed: 0 });
      expect(await scheduler.remindOnce(at(starts[1], 61))).toMatchObject({ claimed: 0 });
      expect(await scheduler.remindOnce(at(starts[1], 60))).toMatchObject({ claimed: 1, sent: 1 });
      expect(await scheduler.remindOnce(at(starts[1], 30))).toMatchObject({ claimed: 0 });
      expect(sentTo('u')).toHaveLength(1);
      expect(sentTo('u')[0]).toMatchObject({
        postId: id,
        meta: { occurrenceKey: keys[1], startsAt: starts[1].toISOString() },
      });
    });

    it('a MOVED session re-plans ITS reminder and no other: the sibling is not told again', async () => {
      const { id, keys, starts, startsAt, recurrence } = await series();
      await joinedAt(id, keys[0], 60, 'm');
      await joinedAt(id, keys[1], 60, 'm');
      await scheduler.remindOnce(new Date(starts[0].getTime() - 60 * 60_000));
      await scheduler.remindOnce(new Date(starts[1].getTime() - 60 * 60_000));
      expect(sentTo('m')).toHaveLength(2);
      const move = await exception(id, starts[0], { shift_minutes: 120, move_status: 'validated' });
      const row = { id, startsAt, endsAt: null, recurrence };
      await ds.transaction(async (mgr) => {
        expect(await rearmMovedSessions(mgr, row, [], [move])).toEqual([keys[0]]);
      });
      // Moved two hours later: due again at the NEW time, and the old time no longer triggers.
      const newStart = new Date(starts[0].getTime() + 120 * 60_000);
      await scheduler.remindOnce(new Date(starts[0].getTime() - 60 * 60_000));
      expect(sentTo('m')).toHaveLength(2);
      await scheduler.remindOnce(new Date(newStart.getTime() - 60 * 60_000));
      await scheduler.remindOnce(new Date(starts[1].getTime() - 60 * 60_000));
      const mine = sentTo('m');
      expect(mine).toHaveLength(3);
      expect(
        mine.filter((n) => (n.meta as { occurrenceKey: string }).occurrenceKey === keys[0])
      ).toHaveLength(2);
      expect(
        mine.filter((n) => (n.meta as { occurrenceKey: string }).occurrenceKey === keys[1])
      ).toHaveLength(1);
    });

    it('a move still waiting for the BDE changes nothing: the reminder stays at the shown time', async () => {
      const { id, keys, starts, startsAt, recurrence } = await series();
      await joinedAt(id, keys[0], 60, 'p');
      const pending = await exception(id, starts[0], {
        shift_minutes: 120,
        move_status: 'pending',
      });
      await ds.transaction(async (mgr) => {
        expect(
          await rearmMovedSessions(mgr, { id, startsAt, endsAt: null, recurrence }, [], [pending])
        ).toEqual([]);
      });
      await scheduler.remindOnce(new Date(starts[0].getTime() - 60 * 60_000));
      expect(sentTo('p')).toHaveLength(1);
    });

    it('a cancelled session is never reminded, and a session that left the series neither', async () => {
      const { id, keys, starts } = await series();
      await joinedAt(id, keys[0], 60, 'c');
      await joinedAt(id, 't1', 60, 'c');
      await exception(id, starts[0], { cancelled: true });
      await scheduler.remindOnce(new Date(starts[0].getTime() - 60 * 60_000));
      expect(sentTo('c')).toHaveLength(0);
    });

    it('a person registered to a session cancelled since can leave it, and it does not come back on restore', async () => {
      const { id, keys, starts } = await series();
      await service.join(id, keys[1], 'gone');
      const original = starts[1];
      await exception(id, original, { cancelled: true });
      await expect(service.join(id, keys[1], 'x')).rejects.toMatchObject({ status: 400 });
      await expect(service.leave(id, keys[1], 'gone')).resolves.toMatchObject({ joined: false });
      await ds.query(`DELETE FROM association_calendar_event_exceptions WHERE event_id = $1`, [id]);
      const state = await service.state(id, keys[1], 'gone');
      expect(state).toMatchObject({ joined: false, count: 0 });
    });

    it("a single event that becomes a series loses its '' rows, and an old '' row never fires on a series", async () => {
      const { id, startsAt, recurrence } = await series();
      await ds.query(
        `INSERT INTO event_participants ("eventId", "userId", "reminderMinutes", "reminderSetAt") VALUES ($1, 'old', 60, now() - interval '30 days')`,
        [id]
      );
      // The claim alone already ignores it (a series' '' row names no session)...
      await scheduler.remindOnce(new Date(startsAt.getTime() - 30 * 60_000));
      expect(sentTo('old')).toHaveLength(0);
      // ...and the edit that made the event a series deletes it, counted.
      const row = { id, startsAt, endsAt: null, recurrence, participationMode: 'simple' as const };
      await ds.transaction(async (mgr) => {
        await expect(settleRegistrationsAfterRuleChange(mgr, row, false)).resolves.toEqual({
          deleted: 1,
          orphaned: 0,
        });
      });
      takeLogged(
        'warn',
        /^event [0-9a-f]{8} became a series: 1 single-event registration\(s\) deleted$/
      );
      const [{ n }] = await ds.query(
        `SELECT count(*)::int AS n FROM event_participants WHERE "eventId" = $1`,
        [id]
      );
      expect(n).toBe(0);
    });

    it('a new rule counts the registrations that name no session any more (kept inert, never silent)', async () => {
      const { id, keys, startsAt } = await series();
      await service.join(id, keys[0], 'a');
      await service.join(id, keys[2], 'b');
      const moved = {
        weekdays: [parisWall(startsAt).isoWeekday],
        intervalWeeks: 1,
        until: epochDayToDate(parisWall(startsAt).epochDay + 1),
      };
      await ds.transaction(async (mgr) => {
        await expect(
          settleRegistrationsAfterRuleChange(
            mgr,
            { id, startsAt, endsAt: null, recurrence: moved, participationMode: 'simple' },
            true
          )
        ).resolves.toEqual({ deleted: 0, orphaned: 1 });
      });
      takeLogged(
        'warn',
        /^event [0-9a-f]{8}: the rule or first session changed, 1 registration\(s\) now name no session$/
      );
    });

    it('two replicas racing claim a session reminder once', async () => {
      const { id, keys, starts } = await series();
      await joinedAt(id, keys[2], 60, 'race');
      const other = new EventReminderScheduler(ds, notifications);
      const when = new Date(starts[2].getTime() - 30 * 60_000);
      await Promise.all([scheduler.remindOnce(when), other.remindOnce(when)]);
      expect(sentTo('race')).toHaveLength(1);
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
