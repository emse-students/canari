/// <reference types="jest" />

/**
 * MIGRATIONS 268 + 269 AGAINST A REAL POSTGRESQL: the triggers that stamp "expiresAt" on the opening
 * reminders, the handled reports, the live cuts and the bookings (and blocks) from the admin's retention
 * settings, the backfill of the old rows, and the sweeps that read only "expiresAt"
 * (docs/wiki/decisions/retention-expiry-by-trigger.md, the second slice after 262).
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every social-service integration spec: skipped without it,
 * run (and counted, never skipped) by the `test-social-integration` job in `ci.yml`. Works in a
 * throwaway schema with hand-written tables holding only the columns the triggers and sweeps touch.
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 268_retention_expires_at_2
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { Logger } from '@nestjs/common';
import { FormReminderScheduler } from '../forms/forms-reminder.scheduler';
import { PURGE_STALE_OPENINGS_SQL } from '../openings/opening-reminders';
import { LivesService } from '../lives/lives.service';
import { BookingRetentionScheduler } from '../bookings/booking-retention.scheduler';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const TRIGGERS = readFileSync(join(__dirname, '268_retention_expires_at_triggers_2.sql'), 'utf8');
const BACKFILL = readFileSync(join(__dirname, '269_retention_expires_at_backfill_2.sql'), 'utf8');

const DAY = 86_400_000;
const T0 = '2026-01-01T00:00:00.000Z';
const plus = (iso: string, days: number): number => Date.parse(iso) + days * DAY;

maybe('migrations 268 and 269: expiresAt is stamped by a trigger, against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_267_${Date.now()}`;
  let client: Client;

  /** The TypeORM shape of a DELETE answer: `[rows, rowCount]`. */
  const typeormQuery = async (sql: string, params?: unknown[]): Promise<[unknown, number]> => {
    const res = await client.query(sql, params);
    return [res.rows, res.rowCount ?? 0];
  };

  /** The stamped instant in ms since the epoch (null when the column is NULL), read with no session zone. */
  const expiry = async (table: string, id: string): Promise<number | null> => {
    const key = table === 'live_cuts' ? '"liveId"' : 'id';
    const r = await client.query(
      `SELECT (extract(epoch FROM "expiresAt") * 1000)::bigint AS e FROM ${table} WHERE ${key} = $1`,
      [id]
    );
    return r.rows[0].e === null ? null : Number(r.rows[0].e);
  };

  const setDays = (reminder: number, report: number, cut: number, booking: number) =>
    client.query(
      `UPDATE platform_config SET retention_opening_reminder_days = $1, retention_handled_report_days = $2,
         retention_live_cut_days = $3, retention_booking_days = $4 WHERE id = 1`,
      [reminder, report, cut, booking]
    );

  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await client.query(`SET TimeZone = 'UTC'`);
    await client.query(
      `CREATE TABLE platform_config (id int PRIMARY KEY,
         retention_opening_reminder_days integer, retention_handled_report_days integer,
         retention_live_cut_days integer, retention_booking_days integer);
       INSERT INTO platform_config VALUES (1, 30, 90, 90, 365);
       CREATE TABLE opening_reminders (id uuid PRIMARY KEY, "opensAt" timestamptz NOT NULL,
         "notifiedOnOpen" boolean NOT NULL DEFAULT false);
       CREATE TABLE content_reports (id uuid PRIMARY KEY, status varchar(20) NOT NULL DEFAULT 'pending',
         "reviewedAt" timestamptz, "createdAt" timestamp NOT NULL DEFAULT now());
       CREATE TABLE live_cuts ("liveId" uuid PRIMARY KEY, "cutAt" timestamptz NOT NULL DEFAULT now());
       CREATE TABLE bookings (id uuid PRIMARY KEY, "endsAt" timestamptz NOT NULL);
       CREATE TABLE booking_blocks (id uuid PRIMARY KEY, "endsAt" timestamptz NOT NULL);`
    );
    // Rows that predate the triggers: what the backfill must stamp with the OLD constants.
    await client.query(
      `INSERT INTO opening_reminders (id, "opensAt") VALUES ('${uuid(1)}', '${T0}');
       INSERT INTO content_reports (id, status, "reviewedAt", "createdAt") VALUES
         ('${uuid(2)}', 'reviewed', '${T0}', '2025-12-01'),
         ('${uuid(3)}', 'dismissed', NULL, '2025-12-01'),
         ('${uuid(4)}', 'pending', NULL, '2025-12-01');
       INSERT INTO live_cuts ("liveId", "cutAt") VALUES ('${uuid(5)}', '${T0}');
       INSERT INTO bookings (id, "endsAt") VALUES ('${uuid(6)}', '${T0}');
       INSERT INTO booking_blocks (id, "endsAt") VALUES ('${uuid(7)}', '${T0}')`
    );
    await client.query(TRIGGERS);
  });

  afterAll(async () => {
    await client?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client?.end();
  });

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('migration 268 alone leaves the old rows NULL (the file reads and rewrites nothing)', async () => {
    expect(await expiry('opening_reminders', uuid(1))).toBeNull();
    expect(await expiry('bookings', uuid(6))).toBeNull();
  });

  it('a write is stamped from the setting in force at that write, on each clock, under a DST session zone', async () => {
    await client.query(`SET TimeZone = 'Europe/Paris'`);
    await setDays(20, 120, 100, 60);
    await client.query(
      `INSERT INTO opening_reminders (id, "opensAt") VALUES ('${uuid(11)}', '${T0}');
       INSERT INTO live_cuts ("liveId", "cutAt") VALUES ('${uuid(12)}', '${T0}');
       INSERT INTO bookings (id, "endsAt") VALUES ('${uuid(13)}', '${T0}');
       INSERT INTO booking_blocks (id, "endsAt") VALUES ('${uuid(14)}', '${T0}')`
    );
    expect(await expiry('opening_reminders', uuid(11))).toBe(plus(T0, 20));
    expect(await expiry('live_cuts', uuid(12))).toBe(plus(T0, 100));
    expect(await expiry('bookings', uuid(13))).toBe(plus(T0, 60));
    expect(await expiry('booking_blocks', uuid(14))).toBe(plus(T0, 60));
    await client.query(`SET TimeZone = 'UTC'`);
  });

  it('changing a setting later moves NO stored row', async () => {
    await setDays(20, 120, 100, 60);
    await client.query(`INSERT INTO live_cuts ("liveId", "cutAt") VALUES ('${uuid(21)}', '${T0}')`);
    await setDays(300, 3000, 3000, 3000);
    expect(await expiry('live_cuts', uuid(21))).toBe(plus(T0, 100));
    await client.query(`INSERT INTO live_cuts ("liveId", "cutAt") VALUES ('${uuid(22)}', '${T0}')`);
    expect(await expiry('live_cuts', uuid(22))).toBe(plus(T0, 3000));
  });

  it('a moved opening or slot re-stamps; an UPDATE that leaves the clock alone does not', async () => {
    await setDays(10, 90, 90, 30);
    await client.query(
      `INSERT INTO opening_reminders (id, "opensAt") VALUES ('${uuid(31)}', '${T0}')`
    );
    await client.query(`INSERT INTO bookings (id, "endsAt") VALUES ('${uuid(32)}', '${T0}')`);
    await setDays(50, 90, 90, 200);
    // The "Me prevenir" upsert sets opensAt every time; an UNCHANGED instant keeps the stamp.
    await client.query(
      `UPDATE opening_reminders SET "opensAt" = "opensAt", "notifiedOnOpen" = true WHERE id = '${uuid(31)}'`
    );
    await client.query(`UPDATE bookings SET "endsAt" = "endsAt" WHERE id = '${uuid(32)}'`);
    expect(await expiry('opening_reminders', uuid(31))).toBe(plus(T0, 10));
    expect(await expiry('bookings', uuid(32))).toBe(plus(T0, 30));
    // A moved clock is a new opening and a new slot: stamped with the setting now in force.
    const later = '2026-02-01T00:00:00.000Z';
    await client.query(
      `UPDATE opening_reminders SET "opensAt" = '${later}' WHERE id = '${uuid(31)}'`
    );
    await client.query(`UPDATE bookings SET "endsAt" = '${later}' WHERE id = '${uuid(32)}'`);
    expect(await expiry('opening_reminders', uuid(31))).toBe(plus(later, 50));
    expect(await expiry('bookings', uuid(32))).toBe(plus(later, 200));
  });

  it('a re-stamp NEVER shortens a row: a lowered setting then a moved clock keeps the older expiry', async () => {
    await setDays(100, 90, 90, 100);
    await client.query(
      `INSERT INTO opening_reminders (id, "opensAt") VALUES ('${uuid(61)}', '${T0}')`
    );
    await client.query(`INSERT INTO bookings (id, "endsAt") VALUES ('${uuid(62)}', '${T0}')`);
    await client.query(`INSERT INTO booking_blocks (id, "endsAt") VALUES ('${uuid(63)}', '${T0}')`);
    await setDays(5, 90, 90, 5);
    const later = '2026-01-11T00:00:00.000Z';
    await client.query(
      `UPDATE opening_reminders SET "opensAt" = '${later}' WHERE id = '${uuid(61)}'`
    );
    await client.query(`UPDATE bookings SET "endsAt" = '${later}' WHERE id = '${uuid(62)}'`);
    await client.query(`UPDATE booking_blocks SET "endsAt" = '${later}' WHERE id = '${uuid(63)}'`);
    // later + 5 days is BEFORE T0 + 100 days: the stored instant stays.
    expect(await expiry('opening_reminders', uuid(61))).toBe(plus(T0, 100));
    expect(await expiry('bookings', uuid(62))).toBe(plus(T0, 100));
    expect(await expiry('booking_blocks', uuid(63))).toBe(plus(T0, 100));
    await setDays(30, 90, 90, 365);
  });

  it('a report has NO expiry while pending; the FIRST status change out of pending stamps it from the handling', async () => {
    await setDays(30, 100, 90, 365);
    await client.query(`INSERT INTO content_reports (id) VALUES ('${uuid(41)}')`);
    expect(await expiry('content_reports', uuid(41))).toBeNull();

    await client.query(
      `UPDATE content_reports SET status = 'reviewed', "reviewedAt" = '${T0}' WHERE id = '${uuid(41)}'`
    );
    expect(await expiry('content_reports', uuid(41))).toBe(plus(T0, 100));

    // A changed decision (reviewed -> dismissed) is a new handling: reviewReport sets reviewedAt, and the
    // clock restarts from it with the setting now in force.
    await setDays(30, 500, 90, 365);
    const redecided = '2026-01-31T00:00:00.000Z';
    await client.query(
      `UPDATE content_reports SET status = 'dismissed', "reviewedAt" = '${redecided}' WHERE id = '${uuid(41)}'`
    );
    expect(await expiry('content_reports', uuid(41))).toBe(plus(redecided, 500));
    // The same decision written again with a new reviewedAt restarts it too (reviewedAt alone moved).
    const again = '2026-02-10T00:00:00.000Z';
    await client.query(
      `UPDATE content_reports SET "reviewedAt" = '${again}' WHERE id = '${uuid(41)}'`
    );
    expect(await expiry('content_reports', uuid(41))).toBe(plus(again, 500));
    // A lowered setting never SHORTENS an existing expiry, even on a re-decision.
    await setDays(30, 90, 90, 365);
    await client.query(
      `UPDATE content_reports SET status = 'reviewed', "reviewedAt" = '${T0}' WHERE id = '${uuid(41)}'`
    );
    expect(await expiry('content_reports', uuid(41))).toBe(plus(again, 500));
    // An unrelated column write moves nothing.
    await client.query(`UPDATE content_reports SET "createdAt" = now() WHERE id = '${uuid(41)}'`);
    expect(await expiry('content_reports', uuid(41))).toBe(plus(again, 500));
    await setDays(30, 500, 90, 365);

    // With no reviewedAt the instant of the change is the clock.
    await client.query(`INSERT INTO content_reports (id) VALUES ('${uuid(42)}')`);
    await client.query(`UPDATE content_reports SET status = 'reviewed' WHERE id = '${uuid(42)}'`);
    const stamped = (await expiry('content_reports', uuid(42)))!;
    expect(Math.abs(stamped - (Date.now() + 500 * DAY))).toBeLessThan(60_000);

    // The SAME status written again (reviewedAt still NULL) is no new decision: nothing re-stamps, even with
    // a raised setting (pins the IS DISTINCT FROM guard of the status trigger).
    await client.query(
      `INSERT INTO content_reports (id, status) VALUES ('${uuid(44)}', 'reviewed')`
    );
    const first = await expiry('content_reports', uuid(44));
    await setDays(30, 3000, 90, 365);
    await client.query(`UPDATE content_reports SET status = 'reviewed' WHERE id = '${uuid(44)}'`);
    expect(await expiry('content_reports', uuid(44))).toBe(first);
    await setDays(30, 500, 90, 365);

    // A report inserted already handled is stamped by the insert.
    await client.query(
      `INSERT INTO content_reports (id, status, "reviewedAt") VALUES ('${uuid(43)}', 'reviewed', '${T0}')`
    );
    expect(await expiry('content_reports', uuid(43))).toBe(plus(T0, 500));
    await setDays(30, 90, 90, 365);
  });

  it('a write with no usable setting FAILS and is not stored; a report handling fails whole', async () => {
    await client.query(`UPDATE platform_config SET retention_live_cut_days = NULL WHERE id = 1`);
    await expect(
      client.query(`INSERT INTO live_cuts ("liveId") VALUES ('${uuid(51)}')`)
    ).rejects.toThrow(/retention_live_cut_days.*never expire/);
    await client.query(
      `UPDATE platform_config SET retention_live_cut_days = 90, retention_handled_report_days = 0 WHERE id = 1`
    );
    await client.query(`INSERT INTO content_reports (id) VALUES ('${uuid(52)}')`);
    await expect(
      client.query(`UPDATE content_reports SET status = 'reviewed' WHERE id = '${uuid(52)}'`)
    ).rejects.toThrow(/retention_handled_report_days/);
    expect(
      (await client.query(`SELECT status FROM content_reports WHERE id = '${uuid(52)}'`)).rows[0]
        .status
    ).toBe('pending');

    await client.query(`DELETE FROM platform_config`);
    await expect(
      client.query(`INSERT INTO bookings (id, "endsAt") VALUES ('${uuid(53)}', now())`)
    ).rejects.toThrow(/retention_booking_days/);
    expect(
      Number(
        (await client.query(`SELECT count(*) AS n FROM live_cuts WHERE "liveId" = '${uuid(51)}'`))
          .rows[0].n
      )
    ).toBe(0);
    await client.query(`INSERT INTO platform_config VALUES (1, 30, 90, 90, 365)`);
    await client.query(`DELETE FROM content_reports WHERE id = '${uuid(52)}'`);
  });

  it('migration 269 backfills with the OLD constants (never the current setting), then NOT NULL; pending stays NULL; a replay is a no-op', async () => {
    await setDays(999, 999, 999, 999);
    // A booking ending across a 29 February: the old sweep read endsAt + a calendar year (366 days here).
    await client.query(`SET session_replication_role = replica`);
    await client.query(
      `INSERT INTO bookings (id, "endsAt") VALUES ('${uuid(81)}', '2027-06-01T00:00:00.000Z')`
    );
    await client.query(`SET session_replication_role = origin`);
    await client.query(`SET TimeZone = 'Europe/Paris'`);
    await client.query(BACKFILL);
    await client.query(`SET TimeZone = 'UTC'`);

    expect(await expiry('opening_reminders', uuid(1))).toBe(plus(T0, 30));
    expect(await expiry('content_reports', uuid(2))).toBe(plus(T0, 90));
    expect(await expiry('content_reports', uuid(3))).toBe(plus('2025-12-01T00:00:00.000Z', 90));
    expect(await expiry('content_reports', uuid(4))).toBeNull();
    expect(await expiry('live_cuts', uuid(5))).toBe(plus(T0, 90));
    expect(await expiry('bookings', uuid(6))).toBe(plus(T0, 365));
    expect(await expiry('booking_blocks', uuid(7))).toBe(plus(T0, 365));
    expect(await expiry('bookings', uuid(81))).toBe(Date.parse('2028-06-01T00:00:00.000Z'));
    // A row the trigger stamped before the backfill keeps its own stamp.
    expect(await expiry('live_cuts', uuid(12))).toBe(plus(T0, 100));

    const nulls = await client.query(
      `SELECT table_name, is_nullable FROM information_schema.columns
        WHERE table_schema = $1 AND column_name = 'expiresAt' ORDER BY table_name`,
      [schema]
    );
    expect(nulls.rows.map((r) => `${r.table_name}:${r.is_nullable}`)).toEqual([
      'booking_blocks:NO',
      'bookings:NO',
      'content_reports:YES',
      'live_cuts:NO',
      'opening_reminders:NO',
    ]);

    await client.query(TRIGGERS);
    await client.query(BACKFILL);
    expect(await expiry('opening_reminders', uuid(1))).toBe(plus(T0, 30));
    await setDays(30, 90, 90, 365);
  });

  it('the opening sweep deletes by expiresAt ONLY, and counts told and never-told apart', async () => {
    await client.query(`TRUNCATE opening_reminders`);
    await client.query(
      `INSERT INTO opening_reminders (id, "opensAt", "notifiedOnOpen") VALUES
         ('${uuid(61)}', '2020-01-01', true), ('${uuid(62)}', '2020-01-01', false), ('${uuid(63)}', now(), true)`
    );
    await client.query(
      `UPDATE opening_reminders SET "expiresAt" = now() + interval '1 day' WHERE id = '${uuid(61)}'`
    );
    await client.query(
      `UPDATE opening_reminders SET "expiresAt" = now() - interval '1 day' WHERE id <> '${uuid(61)}'`
    );
    const purged = await client.query(PURGE_STALE_OPENINGS_SQL);
    expect(purged.rows).toEqual([{ told: 1, untold: 1 }]);
    expect((await client.query(`SELECT id FROM opening_reminders`)).rows.map((r) => r.id)).toEqual([
      uuid(61),
    ]);
  });

  it('the report sweep deletes handled rows past expiresAt, and NEVER a pending one', async () => {
    await client.query(`TRUNCATE content_reports`);
    await client.query(
      `INSERT INTO content_reports (id, status) VALUES ('${uuid(71)}', 'pending'), ('${uuid(72)}', 'pending')`
    );
    await client.query(`UPDATE content_reports SET status = 'reviewed' WHERE id = '${uuid(72)}'`);
    await client.query(`UPDATE content_reports SET "expiresAt" = now() - interval '1 day'`);
    const scheduler = Object.create(FormReminderScheduler.prototype) as {
      reminderRepo: unknown;
      logger: Logger;
      purgeResolvedContentReports: () => Promise<void>;
    };
    scheduler.reminderRepo = {
      manager: {
        query: async (sql: string, params?: unknown[]) => {
          const res = await client.query(sql, params);
          return [res.rows, res.rowCount ?? 0];
        },
      },
    };
    scheduler.logger = new Logger('test');
    await scheduler.purgeResolvedContentReports();
    expect((await client.query(`SELECT id FROM content_reports`)).rows.map((r) => r.id)).toEqual([
      uuid(71),
    ]);
  });

  it('the cut sweep deletes by expiresAt ONLY', async () => {
    await client.query(`TRUNCATE live_cuts`);
    await client.query(
      `INSERT INTO live_cuts ("liveId", "cutAt") VALUES ('${uuid(81)}', '2020-01-01'), ('${uuid(82)}', now())`
    );
    await client.query(
      `UPDATE live_cuts SET "expiresAt" = now() + interval '1 day' WHERE "liveId" = '${uuid(81)}'`
    );
    await client.query(
      `UPDATE live_cuts SET "expiresAt" = now() - interval '1 day' WHERE "liveId" = '${uuid(82)}'`
    );
    const lives = Object.create(LivesService.prototype) as {
      db: unknown;
      logger: Logger;
      pruneCuts: () => Promise<number>;
    };
    lives.db = { query: typeormQuery };
    lives.logger = new Logger('test');
    expect(await lives.pruneCuts()).toBe(1);
    expect(
      (await client.query(`SELECT "liveId" FROM live_cuts`)).rows.map((r) => r.liveId)
    ).toEqual([uuid(81)]);
  });

  it('the booking sweep deletes bookings and blocks by expiresAt ONLY', async () => {
    await client.query(`TRUNCATE bookings, booking_blocks`);
    await client.query(
      `INSERT INTO bookings (id, "endsAt") VALUES ('${uuid(91)}', '2020-01-01'), ('${uuid(92)}', now());
       INSERT INTO booking_blocks (id, "endsAt") VALUES ('${uuid(93)}', '2020-01-01'), ('${uuid(94)}', now())`
    );
    await client.query(
      `UPDATE bookings SET "expiresAt" = now() + interval '1 day' WHERE id = '${uuid(91)}'`
    );
    await client.query(
      `UPDATE bookings SET "expiresAt" = now() - interval '1 day' WHERE id = '${uuid(92)}'`
    );
    await client.query(
      `UPDATE booking_blocks SET "expiresAt" = now() + interval '1 day' WHERE id = '${uuid(93)}'`
    );
    await client.query(
      `UPDATE booking_blocks SET "expiresAt" = now() - interval '1 day' WHERE id = '${uuid(94)}'`
    );
    const sweeper = Object.create(BookingRetentionScheduler.prototype) as {
      files: unknown;
      deleteOlderThanMaxAge: (table: string, now: Date) => Promise<number>;
    };
    sweeper.files = {
      query: async (sql: string, params?: unknown[]) => (await client.query(sql, params)).rows,
    };
    expect(await sweeper.deleteOlderThanMaxAge('bookings', new Date())).toBe(1);
    expect(await sweeper.deleteOlderThanMaxAge('booking_blocks', new Date())).toBe(1);
    expect((await client.query(`SELECT id FROM bookings`)).rows.map((r) => r.id)).toEqual([
      uuid(91),
    ]);
    expect((await client.query(`SELECT id FROM booking_blocks`)).rows.map((r) => r.id)).toEqual([
      uuid(93),
    ]);
  });
});
