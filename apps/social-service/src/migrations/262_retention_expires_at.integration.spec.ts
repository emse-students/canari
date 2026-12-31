/// <reference types="jest" />

/**
 * MIGRATIONS 262 + 263 AGAINST A REAL POSTGRESQL: the trigger that stamps "expiresAt" at the insert from
 * the admin's retention setting, the backfill of the old rows, and the sweeps that read only "expiresAt"
 * (docs/wiki/decisions/retention-expiry-by-trigger.md).
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every social-service integration spec: skipped without it,
 * run (and counted, never skipped) by the `test-social-integration` job in `ci.yml`. Works in a
 * throwaway schema with hand-written tables holding only the columns the triggers and sweeps touch.
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 262_retention_expires_at
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { Logger } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { ChannelRetentionScheduler } from '../channels/channel-retention.scheduler';
import type { ChannelMessage } from '../channels/entities/channel-message.entity';
import { FormReminderScheduler } from '../forms/forms-reminder.scheduler';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const TRIGGERS = readFileSync(join(__dirname, '262_retention_expires_at_triggers.sql'), 'utf8');
const BACKFILL = readFileSync(join(__dirname, '263_retention_expires_at_backfill.sql'), 'utf8');

const DAY = 86_400_000;
const CREATED = '2026-01-01T00:00:00.000Z';
/** `createdAt` plus `days`, as the ISO string Postgres returns a timestamptz as in a Date. */
const plus = (iso: string, days: number): number => Date.parse(iso) + days * DAY;

