/**
 * RECURRING CALENDAR EVENTS AGAINST A REAL POSTGRESQL - migrations 071, 078, 132 and 246 applied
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
    await q(migration('246_calendar_event_recurrence.sql'));
    await q(migration('246_calendar_event_recurrence.sql'));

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
    jest.spyOn(service, 'announceEventReopened').mockResolvedValue(undefined as never);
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
    const moved = (await mine()).find((e) => e.occurrenceKey === key('2026-11-02T17:00:00Z'));
    expect(moved).toMatchObject({
      startsAt: '2026-11-03T17:30:00.000Z',
      title: 'Theatre (salle B)',
      originalStartsAt: '2026-11-02T17:00:00.000Z',
      occurrenceChanged: true,
    });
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
});
