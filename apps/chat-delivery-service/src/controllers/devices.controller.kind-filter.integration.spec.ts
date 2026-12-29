/// <reference types="jest" />

/**
 * CONCURRENT CLAIMS OF ONE DEVICE UNDER THE KIND FILTER, AGAINST A REAL POSTGRESQL.
 *
 * Deep review of the filter's first version: it locked a BATCH of 50 rows (`LIMIT 50 ... FOR UPDATE
 * SKIP LOCKED`) and deleted one, so a second claimer of the same device found the whole batch locked
 * and saw an empty pool - it was served the static row with a false "pool EMPTY". `registerDevice`
 * re-creates N pending memberships at once, so N adders claim one device at the same time. The claim
 * now READS the servable ids without a lock and locks ONE row at a time, taking the next when one is
 * held. Here a second session holds the first servable row's lock for certain, and overlapping claims
 * must still each get a DISTINCT servable one-time row (never the static row, never a held-back one).
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`, like every chat-delivery integration spec.
 */
import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { KeyPackage } from '../entities/key-package.entity';
import { OneTimeKeyPackage } from '../entities/one-time-key-package.entity';
import { GroupMember } from '../entities/group-member.entity';
import { Group } from '../entities/group.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { PushToken } from '../entities/push-token.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { DevicesController } from './devices.controller';
import type { MessagingService } from '../services/messaging.service';
import { CURRENT, CURRENT_FALLBACK, LEGACY } from '../testing/key-package-fixtures';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe('the kind filter claims one servable row at a time (PostgreSQL)', () => {
  jest.setTimeout(60_000);
  const schema = `kind_filter_it_${Date.now()}`;
  let admin: Client;
  let ds: DataSource;
  let controller: DevicesController;
  let previous: string | undefined;

  const connect = async () => {
    const client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`SET search_path TO ${schema}`);
    return client;
  };

  /** Inserts a device with a current static row and the given one-time rows (oldest expiry first). */
  const seed = async (deviceId: string, rows: Array<{ id: string; keyPackage: string }>) => {
    await ds.query(
      `INSERT INTO key_package (id, "userId", "deviceId", "keyPackage", "createdAt")
       VALUES ($1, 'u1', $2, $3, now())`,
      [randomUUID(), deviceId, CURRENT_FALLBACK]
    );
    for (const [i, r] of rows.entries()) {
      await ds.query(
        `INSERT INTO one_time_key_package (id, "userId", "deviceId", "keyPackage", "createdAt", "notAfter")
         VALUES ($1, 'u1', $2, $3, now() + ($4 || ' seconds')::interval, now() + interval '30 days')`,
        [r.id, deviceId, r.keyPackage, String(i)]
      );
    }
  };
  const remaining = async (deviceId: string): Promise<string[]> =>
    (
      (await ds.query(
        `SELECT id FROM one_time_key_package WHERE "deviceId" = $1 ORDER BY "createdAt"`,
        [deviceId]
      )) as Array<{ id: string }>
    ).map((r) => r.id);

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    previous = process.env.KEY_PACKAGE_KIND_FILTER;
    process.env.KEY_PACKAGE_KIND_FILTER = 'true';
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [
        KeyPackage,
        OneTimeKeyPackage,
        GroupMember,
        Group,
        DeviceGroupMembership,
        PushToken,
        RevokedDevice,
      ],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    await ds.synchronize();
    controller = new DevicesController(
      ds.getRepository(KeyPackage),
      ds.getRepository(OneTimeKeyPackage),
      ds.getRepository(GroupMember),
      ds.getRepository(DeviceGroupMembership),
      ds.getRepository(PushToken),
      ds.getRepository(RevokedDevice),
      ds,
      {} as unknown as MessagingService,
      { record: async () => undefined } as never
    );
  });

  afterAll(async () => {
    if (previous === undefined) delete process.env.KEY_PACKAGE_KIND_FILTER;
    else process.env.KEY_PACKAGE_KIND_FILTER = previous;
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
    await ds?.destroy();
    jest.restoreAllMocks();
  });

  it('claims past a row a concurrent claimer holds, and never serves the static row', async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    // The first row is held back (legacy); the next two are servable; the fourth too.
    await seed('d-held', [
      { id: ids[0], keyPackage: LEGACY },
      { id: ids[1], keyPackage: CURRENT },
      { id: ids[2], keyPackage: CURRENT },
      { id: ids[3], keyPackage: CURRENT },
    ]);
    const holder = await connect();
    try {
      await holder.query('BEGIN');
      // A concurrent claimer already holds the FIRST servable row's lock.
      await holder.query(`SELECT id FROM one_time_key_package WHERE id = $1 FOR UPDATE`, [ids[1]]);

      const [a, b] = await Promise.all([
        controller.getDeviceKeyPackage('u1', 'd-held'),
        controller.getDeviceKeyPackage('u1', 'd-held'),
      ]);

      // Both got a one-time package (not the static row), and they are distinct rows.
      expect(a.keyPackage).toBe(CURRENT);
      expect(b.keyPackage).toBe(CURRENT);
      const left = await remaining('d-held');
      expect(left).toContain(ids[0]); // the held-back row is untouched
      expect(left).toContain(ids[1]); // the held row is the other claimer's
      expect(left.filter((id) => id === ids[2] || id === ids[3])).toHaveLength(0);
    } finally {
      await holder.query('ROLLBACK');
      await holder.end();
    }
  });

  it('N overlapping claims of one device get N distinct servable rows', async () => {
    const rows = Array.from({ length: 5 }, () => ({ id: randomUUID(), keyPackage: CURRENT }));
    await seed('d-many', rows);

    const answers = await Promise.all(
      Array.from({ length: 5 }, () => controller.getDeviceKeyPackage('u1', 'd-many'))
    );

    expect(answers.every((x) => x.keyPackage === CURRENT)).toBe(true);
    expect(await remaining('d-many')).toHaveLength(0);
  });
});