maybe('migrations 262 and 263: expiresAt is stamped by a trigger, against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_262_${Date.now()}`;
  let client: Client;

  /** The TypeORM shape of a DELETE answer: `[rows, rowCount]`. */
  const typeormQuery = async (sql: string, params?: unknown[]): Promise<[unknown, number]> => {
    const res = await client.query(sql, params);
    return [res.rows, res.rowCount ?? 0];
  };

  /** The stamped instant in ms since the epoch, read without any session time zone. */
  const expiry = async (table: string, id: string): Promise<number> =>
    Number(
      (
        await client.query(
          `SELECT (extract(epoch FROM "expiresAt") * 1000)::bigint AS e FROM ${table} WHERE id = $1`,
          [id]
        )
      ).rows[0].e
    );

  const setDays = (channel: number, tomb: number, notif: number) =>
    client.query(
      `UPDATE platform_config SET retention_channel_message_days = $1,
         retention_channel_tombstone_days = $2, retention_notification_days = $3 WHERE id = 1`,
      [channel, tomb, notif]
    );

  const insertMessage = async (id: string, createdAt = CREATED, pinned = false) =>
    client.query(`INSERT INTO channel_messages (id, "createdAt", pinned) VALUES ($1, $2, $3)`, [
      id,
      createdAt,
      pinned,
    ]);
  const insertNotification = (id: string, createdAt = CREATED) =>
    client.query(`INSERT INTO post_notifications (id, "createdAt") VALUES ($1, $2)`, [
      id,
      createdAt,
    ]);

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await client.query(`SET TimeZone = 'UTC'`);
    await client.query(
      `CREATE TABLE platform_config (id int PRIMARY KEY,
         retention_channel_message_days integer, retention_channel_tombstone_days integer,
         retention_notification_days integer);
       INSERT INTO platform_config VALUES (1, 365, 30, 90);
       -- The REAL column types (baseline.sql): "createdAt" is timestamp WITHOUT time zone on the salon
       -- messages and the notifications, "deletedAt" is timestamptz on the tombstones.
       CREATE TABLE channel_messages (id text PRIMARY KEY,
         "createdAt" timestamp without time zone NOT NULL DEFAULT now(), pinned boolean NOT NULL DEFAULT false);
       CREATE TABLE channel_message_client_tombstones (id text PRIMARY KEY,
         "deletedAt" timestamptz NOT NULL DEFAULT now());
       CREATE TABLE post_notifications (id text PRIMARY KEY,
         "createdAt" timestamp without time zone NOT NULL DEFAULT now());`
    );
    // Rows that predate the triggers: what the backfill must stamp with the OLD constants.
    await client.query(
      `INSERT INTO channel_messages (id, "createdAt") VALUES ('legacy-msg', '${CREATED}');
       INSERT INTO channel_message_client_tombstones (id, "deletedAt") VALUES ('legacy-tomb', '${CREATED}');
       INSERT INTO post_notifications (id, "createdAt") VALUES ('legacy-notif', '${CREATED}')`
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

  it('migration 262 alone leaves the old rows NULL (the file reads and rewrites nothing)', async () => {
    const row = await client.query(
      `SELECT "expiresAt" FROM channel_messages WHERE id = 'legacy-msg'`
    );
    expect(row.rows[0].expiresAt).toBeNull();
  });

  it('an insert is stamped from the setting in force at that insert, per table', async () => {
    // Under a session zone with a DST change inside the 400 days: the stamp must be the UTC instant.
    await client.query(`SET TimeZone = 'Europe/Paris'`);
    await setDays(400, 20, 60);
    await insertMessage('m-400');
    await client.query(
      `INSERT INTO channel_message_client_tombstones (id, "deletedAt") VALUES ('t-20', '${CREATED}')`
    );
    await insertNotification('n-60');

    expect(await expiry('channel_messages', 'm-400')).toBe(plus(CREATED, 400));
    expect(await expiry('channel_message_client_tombstones', 't-20')).toBe(plus(CREATED, 20));
    expect(await expiry('post_notifications', 'n-60')).toBe(plus(CREATED, 60));
    await client.query(`SET TimeZone = 'UTC'`);
  });

  it('changing the setting later moves NO stored row: a lowered or raised duration is for new rows', async () => {
    await setDays(400, 20, 60);
    await insertMessage('m-before');
    await insertNotification('n-before');
    const before = await expiry('channel_messages', 'm-before');
    const beforeN = await expiry('post_notifications', 'n-before');

    await setDays(3000, 1, 3650);
    expect(await expiry('channel_messages', 'm-before')).toBe(before);
    expect(await expiry('post_notifications', 'n-before')).toBe(beforeN);

    await insertMessage('m-after');
    await insertNotification('n-after');
    expect(await expiry('channel_messages', 'm-after')).toBe(plus(CREATED, 3000));
    expect(await expiry('post_notifications', 'n-after')).toBe(plus(CREATED, 3650));
    expect(before).toBe(plus(CREATED, 400));
  });

  it('a row inserted with no usable setting FAILS the insert and is not stored', async () => {
    await setDays(365, 30, 90);
    await client.query(
      `UPDATE platform_config SET retention_notification_days = NULL WHERE id = 1`
    );
    await expect(insertNotification('n-null')).rejects.toThrow(
      /retention_notification_days.*never expire/
    );
    await client.query(
      `UPDATE platform_config SET retention_channel_message_days = 0 WHERE id = 1`
    );
    await expect(insertMessage('m-zero')).rejects.toThrow(/retention_channel_message_days/);

    await client.query(`DELETE FROM platform_config`);
    await expect(
      client.query(`INSERT INTO channel_message_client_tombstones (id) VALUES ('t-norow')`)
    ).rejects.toThrow(/retention_channel_tombstone_days/);

    const stored = await client.query(
      `SELECT (SELECT count(*) FROM post_notifications WHERE id = 'n-null')
            + (SELECT count(*) FROM channel_messages WHERE id = 'm-zero')
            + (SELECT count(*) FROM channel_message_client_tombstones WHERE id = 't-norow') AS n`
    );
    expect(Number(stored.rows[0].n)).toBe(0);
    await client.query(`INSERT INTO platform_config VALUES (1, 365, 30, 90)`);
  });

  it('migration 263 backfills with the OLD constants (never the current setting), then NOT NULL; a replay is a no-op', async () => {
    await setDays(999, 999, 999);
    // The deploy's psql session zone must shift nothing: createdAt is a UTC wall clock.
    await client.query(`SET TimeZone = 'Europe/Paris'`);
    await client.query(BACKFILL);
    await client.query(`SET TimeZone = 'UTC'`);

    expect(await expiry('channel_messages', 'legacy-msg')).toBe(plus(CREATED, 365));
    expect(await expiry('channel_message_client_tombstones', 'legacy-tomb')).toBe(
      plus(CREATED, 30)
    );
    expect(await expiry('post_notifications', 'legacy-notif')).toBe(plus(CREATED, 90));
    // A row the trigger stamped before the backfill keeps its own stamp.
    expect(await expiry('channel_messages', 'm-400')).toBe(plus(CREATED, 400));

    const nulls = await client.query(
      `SELECT is_nullable FROM information_schema.columns
        WHERE table_schema = $1 AND column_name = 'expiresAt'`,
      [schema]
    );
    expect(nulls.rows.map((r) => r.is_nullable)).toEqual(['NO', 'NO', 'NO']);

    await client.query(TRIGGERS);
    await client.query(BACKFILL);
    expect(await expiry('channel_messages', 'legacy-msg')).toBe(plus(CREATED, 365));
    await setDays(365, 30, 90);
  });

  it('the salon sweep deletes by expiresAt ONLY: an old createdAt with a future expiry stays, pinned stays', async () => {
    await client.query(`TRUNCATE channel_messages`);
    await insertMessage('old-but-extended', '2020-01-01T00:00:00.000Z');
    await insertMessage('fresh-but-expired');
    await insertMessage('pinned-and-expired', CREATED, true);
    await client.query(
      `UPDATE channel_messages SET "expiresAt" = now() + interval '1 day' WHERE id = 'old-but-extended'`
    );
    await client.query(
      `UPDATE channel_messages SET "expiresAt" = now() - interval '1 day' WHERE id <> 'old-but-extended'`
    );

    const scheduler = new ChannelRetentionScheduler({
      manager: { query: typeormQuery },
    } as unknown as Repository<ChannelMessage>);
    expect(await scheduler.purgeOnce()).toBe(1);

    const left = await client.query(`SELECT id FROM channel_messages ORDER BY id`);
    expect(left.rows.map((r) => r.id)).toEqual(['old-but-extended', 'pinned-and-expired']);
  });

  it('the tombstone sweep deletes by expiresAt at the instant it is handed', async () => {
    await client.query(`TRUNCATE channel_message_client_tombstones`);
    await client.query(
      `INSERT INTO channel_message_client_tombstones (id, "deletedAt") VALUES ('a', '2020-01-01'), ('b', '2026-06-01')`
    );
    await client.query(
      `UPDATE channel_message_client_tombstones SET "expiresAt" = '2026-06-10' WHERE id = 'a'`
    );
    await client.query(
      `UPDATE channel_message_client_tombstones SET "expiresAt" = '2026-07-10' WHERE id = 'b'`
    );

    const scheduler = new ChannelRetentionScheduler({
      manager: { query: typeormQuery },
    } as unknown as Repository<ChannelMessage>);
    expect(await scheduler.purgeTombstonesOnce(new Date('2026-06-20T00:00:00.000Z'))).toBe(1);
    const left = await client.query(`SELECT id FROM channel_message_client_tombstones`);
    expect(left.rows.map((r) => r.id)).toEqual(['b']);
  });

  it('the notification sweep deletes by expiresAt ONLY', async () => {
    await client.query(`TRUNCATE post_notifications`);
    await insertNotification('old-but-extended', '2020-01-01T00:00:00.000Z');
    await insertNotification('fresh-but-expired', new Date().toISOString());
    await client.query(
      `UPDATE post_notifications SET "expiresAt" = now() + interval '1 day' WHERE id = 'old-but-extended'`
    );
    await client.query(
      `UPDATE post_notifications SET "expiresAt" = now() - interval '1 day' WHERE id = 'fresh-but-expired'`
    );

    const scheduler = Object.create(FormReminderScheduler.prototype) as {
      reminderRepo: unknown;
      logger: Logger;
      purgeOldPostNotifications: () => Promise<void>;
    };
    scheduler.reminderRepo = {
      manager: {
        query: async (sql: string) => {
          const res = await client.query(sql);
          return [res.rows, res.rowCount ?? 0];
        },
      },
    };
    scheduler.logger = new Logger('test');
    await scheduler.purgeOldPostNotifications();

    const left = await client.query(`SELECT id FROM post_notifications`);
    expect(left.rows.map((r) => r.id)).toEqual(['old-but-extended']);
  });
});
