/**
 * RECURRING CALENDAR EVENTS AGAINST A REAL POSTGRESQL - migrations 071, 078, 132 and 249 applied
 * (owner, 2026-12-24; docs/wiki/frontend/modules/calendar-recurrence.md).
 *
 * The real service and the real SQL: a series is created through `createCalendarEvent`, read back
 * through the agenda's own query as sessions (`occurrences=1`), as its next session (what an older
 * build reads) and raw (the iCal export), changed one session at a time and re-ruled. Also the
 * migration itself: idempotent, the pair CHECK, the cascade of the exceptions with their event.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every integration spec here. Locally:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://postgres:pw@localhost:55477/scratch bun run test -- calendar-series.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
// FIRST: the review cohort the import-time fragments of reader-spaces are built with.
import { eventSliceSetupSql } from '../spaces/event-slices.it-fixture';
import '../spaces/review-cohort.it-fixture';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { AssociationsService } from './associations.service';
import { Association } from './entities/association.entity';
import { AssociationCalendarEvent } from './entities/association-calendar-event.entity';
import { AssociationCalendarEventCoOwner } from './entities/association-calendar-event-co-owner.entity';
import { AssociationCalendarEventException } from './entities/association-calendar-event-exception.entity';
import { AssociationMember } from './entities/association-member.entity';
import { Form } from '../forms/entities/form.entity';
import { Submission } from '../forms/entities/submission.entity';
import { FormSeatHold } from '../forms/entities/form-seat-hold.entity';
import { ACTIVITY_DUMP_SQL, settledFlag, untilWaiting } from '../common/lock-wait.it-fixture';
import { lockEventSlices } from '../spaces/event-slices-lock';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { createPostNotificationsTable } from '../posts/post-notifications.it-schema';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (file: string) => readFileSync(join(__dirname, '..', 'migrations', file), 'utf8');

const N = '00000000-0000-4000-8000-0000000b1001';

/** Monday 2026-10-19 18:00 Paris (CEST), then every Monday to 2026-11-09. */
const START = '2026-10-19T16:00:00.000Z';
const END = '2026-10-19T18:00:00.000Z';
const RULE = { weekdays: [1], intervalWeeks: 1, until: '2026-11-09' };
const WINDOW: [string, string] = ['2026-10-01T00:00:00Z', '2026-12-31T00:00:00Z'];

