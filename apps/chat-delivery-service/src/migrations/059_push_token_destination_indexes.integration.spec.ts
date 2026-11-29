/// <reference types="jest" />

/**
 * MIGRATION 059 AND THE ONE-OWNER RULE, AGAINST A REAL POSTGRESQL: the two indexes land (and replay
 * as a no-op) under the names the entity declares, and two accounts registering ONE install's token
 * and PushKit token leave only the second one's rows - through `POST /mls/push/register` and through
 * `POST /mls/push/refresh-token` - while the second account's other devices stay. A mock restates
 * the SQL; here it runs.
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`, the one name every chat-delivery integration spec reads:
 * skipped without it, and run by the `test-chat-delivery-integration` job in `ci.yml`, which refuses
 * a skip. Works in a throwaway schema.
 *
 *   CHAT_DELIVERY_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 059_push_token
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PushController } from '../controllers/push.controller';
import { PushToken } from '../entities/push-token.entity';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(join(__dirname, '059_push_token_destination_indexes.sql'), 'utf8');
const SID = '0f0f0f0f-0000-4000-8000-00000000a1b2';

/** `push_token` as the estate holds it before 059 (037's session column included). */
const PUSH_TOKEN_BEFORE_059 = `
  CREATE TABLE push_token (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "userId" varchar(255) NOT NULL,
    "deviceId" varchar NOT NULL,
    token varchar NOT NULL,
    platform varchar(10) NOT NULL,
    "pushSecret" varchar(64),
    "voipToken" varchar(255),
    locale varchar(5),
    "sessionId" uuid,
    "wakeCapable" boolean NOT NULL DEFAULT false,
    "wakeVersion" integer NOT NULL DEFAULT 0,
    "groupCallVersion" integer NOT NULL DEFAULT 0,
    "lastPushSentAt" timestamptz,
    "lastPushFetchedAt" timestamptz,
    "createdAt" timestamp NOT NULL DEFAULT now(),
    "updatedAt" timestamp NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX ON push_token ("userId", "deviceId");`;

