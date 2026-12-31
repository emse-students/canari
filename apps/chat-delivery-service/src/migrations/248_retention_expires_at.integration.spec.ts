/// <reference types="jest" />

/**
 * MIGRATIONS 248 + 249 AGAINST A REAL POSTGRESQL: the triggers that stamp "expiresAt" on the queued MLS
 * frames and the MLS commit log at the insert from the admin's retention setting, the backfill of the old
 * rows with the old constants, and the sweeps that read only "expiresAt"
 * (docs/wiki/decisions/retention-expiry-by-trigger.md).
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`: skipped without it, run by the `test-chat-delivery-integration`
 * job in `ci.yml`. Works in a throwaway schema with hand-written tables holding only the columns the
 * triggers and sweeps touch.
 *
 *   CHAT_DELIVERY_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 248_retention
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { Logger } from '@nestjs/common';
import { MessagingService } from '../services/messaging.service';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const TRIGGERS = readFileSync(join(__dirname, '248_retention_expires_at_triggers.sql'), 'utf8');
const BACKFILL = readFileSync(join(__dirname, '249_retention_expires_at_backfill.sql'), 'utf8');

const DAY = 86_400_000;
const T0 = '2026-01-01T00:00:00.000Z';
const plus = (iso: string, days: number): number => Date.parse(iso) + days * DAY;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

maybe('migrations 248 and 249: expiresAt is stamped by a trigger, against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_248_${Date.now()}`;
  let client: Client;

  const expiry = async (table: string, id: string): Promise<number | null> => {
    const r = await client.query(
      `SELECT (extract(epoch FROM "expiresAt") * 1000)::bigint AS e FROM ${table} WHERE id = $1`,
      [id]
    );
    return r.rows[0].e === null ? null : Number(r.rows[0].e);
  };
  const setDays = (queued: number, commits: number) =>
    client.query(
      `UPDATE platform_config SET retention_queued_message_days = $1, retention_commit_log_days = $2 WHERE id = 1`,
      [queued, commits]
    );

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await client.query(`SET TimeZone = 'UTC'`);
    // The REAL column types (baseline.sql): both "createdAt" are timestamp WITHOUT time zone.
    await client.query(
      `CREATE TABLE platform_config (id int PRIMARY KEY,
         retention_queued_message_days integer, retention_commit_log_days integer);
       INSERT INTO platform_config VALUES (1, 90, 365);
       CREATE TABLE queued_message (id uuid PRIMARY KEY, "createdAt" timestamp without time zone NOT NULL DEFAULT now());
       CREATE TABLE mls_commit_log (id uuid PRIMARY KEY, "groupId" uuid, "baseEpoch" int, "createdAt" timestamp without time zone NOT NULL DEFAULT now());
       INSERT INTO queued_message (id, "createdAt") VALUES ('${uuid(1)}', '${T0}');
       INSERT INTO mls_commit_log (id, "createdAt") VALUES ('${uuid(2)}', '${T0}')`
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

  it('migration 248 alone leaves the old rows NULL', async () => {
    expect(await expiry('queued_message', uuid(1))).toBeNull();
    expect(await expiry('mls_commit_log', uuid(2))).toBeNull();
  });

  it('an insert is stamped from the setting in force then, under a DST session zone; a later change moves no stored row', async () => {
    await client.query(`SET TimeZone = 'Europe/Paris'`);
    await setDays(120, 400);
    await client.query(
      `INSERT INTO queued_message (id, "createdAt") VALUES ('${uuid(11)}', '${T0}');
       INSERT INTO mls_commit_log (id, "createdAt") VALUES ('${uuid(12)}', '${T0}')`
    );
    await client.query(`SET TimeZone = 'UTC'`);
    expect(await expiry('queued_message', uuid(11))).toBe(plus(T0, 120));
    expect(await expiry('mls_commit_log', uuid(12))).toBe(plus(T0, 400));
    await setDays(3000, 3000);
    expect(await expiry('queued_message', uuid(11))).toBe(plus(T0, 120));
    expect(await expiry('mls_commit_log', uuid(12))).toBe(plus(T0, 400));
  });

  it('an insert with no usable setting FAILS and is not stored', async () => {
    await client.query(
      `UPDATE platform_config SET retention_queued_message_days = NULL WHERE id = 1`
    );
    await expect(
      client.query(`INSERT INTO queued_message (id) VALUES ('${uuid(21)}')`)
    ).rejects.toThrow(/retention_queued_message_days.*never expire/);
    await client.query(`DELETE FROM platform_config`);
    await expect(
      client.query(`INSERT INTO mls_commit_log (id) VALUES ('${uuid(22)}')`)
    ).rejects.toThrow(/retention_commit_log_days/);
    const n = await client.query(
      `SELECT (SELECT count(*) FROM queued_message WHERE id = '${uuid(21)}')
            + (SELECT count(*) FROM mls_commit_log WHERE id = '${uuid(22)}') AS n`
    );
    expect(Number(n.rows[0].n)).toBe(0);
    await client.query(`INSERT INTO platform_config VALUES (1, 90, 365)`);
  });

  it('migration 249 backfills with the OLD constants (never the setting), then NOT NULL; a replay is a no-op', async () => {
    await setDays(999, 999);
    await client.query(`SET TimeZone = 'Europe/Paris'`);
    await client.query(BACKFILL);
    await client.query(`SET TimeZone = 'UTC'`);
    expect(await expiry('queued_message', uuid(1))).toBe(plus(T0, 90));
    expect(await expiry('mls_commit_log', uuid(2))).toBe(plus(T0, 365));
    expect(await expiry('queued_message', uuid(11))).toBe(plus(T0, 120));
    const nulls = await client.query(
      `SELECT is_nullable FROM information_schema.columns
        WHERE table_schema = $1 AND column_name = 'expiresAt'`,
      [schema]
    );
    expect(nulls.rows.map((r) => r.is_nullable)).toEqual(['NO', 'NO']);
    await client.query(TRIGGERS);
    await client.query(BACKFILL);
    expect(await expiry('queued_message', uuid(1))).toBe(plus(T0, 90));
    await setDays(90, 365);
  });

  it('the commit-log sweep deletes by expiresAt ONLY (the per-group cap is not exercised here)', async () => {
    await client.query(`TRUNCATE mls_commit_log`);
    await client.query(
      `INSERT INTO mls_commit_log (id, "createdAt") VALUES ('${uuid(31)}', '2020-01-01'), ('${uuid(32)}', now())`
    );
    await client.query(
      `UPDATE mls_commit_log SET "expiresAt" = now() + interval '1 day' WHERE id = '${uuid(31)}'`
    );
    await client.query(
      `UPDATE mls_commit_log SET "expiresAt" = now() - interval '1 day' WHERE id = '${uuid(32)}'`
    );
    const service = Object.create(MessagingService.prototype) as {
      commitLogRepo: unknown;
      logger: Logger;
      pruneExpiredCommitLog: () => Promise<number>;
    };
    service.commitLogRepo = {
      query: async (sql: string, params?: unknown[]) => {
        const res = await client.query(sql, params);
        return [res.rows, res.rowCount ?? 0];
      },
    };
    service.logger = new Logger('test');
    // The cap statement joins dm_groups, which this schema does not hold: give it an empty one.
    await client.query(
      `CREATE TABLE IF NOT EXISTS dm_groups (id uuid PRIMARY KEY, "activeEpoch" int)`
    );
    expect(await service.pruneExpiredCommitLog()).toBe(1);
    expect((await client.query(`SELECT id FROM mls_commit_log`)).rows.map((r) => r.id)).toEqual([
      uuid(31),
    ]);
  });

  it('the queue sweep deletes frames by expiresAt ONLY', async () => {
    await client.query(`TRUNCATE queued_message`);
    await client.query(
      `INSERT INTO queued_message (id, "createdAt") VALUES ('${uuid(41)}', '2020-01-01'), ('${uuid(42)}', now())`
    );
    await client.query(
      `UPDATE queued_message SET "expiresAt" = now() + interval '1 day' WHERE id = '${uuid(41)}'`
    );
    await client.query(
      `UPDATE queued_message SET "expiresAt" = now() - interval '1 day' WHERE id = '${uuid(42)}'`
    );
    // `cleanupExpiredQueuedMessages` also trims receipts, last-message times and payloads, which are
    // proved by `queued-payload.integration.spec.ts`; the frame delete is the statement it opens with.
    const sql = readFileSync(join(__dirname, '..', 'app.controller.ts'), 'utf8').match(
      /DELETE FROM queued_message WHERE "expiresAt" < now\(\)/
    );
    expect(sql).not.toBeNull();
    const res = await client.query(`DELETE FROM queued_message WHERE "expiresAt" < now()`);
    expect(res.rowCount).toBe(1);
    expect((await client.query(`SELECT id FROM queued_message`)).rows.map((r) => r.id)).toEqual([
      uuid(41),
    ]);
  });
});