maybe('recurring calendar events against PostgreSQL', () => {
  const schema = `series_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: AssociationsService;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

  const create = (over: Record<string, unknown> = {}) =>
    service.createCalendarEvent(
      N,
      { title: 'Theatre', startsAt: START, endsAt: END, recurrence: RULE, ...over } as never,
      'it-user',
      { isGlobalAdmin: true }
    );
  const validate = (id: string) =>
    q(`UPDATE association_calendar_events SET status = 'validated' WHERE id = $1`, [id]);
  const sessions = (mode: 'expand' | 'next' | 'raw', from = WINDOW[0], to = WINDOW[1]) =>
    service.listAggregatedCalendarFeed(from, to, undefined, {
      viewer: { userId: 'reader', isGlobalAdmin: false },
      occurrences: mode,
    }) as Promise<Array<Record<string, any>>>;

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [
        Association,
        AssociationMember,
        AssociationCalendarEvent,
        AssociationCalendarEventCoOwner,
        AssociationCalendarEventException,
        Form,
        Submission,
        FormSeatHold,
      ],
      synchronize: false,
      extra: { options: `-c search_path=${schema},public`, application_name: schema },
    });
    await ds.initialize();
    await ds.synchronize();
    await q(`
      CREATE TABLE users (id varchar(255) PRIMARY KEY, admin boolean NOT NULL DEFAULT false,
        campus varchar(32), cursus jsonb NOT NULL DEFAULT '[]', promo int, posts text[] NOT NULL DEFAULT '{}');
      CREATE TABLE posts (id uuid PRIMARY KEY);
      ALTER TABLE associations ADD COLUMN "isBDE" boolean NOT NULL DEFAULT false;
    `);
    await createPostNotificationsTable(q);
    // The queue's "seen" marker (migration 192): a move asking again forgets it.
    await q(`CREATE TABLE admin_queue_seen ("userId" varchar(255) NOT NULL, queue varchar(32) NOT NULL,
      "itemId" uuid NOT NULL, PRIMARY KEY ("userId", queue, "itemId"))`);
    await q(
      `INSERT INTO associations (id, name, slug, type, "createdBy") VALUES ($1, 'BDA', 'bda', 'association', 'it')`,
      [N]
    );
    for (const file of ['071_spaces.sql', '078_read_grants.sql', '132_read_grant_readers.sql']) {
      await q(migration(file));
    }
    // The entities made the schema; the MIGRATION must produce the same thing: drop what it adds
    // and run it, twice (idempotent for CD).
    await q(`DROP TABLE association_calendar_event_exceptions`);
    await q(
      `ALTER TABLE association_calendar_events DROP COLUMN recurrence, DROP COLUMN "recurrenceUntil"`
    );
    await q(migration('249_calendar_event_recurrence.sql'));
    await q(migration('249_calendar_event_recurrence.sql'));
    // Participation (migration 250): the reminders a moved session re-plans live in its table.
    await q(migration('250_event_participation.sql'));

    // A student of N's space (ICM x Saint-Etienne, promo 2024): the agenda is read as a reader reads it.
    await q(
      `INSERT INTO users (id, campus, cursus, promo) VALUES ('reader', 'saint-etienne', $1, 2024)`,
      [JSON.stringify([{ formation: 'ICM', promo: 2024 }])]
    );
    const none = {} as never;
    const redis = {
      incr: () => Promise.resolve(1),
      deleteByPattern: () => Promise.resolve(0),
    } as never;
    service = new AssociationsService(
      ds.getRepository(Association),
      ds.getRepository(AssociationMember),
      ds.getRepository(AssociationCalendarEvent),
      ds.getRepository(AssociationCalendarEventCoOwner),
      none,
      none,
      none,
      ds.getRepository(Form),
      none,
      redis,
      none,
      { createNotifications: async () => 0 } as never,
      none,
      { enabled: () => false, tell: async () => 0 } as never
    );
    // The notices to validators are not under test here (and a spec with no validator would log the
    // warning that says nobody was told): their own specs own them.
    jest
      .spyOn(service as never, 'notifyEventValidatorsOfProposal' as never)
      .mockResolvedValue(undefined as never);
    jest.spyOn(service as never, 'tellAdminQueues' as never).mockResolvedValue(undefined as never);
    jest
      .spyOn(service as never, 'notifyAssocAdminsOfEventAction' as never)
      .mockResolvedValue(undefined as never);
    jest.spyOn(service, 'announceEventReopened').mockResolvedValue(undefined as never);
    // WP-E: the per-slice agenda tables, the seeding trigger and migration 261's backfill of what was seeded.
    await ds.query(eventSliceSetupSql());
    // What the validation path writes besides the decisions: the dependency journal, the opening reminders, the follows.
    await q(migration('129_dependencies_schema.sql'));
    await q(migration('151_opening_reminders.sql'));
    await q(
      `CREATE TABLE IF NOT EXISTS association_follows (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "followerUserId" varchar(255) NOT NULL, "associationId" uuid NOT NULL, "createdAt" timestamptz NOT NULL DEFAULT now(), UNIQUE ("followerUserId", "associationId"))`
    );
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  });

  it('the migration keeps the pair CHECK and cascades the exceptions with their event', async () => {
    await expect(
      q(
        `INSERT INTO association_calendar_events ("associationId", title, "startsAt", "createdBy", recurrence)
         VALUES ($1, 'x', now(), 'it', '{"weekdays":[1]}')`,
        [N]
      )
    ).rejects.toThrow(/recurrence_pair_check/);
    const ev = await create();
    await q(
      `INSERT INTO association_calendar_event_exceptions (event_id, original_start, scope, cancelled) VALUES ($1, $2, 'one', true)`,
      [ev.id, START]
    );
    await q(`DELETE FROM association_calendar_events WHERE id = $1`, [ev.id]);
    expect(
      (await q(`SELECT 1 FROM association_calendar_event_exceptions WHERE event_id = $1`, [ev.id]))
        .length
    ).toBe(0);
  });

  it('a series is one pending row; the agenda serves it as sessions, as its next session, or raw', async () => {
    const ev = await create({ title: 'Theatre expand' });
    expect(ev.recurrence).toEqual(RULE);
    expect(ev.status).toBe('pending');
    expect(
      (
        await q(`SELECT count(*)::int AS n FROM association_calendar_events WHERE id = $1`, [ev.id])
      )[0].n
    ).toBe(1);
    await validate(ev.id);

    const expanded = (await sessions('expand')).filter((e) => e.id === ev.id);
    expect(expanded.map((e) => e.startsAt)).toEqual([
      '2026-10-19T16:00:00.000Z',
      // 2026-10-25 ends DST: 18:00 stays 18:00 on the wall, so the UTC hour moves.
      '2026-10-26T17:00:00.000Z',
      '2026-11-02T17:00:00.000Z',
      '2026-11-09T17:00:00.000Z',
    ]);
    expect(new Set(expanded.map((e) => e.occurrenceKey)).size).toBe(4);

    // A window that opens AFTER the first session still finds the series (it began earlier).
    const late = (await sessions('expand', '2026-11-01T00:00:00Z', '2026-11-30T00:00:00Z')).filter(
      (e) => e.id === ev.id
    );
    expect(late.map((e) => e.startsAt)).toEqual([
      '2026-11-02T17:00:00.000Z',
      '2026-11-09T17:00:00.000Z',
    ]);
    // ... and a window past the end date does not.
    expect(
      (await sessions('expand', '2026-11-20T00:00:00Z', '2026-12-30T00:00:00Z')).filter(
        (e) => e.id === ev.id
      )
    ).toEqual([]);

    // An older build: ONE ordinary row of that id, the next session of its window.
    const next = (await sessions('next', '2026-10-27T00:00:00Z', '2026-12-31T00:00:00Z')).filter(
      (e) => e.id === ev.id
    );
    expect(next).toHaveLength(1);
    expect(next[0].startsAt).toBe('2026-11-02T17:00:00.000Z');

    const raw = (await sessions('raw')).filter((e) => e.id === ev.id);
    expect(raw).toHaveLength(1);
    expect(raw[0].recurrence).toEqual(RULE);
  });

  it('changing one session, then the following: keys never move, the rest of the series stays', async () => {
    const ev = await create({ title: 'Theatre exceptions' });
    await validate(ev.id);
    const key = (iso: string) => `t${new Date(iso).getTime()}`;
    const mine = async () => (await sessions('expand')).filter((e) => e.id === ev.id);

    await service.setCalendarOccurrence(
      N,
      ev.id,
      key('2026-10-26T17:00:00Z'),
      { scope: 'one', cancelled: true },
      { isGlobalAdmin: true }
    );
    expect((await mine()).map((e) => e.startsAt)).toEqual([
      '2026-10-19T16:00:00.000Z',
      '2026-11-02T17:00:00.000Z',
      '2026-11-09T17:00:00.000Z',
    ]);

    await service.setCalendarOccurrence(
      N,
      ev.id,
      key('2026-11-02T17:00:00Z'),
      { scope: 'one', shiftMinutes: 24 * 60 + 30, title: 'Theatre (salle B)' },
      { isGlobalAdmin: true }
    );
    // The move of a validated series asks the BDE again, ALONE: until answered the session stays at
    // its original time for everyone (the reword applies), and the other sessions are untouched.
    const k2 = key('2026-11-02T17:00:00Z');
    const waiting = (await mine()).find((e) => e.occurrenceKey === k2);
    expect(waiting).toMatchObject({
      startsAt: '2026-11-02T17:00:00.000Z',
      title: 'Theatre (salle B)',
      movePending: true,
    });
    expect((await mine()).map((e) => e.startsAt)).toEqual([
      '2026-10-19T16:00:00.000Z',
      '2026-11-02T17:00:00.000Z',
      '2026-11-09T17:00:00.000Z',
    ]);
    await service.decideCalendarOccurrenceMove(
      N,
      ev.id,
      k2,
      'one',
      'validate',
      'validator',
      undefined,
      { isGlobalAdmin: true }
    );
    const moved = (await mine()).find((e) => e.occurrenceKey === k2);
    expect(moved).toMatchObject({
      startsAt: '2026-11-03T17:30:00.000Z',
      title: 'Theatre (salle B)',
      originalStartsAt: '2026-11-02T17:00:00.000Z',
      occurrenceChanged: true,
    });
    expect(moved?.movePending).toBeUndefined();
    // The series stays validated: the BDE judged the series, not each session.
    expect(
      (await q(`SELECT status FROM association_calendar_events WHERE id = $1`, [ev.id]))[0].status
    ).toBe('validated');

    // This and the following, cancelled: the series ends on the last kept session.
    await service.setCalendarOccurrence(
      N,
      ev.id,
      key('2026-11-09T17:00:00Z'),
      { scope: 'following', cancelled: true },
      { isGlobalAdmin: true }
    );
    expect((await mine()).map((e) => e.occurrenceKey)).toEqual([
      key('2026-10-19T16:00:00Z'),
      key('2026-11-02T17:00:00Z'),
    ]);
    expect(
      (
        await q(
          `SELECT "recurrenceUntil"::text AS u FROM association_calendar_events WHERE id = $1`,
          [ev.id]
        )
      )[0].u
    ).toBe('2026-11-02');

    // Restoring the cancelled session puts it back.
    await service.clearCalendarOccurrence(N, ev.id, key('2026-10-26T17:00:00Z'), 'one', {
      isGlobalAdmin: true,
    });
    expect((await mine()).length).toBe(3);

    // A session the series does not have is a typed 404.
    await expect(
      service.setCalendarOccurrence(
        N,
        ev.id,
        key('2026-10-27T17:00:00Z'),
        { scope: 'one', cancelled: true },
        { isGlobalAdmin: true }
      )
    ).rejects.toMatchObject({ response: { code: 'OCCURRENCE_NOT_FOUND' } });
  });

  it('a new rule drops the exceptions and sends a validated series back to the queue', async () => {
    const ev = await create({ title: 'Theatre re-ruled' });
    await validate(ev.id);
    await service.setCalendarOccurrence(
      N,
      ev.id,
      `t${new Date('2026-10-26T17:00:00Z').getTime()}`,
      { scope: 'one', cancelled: true },
      { isGlobalAdmin: true }
    );
    await service.updateCalendarEvent(
      N,
      ev.id,
      { recurrence: { ...RULE, intervalWeeks: 2 } } as never,
      { isGlobalAdmin: true, callerUserId: 'it-user' }
    );
    const row = (
      await q(`SELECT status FROM association_calendar_events WHERE id = $1`, [ev.id])
    )[0];
    expect(row.status).toBe('pending');
    expect(
      (await q(`SELECT 1 FROM association_calendar_event_exceptions WHERE event_id = $1`, [ev.id]))
        .length
    ).toBe(0);
    // Back to a single event.
    const single = await service.updateCalendarEvent(N, ev.id, { recurrence: null } as never, {
      isGlobalAdmin: true,
      callerUserId: 'it-user',
    });
    expect(single.recurrence).toBeNull();
    expect(
      (
        await q(`SELECT "recurrenceUntil" FROM association_calendar_events WHERE id = $1`, [ev.id])
      )[0].recurrenceUntil
    ).toBeNull();
  });

  it('a form resending the SAME rule with a new title changes nothing the BDE validated', async () => {
    const ev = await create({ title: 'Theatre resent' });
    await validate(ev.id);
    await service.updateCalendarEvent(
      N,
      ev.id,
      { title: 'Theatre (renamed)', recurrence: { ...RULE } } as never,
      { isGlobalAdmin: true, callerUserId: 'it-user' }
    );
    const row = (
      await q(`SELECT status, title FROM association_calendar_events WHERE id = $1`, [ev.id])
    )[0];
    expect(row).toEqual({ status: 'validated', title: 'Theatre (renamed)' });
  });

  it.each([
    [{ weekdays: [1], intervalWeeks: 1 }, 'RECURRENCE_UNTIL_REQUIRED'],
    [{ weekdays: [2], intervalWeeks: 1, until: '2026-11-09' }, 'RECURRENCE_START_NOT_ON_WEEKDAY'],
  ])('refuses %j with %s and writes nothing', async (recurrence, code) => {
    const before = (await q(`SELECT count(*)::int AS n FROM association_calendar_events`))[0].n;
    await expect(create({ recurrence })).rejects.toMatchObject({ response: { code } });
    expect((await q(`SELECT count(*)::int AS n FROM association_calendar_events`))[0].n).toBe(
      before
    );
  });

  it('refuses a recurring break', async () => {
    await expect(create({ kind: 'break' })).rejects.toMatchObject({
      response: { code: 'RECURRENCE_NOT_FOR_BREAK' },
    });
  });

  it('a moved session of a validated series waits in the queue alone; a refusal falls back to the original time', async () => {
    const ev = await create({ title: 'Theatre queue' });
    await validate(ev.id);
    const key = (iso: string) => `t${new Date(iso).getTime()}`;
    const k2 = key('2026-10-26T17:00:00Z');
    await q(`INSERT INTO admin_queue_seen ("userId", queue, "itemId") VALUES ('v', 'agenda', $1)`, [
      ev.id,
    ]);
    await service.setCalendarOccurrence(
      N,
      ev.id,
      k2,
      { scope: 'one', shiftMinutes: 90 },
      {
        isGlobalAdmin: true,
      }
    );
    expect(
      (await q(`SELECT count(*)::int AS n FROM admin_queue_seen WHERE "itemId" = $1`, [ev.id]))[0].n
    ).toBe(0);
    await q(
      `UPDATE association_calendar_events SET "recurrenceUntil" = CURRENT_DATE + 60 WHERE id = $1`,
      [ev.id]
    );
    const queue = await service.listPendingCalendarEvents('admin', { isGlobalAdmin: true });
    const entry = queue.find((e: { id: string }) => e.id === ev.id) as Record<string, any>;
    expect(entry.status).toBe('validated');
    expect(entry.pendingMoves).toEqual([
      {
        key: k2,
        scope: 'one',
        originalStartsAt: '2026-10-26T17:00:00.000Z',
        startsAt: '2026-10-26T18:30:00.000Z',
        endsAt: '2026-10-26T20:30:00.000Z',
      },
    ]);
    // A decision on a move that is not waiting is a typed 400; an unknown row a 404.
    await expect(
      service.decideCalendarOccurrenceMove(
        N,
        ev.id,
        key('2026-11-02T17:00:00Z'),
        'one',
        'validate',
        'v',
        undefined,
        { isGlobalAdmin: true }
      )
    ).rejects.toMatchObject({ response: { code: 'OCCURRENCE_NOT_FOUND' } });
    await service.decideCalendarOccurrenceMove(N, ev.id, k2, 'one', 'reject', 'v', 'room taken', {
      isGlobalAdmin: true,
    });
    await expect(
      service.decideCalendarOccurrenceMove(N, ev.id, k2, 'one', 'validate', 'v', undefined, {
        isGlobalAdmin: true,
      })
    ).rejects.toMatchObject({ response: { code: 'OCCURRENCE_MOVE_NOT_PENDING' } });
    const after = (await sessions('expand')).filter((e) => e.id === ev.id);
    expect(after.find((e) => e.occurrenceKey === k2)).toMatchObject({
      startsAt: '2026-10-26T17:00:00.000Z',
      moveRejected: true,
      moveRejectionReason: 'room taken',
    });
    expect(
      (await service.listPendingCalendarEvents('admin', { isGlobalAdmin: true })).some(
        (e: { id: string }) => e.id === ev.id
      )
    ).toBe(false);
  });

  it("a validated move re-plans the reminders of THAT session only; a pending one and a sibling's stay as they were", async () => {
    const ev = await create({ title: 'Theatre reminders' });
    await validate(ev.id);
    const key = (iso: string) => `t${new Date(iso).getTime()}`;
    const k1 = key('2026-10-19T16:00:00Z');
    const k2 = key('2026-10-26T17:00:00Z');
    const sentOf = async (k: string) =>
      (
        await q(
          `SELECT "reminderSentAt" IS NOT NULL AS sent FROM event_participants WHERE "eventId" = $1 AND "occurrenceKey" = $2`,
          [ev.id, k]
        )
      )[0].sent as boolean;
    for (const k of [k1, k2]) {
      await q(
        `INSERT INTO event_participants ("eventId", "occurrenceKey", "userId", "reminderMinutes", "reminderSentAt")
         VALUES ($1, $2, 'u', 60, now())`,
        [ev.id, k]
      );
    }
    await service.setCalendarOccurrence(
      N,
      ev.id,
      k2,
      { scope: 'one', shiftMinutes: 90 },
      { isGlobalAdmin: true }
    );
    // Waiting for the BDE: the agenda still shows the old time, so nothing is re-planned yet.
    expect([await sentOf(k1), await sentOf(k2)]).toEqual([true, true]);
    await service.decideCalendarOccurrenceMove(N, ev.id, k2, 'one', 'validate', 'v', undefined, {
      isGlobalAdmin: true,
    });
    expect([await sentOf(k1), await sentOf(k2)]).toEqual([true, false]);
  });

  it('validating a pending series validates its moves with it; a series still pending needs no second ask', async () => {
    const ev = await create({ title: 'Theatre pending series' });
    const k2 = `t${new Date('2026-10-26T17:00:00Z').getTime()}`;
    await service.setCalendarOccurrence(
      N,
      ev.id,
      k2,
      { scope: 'one', shiftMinutes: 60 },
      {
        isGlobalAdmin: true,
      }
    );
    expect(
      (
        await q(
          `SELECT move_status FROM association_calendar_event_exceptions WHERE event_id = $1`,
          [ev.id]
        )
      )[0].move_status
    ).toBe('validated');
  });

  it('an old client PATCH on a series (a next session, no recurrence) edits the text and leaves the series alone', async () => {
    const ev = await create({ title: 'Theatre old client' });
    await validate(ev.id);
    const k2 = `t${new Date('2026-10-26T17:00:00Z').getTime()}`;
    await service.setCalendarOccurrence(
      N,
      ev.id,
      k2,
      { scope: 'one', title: 'Special' },
      {
        isGlobalAdmin: true,
      }
    );
    // What an old build resubmits: every field, with the NEXT session as the start.
    await service.updateCalendarEvent(
      N,
      ev.id,
      {
        title: 'Theatre old client (typo fixed)',
        startsAt: '2026-10-26T17:00:00.000Z',
        endsAt: '2026-10-26T19:00:00.000Z',
      } as never,
      { isGlobalAdmin: true, callerUserId: 'it-user' }
    );
    const row = (
      await q(
        `SELECT status, title, "startsAt", recurrence, "recurrenceUntil"::text AS until FROM association_calendar_events WHERE id = $1`,
        [ev.id]
      )
    )[0];
    expect(row.status).toBe('validated');
    expect(row.title).toBe('Theatre old client (typo fixed)');
    expect(new Date(row.startsAt).toISOString()).toBe(START);
    expect(row.recurrence).toEqual(RULE);
    expect(row.until).toBe('2026-11-09');
    expect(
      (
        await q(
          `SELECT count(*)::int AS n FROM association_calendar_event_exceptions WHERE event_id = $1`,
          [ev.id]
        )
      )[0].n
    ).toBe(1);
  });

  it('an event opened by id from a notification finds its series even when the first session is cancelled, and a named session', async () => {
    const ev = await create({ title: 'Theatre by id' });
    await validate(ev.id);
    const key = (iso: string) => `t${new Date(iso).getTime()}`;
    await service.setCalendarOccurrence(
      N,
      ev.id,
      key('2026-10-19T16:00:00Z'),
      { scope: 'one', cancelled: true },
      { isGlobalAdmin: true }
    );
    const opts = { includePending: false, viewer: { userId: 'reader', isGlobalAdmin: false } };
    const next = (await service.findCalendarEventForViewer(ev.id, opts)) as Record<string, any>;
    expect(next.startsAt).toBe('2026-10-26T17:00:00.000Z');
    const named = (await service.findCalendarEventForViewer(
      ev.id,
      opts,
      key('2026-11-02T17:00:00Z')
    )) as Record<string, any>;
    expect(named).toMatchObject({
      occurrenceKey: key('2026-11-02T17:00:00Z'),
      startsAt: '2026-11-02T17:00:00.000Z',
    });
    expect(
      await service.findCalendarEventForViewer(ev.id, opts, key('2026-11-03T17:00:00Z'))
    ).toBeNull();
  });

  it('a series rejected after a move was filed leaves the queue; a reword keeps the waiting move; the answer names the session', async () => {
    const ev = await create({ title: 'Theatre rejected later' });
    await validate(ev.id);
    const k2 = `t${new Date('2026-10-26T17:00:00Z').getTime()}`;
    await service.setCalendarOccurrence(
      N,
      ev.id,
      k2,
      { scope: 'one', shiftMinutes: 90 },
      {
        isGlobalAdmin: true,
      }
    );
    // The organiser rewords the session: the move still waits (no silent withdrawal).
    await service.setCalendarOccurrence(
      N,
      ev.id,
      k2,
      { scope: 'one', title: 'Special' },
      {
        isGlobalAdmin: true,
      }
    );
    const waiting = await q(
      `SELECT shift_minutes, move_status FROM association_calendar_event_exceptions WHERE event_id = $1`,
      [ev.id]
    );
    expect(waiting).toEqual([{ shift_minutes: 90, move_status: 'pending' }]);

    const notify = jest.spyOn(service as never, 'notifyAssocAdminsOfEventAction' as never);
    notify.mockClear();
    await service.decideCalendarOccurrenceMove(
      N,
      ev.id,
      k2,
      'one',
      'validate',
      'validator',
      undefined,
      { isGlobalAdmin: true }
    );
    // The idempotent repeat answers without telling anyone again.
    await service.decideCalendarOccurrenceMove(
      N,
      ev.id,
      k2,
      'one',
      'validate',
      'validator',
      undefined,
      { isGlobalAdmin: true }
    );
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][6]).toEqual(new Date('2026-10-26T17:00:00Z'));

    // A move still waiting on a series the BDE then rejects is no queue item any more.
    await service.setCalendarOccurrence(
      N,
      ev.id,
      k2,
      { scope: 'one', shiftMinutes: 30 },
      {
        isGlobalAdmin: true,
      }
    );
    const inQueue = async () =>
      (await service.listPendingCalendarEvents('admin', { isGlobalAdmin: true })).some(
        (e: { id: string }) => e.id === ev.id
      );
    await q(
      `UPDATE association_calendar_events SET "recurrenceUntil" = CURRENT_DATE + 60 WHERE id = $1`,
      [ev.id]
    );
    expect(await inQueue()).toBe(true);
    await q(`UPDATE association_calendar_events SET status = 'rejected' WHERE id = $1`, [ev.id]);
    expect(await inQueue()).toBe(false);
  });

  it('a REJECTION of the event settles the moves it was blocking, as refused', async () => {
    const ev = await create({ title: 'Theatre refused with a move waiting' });
    await validate(ev.id);
    const k2 = `t${new Date('2026-10-26T17:00:00Z').getTime()}`;
    await service.setCalendarOccurrence(
      N,
      ev.id,
      k2,
      { scope: 'one', shiftMinutes: 90 },
      { isGlobalAdmin: true }
    );
    await service.rejectCalendarEvent(N, ev.id, 'validator', 'non', { isGlobalAdmin: true });
    expect(
      await q(`SELECT move_status FROM association_calendar_event_exceptions WHERE event_id = $1`, [
        ev.id,
      ])
    ).toEqual([{ move_status: 'rejected' }]);
  });

  /**
   * Two slices on one event: N (ICM x saint-etienne, governor G1) and a partner P accepted on the event
   * (ICM x gardanne, governor G2); v1 and v2 hold VALIDATE_EVENTS in G1 and G2. Everything it writes is
   * undone, the event included, so the other cases of this file see the schema they started from.
   */
  async function withTwoSlices(
    run: (ctx: { eventId: string; k2: string; partner: string }) => Promise<void>
  ) {
    const G1 = '00000000-0000-4000-8000-0000000b1011';
    const G2 = '00000000-0000-4000-8000-0000000b1012';
    const P = '00000000-0000-4000-8000-0000000b1013';
    for (const [id, slug] of [
      [G1, 'g1'],
      [G2, 'g2'],
      [P, 'partner'],
    ]) {
      await q(
        `INSERT INTO associations (id, name, slug, type, "createdBy") VALUES ($1, $2, $2, 'association', 'it')`,
        [id, slug]
      );
    }
    await q(
      `INSERT INTO association_members ("associationId", "userId", role, permissions) VALUES ($1, 'v1', 'member', 32), ($2, 'v2', 'member', 32)`,
      [G1, G2]
    );
    await q(
      `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, 'ICM', 'gardanne')`,
      [P]
    );
    await q(
      `UPDATE spaces SET "bdeAssociationId" = $1 WHERE formation = 'ICM' AND campus = 'saint-etienne'`,
      [G1]
    );
    await q(
      `UPDATE spaces SET "bdeAssociationId" = $1 WHERE formation = 'ICM' AND campus = 'gardanne'`,
      [G2]
    );
    const ev = await create({ title: 'Two slices' });
    try {
      await q(
        `INSERT INTO association_calendar_event_co_owners (id, event_id, association_id) VALUES (gen_random_uuid(), $1, $2)`,
        [ev.id, P]
      );
      await service.validateCalendarEvent(N, ev.id, 'v1', { isGlobalAdmin: false });
      await service.validateCalendarEvent(N, ev.id, 'v2', { isGlobalAdmin: false });
      expect(
        (await q(`SELECT status FROM association_calendar_events WHERE id = $1`, [ev.id]))[0].status
      ).toBe('validated');
      await run({
        eventId: ev.id,
        k2: `t${new Date('2026-10-26T17:00:00Z').getTime()}`,
        partner: P,
      });
    } finally {
      await q(`DELETE FROM association_calendar_events WHERE id = $1`, [ev.id]);
      await q(`DELETE FROM association_calendar_event_decisions WHERE governor_id IN ($1, $2)`, [
        G1,
        G2,
      ]);
      await q(`UPDATE spaces SET "bdeAssociationId" = NULL WHERE "bdeAssociationId" IN ($1, $2)`, [
        G1,
        G2,
      ]);
      await q(`DELETE FROM association_audiences WHERE "associationId" = $1`, [P]);
      await q(`DELETE FROM association_members WHERE "associationId" IN ($1, $2)`, [G1, G2]);
      await q(`DELETE FROM association_calendar_event_co_owners WHERE association_id = $1`, [P]);
      await q(`DELETE FROM associations WHERE id IN ($1, $2, $3)`, [G1, G2, P]);
    }
  }
  const moveStatus = async (eventId: string) =>
    (
      await q(`SELECT move_status FROM association_calendar_event_exceptions WHERE event_id = $1`, [
        eventId,
      ])
    )[0]?.move_status as string;

  /** An attendee of session `k2` whose reminder was already sent: a move that shows the session elsewhere must re-plan it. */
  const attendee = async (eventId: string, k2: string) =>
    q(
      `INSERT INTO event_participants ("eventId", "occurrenceKey", "userId", "reminderMinutes", "reminderSetAt", "reminderSentAt")
       VALUES ($1, $2, 'att', 60, now() - interval '30 days', now() - interval '1 day')`,
      [eventId, k2]
    );
  const reminderSent = async (eventId: string) =>
    (
      await q(
        `SELECT "reminderSentAt" IS NOT NULL AS sent FROM event_participants WHERE "eventId" = $1 AND "userId" = 'att'`,
        [eventId]
      )
    )[0]?.sent as boolean;

  it('a slice that disappears settles the moves still waiting: the remaining slices had all validated', async () => {
    await withTwoSlices(async ({ eventId, k2 }) => {
      await attendee(eventId, k2);
      await service.setCalendarOccurrence(
        N,
        eventId,
        k2,
        { scope: 'one', shiftMinutes: 60 },
        { isGlobalAdmin: true }
      );
      await service.decideCalendarOccurrenceMove(
        N,
        eventId,
        k2,
        'one',
        'validate',
        'v1',
        undefined,
        { isGlobalAdmin: false }
      );
      // G2 has not answered: the move waits.
      expect(await moveStatus(eventId)).toBe('pending');
      // The partner withdraws (the organiser's edit without it): G2's slice is gone, and G1's answer is all that is left.
      // The port is the co-organisation module's (not loaded in this schema): its `end` is a row delete, which is all
      // this case needs of it - the settling under test is the service's own, after the delete.
      (service as unknown as { coOrganisers: unknown }).coOrganisers = {
        check: async () => undefined,
        sync: async (
          req: { eventId: string },
          manager: { query: (s: string, p: unknown[]) => Promise<unknown> }
        ) => {
          await manager.query(
            `DELETE FROM association_calendar_event_co_owners WHERE event_id = $1`,
            [req.eventId]
          );
          return async () => undefined;
        },
      };
      await service.updateCalendarEvent(N, eventId, { coOwnerIds: [] } as never, {
        isGlobalAdmin: true,
        callerUserId: 'it-user',
      });
      expect(await moveStatus(eventId)).toBe('validated');
      // The move was applied by `settlePendingMoves`, outside any verdict: the session's reminder is re-planned.
      expect(await reminderSent(eventId)).toBe(false);
    });
  });

  it('a slice that REJECTS the event leaves a move the other slices validated: it applies', async () => {
    await withTwoSlices(async ({ eventId, k2 }) => {
      await attendee(eventId, k2);
      await service.setCalendarOccurrence(
        N,
        eventId,
        k2,
        { scope: 'one', shiftMinutes: 60 },
        { isGlobalAdmin: true }
      );
      await service.decideCalendarOccurrenceMove(
        N,
        eventId,
        k2,
        'one',
        'validate',
        'v1',
        undefined,
        { isGlobalAdmin: false }
      );
      expect(await moveStatus(eventId)).toBe('pending');
      await service.rejectCalendarEvent(N, eventId, 'v2', 'non', { isGlobalAdmin: false });
      expect(await moveStatus(eventId)).toBe('validated');
      expect(await reminderSent(eventId)).toBe(false);
    });
  });

  it('a slice that refused the event and VALIDATES it again does not see a move it never decided: it waits for its own answer', async () => {
    await withTwoSlices(async ({ eventId, k2 }) => {
      await attendee(eventId, k2);
      await service.setCalendarOccurrence(
        N,
        eventId,
        k2,
        { scope: 'one', shiftMinutes: 60 },
        { isGlobalAdmin: true }
      );
      await service.decideCalendarOccurrenceMove(
        N,
        eventId,
        k2,
        'one',
        'validate',
        'v1',
        undefined,
        {
          isGlobalAdmin: false,
        }
      );
      await service.rejectCalendarEvent(N, eventId, 'v2', 'non', { isGlobalAdmin: false });
      // Applied without it (the other slice had validated it).
      expect(await moveStatus(eventId)).toBe('validated');
      await q(`UPDATE event_participants SET "reminderSentAt" = now() WHERE "eventId" = $1`, [
        eventId,
      ]);
      await service.validateCalendarEvent(N, eventId, 'v2', { isGlobalAdmin: false });
      // The returning slice's validation of the EVENT is not an answer to the move: back to pending, session at its original time.
      expect(await moveStatus(eventId)).toBe('pending');
      expect(await reminderSent(eventId)).toBe(false);
      // Its own answer applies it.
      await service.decideCalendarOccurrenceMove(
        N,
        eventId,
        k2,
        'one',
        'validate',
        'v2',
        undefined,
        {
          isGlobalAdmin: false,
        }
      );
      expect(await moveStatus(eventId)).toBe('validated');
    });
  });

  it('a caller who governs no slice is refused 403 EVENT_VALIDATE_OR_ADMIN_REQUIRED, on the event and on a move', async () => {
    const ev = await create({ title: 'Theatre, a stranger answers' });
    await validate(ev.id);
    const k2 = `t${new Date('2026-10-26T17:00:00Z').getTime()}`;
    await service.setCalendarOccurrence(
      N,
      ev.id,
      k2,
      { scope: 'one', shiftMinutes: 60 },
      { isGlobalAdmin: true }
    );
    await expect(
      service.validateCalendarEvent(N, ev.id, 'stranger', { isGlobalAdmin: false })
    ).rejects.toMatchObject({ response: { code: 'EVENT_VALIDATE_OR_ADMIN_REQUIRED' } });
    await expect(
      service.decideCalendarOccurrenceMove(N, ev.id, k2, 'one', 'validate', 'stranger', undefined, {
        isGlobalAdmin: false,
      })
    ).rejects.toMatchObject({ response: { code: 'EVENT_VALIDATE_OR_ADMIN_REQUIRED' } });
    expect(
      await q(`SELECT move_status FROM association_calendar_event_exceptions WHERE event_id = $1`, [
        ev.id,
      ])
    ).toEqual([{ move_status: 'pending' }]);
  });

  it('a summary that disagrees with the decisions is corrected AND accused when a verdict finds nothing to do', async () => {
    const ev = await create({ title: 'Theatre, a stale summary' });
    await validate(ev.id);
    // What an older image leaves during migration 261: the status moved, the decisions did not.
    await q(`UPDATE association_calendar_events SET status = 'pending' WHERE id = $1`, [ev.id]);
    await service.validateCalendarEvent(N, ev.id, 'validator', { isGlobalAdmin: true });
    takeLogged(
      'error',
      /^\[EVENT_SLICE_SUMMARY_ANOMALY\] [0-9a-f]{8}: stored summary 'pending' disagrees with its decisions \('validated'\), corrected - .*$/
    );
    expect(
      (await q(`SELECT status FROM association_calendar_events WHERE id = $1`, [ev.id]))[0].status
    ).toBe('validated');
  });

  it('the delete of a governor and a validation on an event reaching its space never deadlock: one waits on the event-slices lock', async () => {
    const G = '00000000-0000-4000-8000-0000000b1002';
    await q(
      `INSERT INTO associations (id, name, slug, type, "createdBy") VALUES ($1, 'BDE G', 'bde-g', 'association', 'it')`,
      [G]
    );
    await q(
      `UPDATE spaces SET "bdeAssociationId" = $1 WHERE formation = 'ICM' AND campus = 'saint-etienne'`,
      [G]
    );
    const ev = await create({ title: 'Lock order' });
    let openHeld!: () => void;
    const held = new Promise<void>((resolve) => (openHeld = resolve));
    let openHold!: () => void;
    const hold = new Promise<void>((resolve) => (openHold = resolve));
    // The delete's order: the slices lock, THEN the association row, then what its release writes.
    const deleting = ds.transaction(async (manager) => {
      await lockEventSlices(manager);
      await manager.query(`SELECT id FROM associations WHERE id = $1 FOR UPDATE`, [G]);
      openHeld();
      await hold;
      await (
        service as unknown as {
          releaseDependents: (m: unknown, id: string, actor: string) => Promise<void>;
        }
      ).releaseDependents(manager, G, 'admin');
    });
    await held;
    const validating = service.validateCalendarEvent(N, ev.id, 'admin', { isGlobalAdmin: true });
    const waited = await untilWaiting({
      waiting: async () =>
        (
          await q(
            `SELECT count(*)::int AS n FROM pg_locks l
              WHERE NOT l.granted AND l.locktype = 'advisory'
                AND l.pid IN (SELECT pid FROM pg_stat_activity WHERE application_name = $1)`,
            [schema]
          )
        )[0].n as number,
      settled: settledFlag(validating),
      what: 'the validation',
      dump: () => q(ACTIVITY_DUMP_SQL),
    });
    expect(waited.outcome).toBe('waiting');
    openHold();
    // Neither is a deadlock victim (40P01): the delete finishes, then the validation decides the slice.
    await expect(deleting).resolves.toBeUndefined();
    await expect(validating).resolves.toBeDefined();
    takeLogged(
      'warn',
      new RegExp(
        `^\\[EVENT_SLICE\\] DELETE ${G}: \\d+ live event\\(s\\) re-asked of the platform admin's slice$`
      ),
      { min: 1, max: 1 }
    );
    takeLogged(
      'warn',
      new RegExp(
        `^\\[DEPENDENCY\\] DELETE ${G}: 0 child\\(ren\\) left without a parent, 1 space\\(s\\) without a governor, 0 label\\(s\\) cleared$`
      )
    );
    expect(
      (await q(`SELECT status FROM association_calendar_events WHERE id = $1`, [ev.id]))[0].status
    ).toBe('validated');
  });
});