maybe('migration 059 and the one-owner rule against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_059_${Date.now()}`;
  let ds: DataSource;
  let controller: PushController;

  const rows = async () =>
    (await ds.query(
      `SELECT "userId", "deviceId", token, "voipToken" FROM push_token ORDER BY "userId", "deviceId"`
    )) as Array<{ userId: string; deviceId: string; token: string; voipToken: string | null }>;

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    const admin = new DataSource({ type: 'postgres', url: URL });
    await admin.initialize();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.destroy();
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [PushToken],
      synchronize: false,
      installExtensions: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    await ds.query(PUSH_TOKEN_BEFORE_059);
    // Applied TWICE: the deploy ledger replays a file whose successor failed.
    await ds.query(MIGRATION);
    await ds.query(MIGRATION);
    // Only the repositories the two doors touch; the envelope sweep reads `push_envelope`, absent
    // here, and a failure there is logged and never blocks the registration.
    controller = new PushController(
      ds.getRepository(PushToken) as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    jest
      .spyOn(controller as never, 'verifyPushSecretAuth' as never)
      .mockResolvedValue(undefined as never);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    const admin = new DataSource({ type: 'postgres', url: URL });
    await admin.initialize();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.destroy();
    await ds?.destroy();
  });

  beforeEach(async () => {
    await ds.query('TRUNCATE push_token');
  });

  it('creates both indexes under the names the entity declares, the second partial', async () => {
    const found = (await ds.query(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = 'push_token'`,
      [schema]
    )) as Array<{ indexname: string; indexdef: string }>;
    const byName = Object.fromEntries(found.map((r) => [r.indexname, r.indexdef]));
    expect(byName['IDX_push_token_token']).toBeDefined();
    expect(byName['IDX_push_token_voip_token']).toMatch(/WHERE \("voipToken" IS NOT NULL\)/);
    const declared = ds.getMetadata(PushToken).indices.map((i) => i.name);
    expect(declared).toEqual(
      expect.arrayContaining(['IDX_push_token_token', 'IDX_push_token_voip_token'])
    );
  });

  it('register: A then B on the same token and voipToken leaves only B, and B keeps its other device', async () => {
    const install = { token: 'apns-1', platform: 'ios', voipToken: 'voip-1' };
    await controller.registerPushToken({ ...install, deviceId: 'A-phone' }, 'user-A', SID);
    await controller.registerPushToken(
      { token: 'fcm-B', platform: 'android', deviceId: 'B-tablet' },
      'user-B',
      SID
    );
    await controller.registerPushToken({ ...install, deviceId: 'B-phone' }, 'user-B', SID);

    expect(await rows()).toEqual([
      { userId: 'user-B', deviceId: 'B-phone', token: 'apns-1', voipToken: 'voip-1' },
      { userId: 'user-B', deviceId: 'B-tablet', token: 'fcm-B', voipToken: null },
    ]);
  });

  it('register: a shared VoIP token under a token that differs still evicts the other account', async () => {
    await controller.registerPushToken(
      { token: 'apns-old', platform: 'ios', voipToken: 'voip-1', deviceId: 'A-phone' },
      'user-A',
      SID
    );
    await controller.registerPushToken(
      { token: 'apns-new', platform: 'ios', voipToken: 'voip-1', deviceId: 'B-phone' },
      'user-B',
      SID
    );
    expect((await rows()).map((r) => r.userId)).toEqual(['user-B']);
  });

  it('refresh-token: B rotating onto the other accounts VoIP token or token removes it, and keeps its own other device', async () => {
    await controller.registerPushToken(
      { token: 'apns-A', platform: 'ios', voipToken: 'voip-1', deviceId: 'A-phone' },
      'user-A',
      SID
    );
    await controller.registerPushToken(
      { token: 'apns-B', platform: 'ios', deviceId: 'B-phone' },
      'user-B',
      SID
    );
    await controller.registerPushToken(
      { token: 'fcm-B', platform: 'android', deviceId: 'B-tablet' },
      'user-B',
      SID
    );

    await controller.refreshPushTokenViaSecret('PushSecret x', {
      userId: 'user-B',
      deviceId: 'B-phone',
      voipToken: 'voip-1',
    });

    expect(await rows()).toEqual([
      { userId: 'user-B', deviceId: 'B-phone', token: 'apns-B', voipToken: 'voip-1' },
      { userId: 'user-B', deviceId: 'B-tablet', token: 'fcm-B', voipToken: null },
    ]);

    await controller.registerPushToken(
      { token: 'apns-C', platform: 'ios', deviceId: 'C-phone' },
      'user-C',
      SID
    );
    await controller.refreshPushTokenViaSecret('PushSecret x', {
      userId: 'user-B',
      deviceId: 'B-phone',
      token: 'apns-C',
    });
    expect((await rows()).map((r) => `${r.userId}/${r.deviceId}`)).toEqual([
      'user-B/B-phone',
      'user-B/B-tablet',
    ]);
  });

  it('two accounts claiming the same install at once never deadlock, and one owner remains', async () => {
    const install = { token: 'apns-1', platform: 'ios', voipToken: 'voip-1' };
    await controller.registerPushToken({ ...install, deviceId: 'A-phone' }, 'user-A', SID);
    await controller.registerPushToken(
      { token: 'apns-B0', platform: 'ios', deviceId: 'B-phone' },
      'user-B',
      SID
    );
    for (let i = 0; i < 10; i++) {
      await Promise.all([
        controller.registerPushToken({ ...install, deviceId: 'A-phone' }, 'user-A', SID),
        controller.refreshPushTokenViaSecret('PushSecret x', {
          userId: 'user-B',
          deviceId: 'B-phone',
          voipToken: 'voip-1',
        }),
      ]);
    }
    const left = await rows();
    expect(new Set(left.map((r) => r.userId)).size).toBe(1);
  });
});
