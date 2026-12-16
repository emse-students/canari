/// <reference types="jest" />

/**
 * MIGRATION 065 AND THE WAKE COUNTERS BY APP VERSION BAND AND NOTIFICATION STATE, AGAINST A REAL
 * POSTGRESQL (owner, 2026-12-16; backlog G6): the table lands and replays as a no-op; a `woken` send
 * and a `wake_fetch` answer of the SAME device land under identical dimensions (major.minor of
 * `key_package."deviceAppVersion"`, `notificationState`), so one GROUP BY gives the unfetched rate
 * per band; a device with no key_package row or no stated state is `unknown`; counts add up and
 * concurrent flushes lose none.
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`, like every chat-delivery integration spec.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { KeyPackage } from '../entities/key-package.entity';
import { PushToken } from '../entities/push-token.entity';
import { PushDeliveryTally, recordPushDeliveries } from '../utils/push-delivery-records';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;
const MIGRATION = readFileSync(join(__dirname, '065_push_wake_daily.sql'), 'utf8');

maybe('migration 065 (push wake counters by version and state) against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `push_wake_it_${Date.now()}`;
  const options = { extra: { options: `-c search_path=${schema}` } };
  let admin: Client;
  let ds: DataSource;
  const logger = new Logger('push-wake-it');
  let warn: jest.SpyInstance;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

  const device = async (
    userId: string,
    deviceId: string,
    version: string | null,
    state: string | null
  ) =>
    q(
      `INSERT INTO key_package ("userId", "deviceId", "keyPackage", "deviceAppVersion", "notificationState")
       VALUES ($1, $2, 'kp', $3, $4)`,
      [userId, deviceId, version, state]
    );
  const wake = (kind: string, userId: string, deviceId: string, outcomes: string[]) => {
    const tally = new PushDeliveryTally(kind === 'wake_fetch' ? 'wake_fetch' : 'message');
    for (const o of outcomes) {
      if (o === 'woken') {
        tally.attempted({
          id: '00000000-0000-4000-8000-000000000001',
          platform: 'android',
          userId,
          deviceId,
        });
        tally.accepted({
          id: '00000000-0000-4000-8000-000000000001',
          platform: 'android',
          userId,
          deviceId,
        });
        tally.woken(
          { id: '00000000-0000-4000-8000-000000000001', platform: 'android', userId, deviceId },
          'message/visible'
        );
      } else {
        tally.wakeFetched('android', o as 'served' | 'gone', 'message/visible', {
          userId,
          deviceId,
        });
      }
    }
    return tally;
  };
  const rows = async () =>
    (
      (await q(
        `SELECT kind, outcome, app_version AS v, notification_state AS s, count::int AS n
           FROM push_wake_daily ORDER BY 1, 2, 3, 4`
      )) as Array<{ kind: string; outcome: string; v: string; s: string; n: number }>
    ).map((r) => `${r.kind}/${r.outcome}/${r.v}/${r.s}=${r.n}`);

  beforeAll(async () => {
    for (const level of ['log', 'debug', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [PushToken, KeyPackage],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      ...options,
    });
    await ds.initialize();
    await ds.synchronize();
    // Applied TWICE: the deploy ledger replays a file whose successor failed.
    await q(MIGRATION);
    await q(MIGRATION);
    // The earlier table, which the batch still writes to (migration 054's shape).
    await q(`CREATE TABLE IF NOT EXISTS push_delivery_daily (
      "day" date NOT NULL, "kind" varchar(16) NOT NULL, "platform" varchar(16) NOT NULL,
      "outcome" varchar(16) NOT NULL, "code" varchar(96) NOT NULL DEFAULT '',
      "count" bigint NOT NULL DEFAULT 0,
      PRIMARY KEY ("day", "kind", "platform", "outcome", "code"))`);
  }, 60_000);

  afterAll(async () => {
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
    jest.restoreAllMocks();
  }, 60_000);

  beforeEach(async () => {
    warn.mockClear();
    await q('DELETE FROM push_wake_daily');
    await q('DELETE FROM push_delivery_daily');
    await q('DELETE FROM key_package');
  });

  it('answers the unfetched rate per version band and state with one GROUP BY', async () => {
    await device('u1', 'old', '1.6.12', 'off');
    await device('u2', 'new', '1.11.0', 'on');
    await device('u3', 'new2', '1.11.0-alpha.4', 'on');
    // Old device: 2 wakes, none fetched. New devices: 3 wakes, 2 served, 1 gone.
    await recordPushDeliveries(
      ds.manager,
      wake('message', 'u1', 'old', ['woken', 'woken']),
      logger,
      't'
    );
    await recordPushDeliveries(
      ds.manager,
      wake('message', 'u2', 'new', ['woken', 'woken']),
      logger,
      't'
    );
    await recordPushDeliveries(ds.manager, wake('message', 'u3', 'new2', ['woken']), logger, 't');
    await recordPushDeliveries(
      ds.manager,
      wake('wake_fetch', 'u2', 'new', ['served', 'served']),
      logger,
      't'
    );
    await recordPushDeliveries(ds.manager, wake('wake_fetch', 'u3', 'new2', ['gone']), logger, 't');

    expect(await rows()).toEqual([
      'message/woken/1.11/on=3',
      'message/woken/1.6/off=2',
      'wake_fetch/gone/1.11/on=1',
      'wake_fetch/served/1.11/on=2',
    ]);

    const byBand = (await q(`
      SELECT app_version, notification_state,
             SUM(count) FILTER (WHERE outcome = 'woken')::int AS woken,
             SUM(count) FILTER (WHERE outcome IN ('served','served_again','gone'))::int AS answered
        FROM push_wake_daily WHERE code = 'message/visible'
       GROUP BY 1, 2 ORDER BY 1, 2`)) as Array<{
      app_version: string;
      woken: number;
      answered: number | null;
    }>;
    expect(byBand.map((r) => `${r.app_version}:${r.woken ?? 0}:${r.answered ?? 0}`)).toEqual([
      '1.11:3:3',
      '1.6:2:0',
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('counts a device with no key_package row, no state or an unreadable version as unknown', async () => {
    await device('u1', 'nostate', '1.10.2', null);
    await device('u2', 'junk', 'dev', 'on');
    await recordPushDeliveries(
      ds.manager,
      wake('message', 'u1', 'nostate', ['woken']),
      logger,
      't'
    );
    await recordPushDeliveries(ds.manager, wake('message', 'u2', 'junk', ['woken']), logger, 't');
    await recordPushDeliveries(
      ds.manager,
      wake('wake_fetch', 'ghost', 'gone-dev', ['gone']),
      logger,
      't'
    );

    expect(await rows()).toEqual([
      'message/woken/1.10/unknown=1',
      'message/woken/unknown/on=1',
      'wake_fetch/gone/unknown/unknown=1',
    ]);
  });

  it('loses no count when many batches flush at once', async () => {
    await device('u1', 'a', '1.9.1', 'on');
    await device('u2', 'b', '1.9.3', 'on');
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        recordPushDeliveries(
          ds.manager,
          wake('message', i % 2 ? 'u1' : 'u2', i % 2 ? 'a' : 'b', ['woken']),
          logger,
          `t${i}`
        )
      )
    );
    expect(await rows()).toEqual(['message/woken/1.9/on=20']);
    expect(warn).not.toHaveBeenCalled();
  });
});
