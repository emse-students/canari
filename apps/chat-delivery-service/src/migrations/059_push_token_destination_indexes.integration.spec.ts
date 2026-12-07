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
import { ForbiddenException, Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { settledFlag } from '../testing/lockWait';
import { untilBlockedBehind } from '../testing/lockBehind';
import { PushController } from '../controllers/push.controller';
import { PushToken } from '../entities/push-token.entity';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(join(__dirname, '059_push_token_destination_indexes.sql'), 'utf8');
/**
 * The migrations after 059 that shape `push_token`, applied after it: the two doors write through
 * the CURRENT `PushToken` entity, so the table must hold every column the entity names (061's
 * `mailCheck`). A later migration adding a `push_token` column is appended here.
 */
const LATER_PUSH_TOKEN_MIGRATIONS = ['061_mail_check_subscription.sql'].map((file) =>
  readFileSync(join(__dirname, file), 'utf8')
);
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
  let admin: Client;

  const rows = async () =>
    (await ds.query(
      `SELECT "userId", "deviceId", token, "voipToken" FROM push_token ORDER BY "userId", "deviceId"`
    )) as Array<{ userId: string; deviceId: string; token: string; voipToken: string | null }>;

  /** A second session on the same schema: a transaction held open between two statements. */
  const connect = async () => {
    const client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`SET search_path TO ${schema}`);
    return client;
  };

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    const creator = new DataSource({ type: 'postgres', url: URL });
    await creator.initialize();
    await creator.query(`CREATE SCHEMA ${schema}`);
    await creator.destroy();
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [PushToken],
      synchronize: false,
      installExtensions: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    admin = await connect();
    await ds.query(PUSH_TOKEN_BEFORE_059);
    // Applied TWICE: the deploy ledger replays a file whose successor failed.
    await ds.query(MIGRATION);
    await ds.query(MIGRATION);
    for (const later of LATER_PUSH_TOKEN_MIGRATIONS) await ds.query(later);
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
    await admin?.end();
    const dropper = new DataSource({ type: 'postgres', url: URL });
    await dropper.initialize();
    await dropper.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await dropper.destroy();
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

  it('register: a rotated deviceId retires the same users old row naming the same token, and only that', async () => {
    await controller.registerPushToken(
      { token: 'apns-1', platform: 'ios', voipToken: 'voip-1', deviceId: 'A-old-install' },
      'user-A',
      SID
    );
    await controller.registerPushToken(
      { token: 'fcm-A2', platform: 'android', deviceId: 'A-tablet' },
      'user-A',
      SID
    );
    await controller.registerPushToken(
      { token: 'apns-1', platform: 'ios', voipToken: 'voip-1', deviceId: 'A-new-install' },
      'user-A',
      SID
    );
    expect(await rows()).toEqual([
      { userId: 'user-A', deviceId: 'A-new-install', token: 'apns-1', voipToken: 'voip-1' },
      { userId: 'user-A', deviceId: 'A-tablet', token: 'fcm-A2', voipToken: null },
    ]);
  });

  it('refresh-token: a token rotated onto one the same user holds under another deviceId retires that row', async () => {
    await controller.registerPushToken(
      { token: 'apns-old', platform: 'ios', deviceId: 'A-old-install' },
      'user-A',
      SID
    );
    await controller.registerPushToken(
      { token: 'apns-new', platform: 'ios', deviceId: 'A-new-install' },
      'user-A',
      SID
    );
    await controller.refreshPushTokenViaSecret('PushSecret x', {
      userId: 'user-A',
      deviceId: 'A-new-install',
      token: 'apns-old',
    });
    expect(await rows()).toEqual([
      { userId: 'user-A', deviceId: 'A-new-install', token: 'apns-old', voipToken: null },
    ]);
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

  it('a refresh whose own row was evicted meanwhile evicts nothing, is refused, and leaves the new owner', async () => {
    await controller.registerPushToken(
      { token: 'apns-A', platform: 'ios', voipToken: 'voip-1', deviceId: 'A-phone' },
      'user-A',
      SID
    );
    // B registers the install and commits - A's row is gone - and only THEN does A's refresh, which
    // authenticated against the row before it vanished (the check is stubbed), reach its lock.
    await controller.registerPushToken(
      { token: 'apns-A', platform: 'ios', voipToken: 'voip-1', deviceId: 'B-phone' },
      'user-B',
      SID
    );
    await expect(
      controller.refreshPushTokenViaSecret('PushSecret x', {
        userId: 'user-A',
        deviceId: 'A-phone',
        voipToken: 'voip-1',
      })
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect((await rows()).map((r) => `${r.userId}/${r.deviceId}`)).toEqual(['user-B/B-phone']);
  });

  /**
   * NO CROSSING, PROVED BY CONSTRUCTION. B's refresh is run through the controller and PARKED right
   * after its lock statement: a test-only trigger makes B's UPDATE wait for an advisory lock this
   * test holds. A's registration is then started and observed WAITING. The advisory lock is released
   * last. With the lock-first order, A queues behind B's row locks and both finish, one owner left;
   * with the OLD order (write first, evict after) A upserts its own row, then waits on B's row, while
   * B - released - waits on A's row: a cycle, and PostgreSQL aborts one of the two (`deadlock detected`).
   */
  it('a claim that arrives while another is parked after its locks WAITS and both finish: no crossing, one owner', async () => {
    await controller.registerPushToken(
      { token: 'apns-1', platform: 'ios', voipToken: 'voip-1', deviceId: 'A-phone' },
      'user-A',
      SID
    );
    // B's row holds the SAME token as A's: the state a shared install is in before either claims it
    // (inserted directly - a registration would evict A at once). Each row is then the other's
    // eviction target, which is what makes a wrong lock order a cycle.
    await ds.query(
      `INSERT INTO push_token ("userId", "deviceId", token, platform) VALUES ('user-B', 'B-phone', 'apns-1', 'ios')`
    );
    const [{ key }] = (await ds.query(`SELECT hashtext('${schema}')::int AS key`)) as Array<{
      key: number;
    }>;
    // Parks B after its UPDATE has locked and changed its row (and only B), until the advisory lock is free. A's upsert fires it too, and passes.
    await ds.query(`
      CREATE FUNCTION it_park() RETURNS trigger AS $$
      BEGIN
        IF NEW."userId" = 'user-B' THEN PERFORM pg_advisory_xact_lock(${key}); END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql;
      CREATE TRIGGER it_park AFTER UPDATE ON push_token
        FOR EACH ROW EXECUTE FUNCTION it_park();`);
    const holder = await connect();
    let b: Promise<unknown> | undefined;
    let a: Promise<unknown> | undefined;
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT pg_advisory_xact_lock(${key})`);

      b = controller.refreshPushTokenViaSecret('PushSecret x', {
        userId: 'user-B',
        deviceId: 'B-phone',
        voipToken: 'voip-1',
      });
      await untilBlockedBehind(admin, holder, {
        what: 'B refresh parked after its lock statement',
        settled: settledFlag(b),
      });

      a = controller.registerPushToken(
        { token: 'apns-1', platform: 'ios', voipToken: 'voip-1', deviceId: 'A-phone' },
        'user-A',
        SID
      );
      await untilBlockedBehind(admin, holder, {
        what: 'A registration waiting on B',
        atLeast: 2,
        settled: settledFlag(a),
      });

      await holder.query('COMMIT');
    } finally {
      await holder.end();
    }
    // Neither is aborted: B (released first) takes the VoIP token and removes A's row; A's claim then
    // resumes, registers afresh and removes B's.
    await expect(Promise.all([b, a])).resolves.toBeDefined();
    expect((await rows()).map((r) => `${r.userId}/${r.deviceId}`)).toEqual(['user-A/A-phone']);
  });
});
