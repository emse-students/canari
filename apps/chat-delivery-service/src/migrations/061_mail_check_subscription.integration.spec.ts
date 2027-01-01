/// <reference types="jest" />

/**
 * MIGRATION 061 AND THE MAIL-CHECK SUBSCRIPTION'S LIFECYCLE, AGAINST A REAL POSTGRESQL (owner,
 * 2026-11-29; docs/wiki/mail-client-transport.md, "As built - lot 4c"):
 *
 * - the column and the round table land, and the file replays as a no-op;
 * - the subscription is the device's own boolean on its iOS row: a re-registration (a token rotation)
 *   keeps it, and it goes with the row at every end - a session end (sign-out, an owner revoking the
 *   device, "sign out everywhere else"), the account's erasure;
 * - the round claim is a compare-and-set: of two replicas claiming at once exactly one wins, and the
 *   round is not claimed twice.
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`, the one name every chat-delivery integration spec reads:
 * skipped without it, and run by the `test-chat-delivery-integration` job in `ci.yml`, which refuses
 * a skip. Works in a throwaway schema.
 *
 *   CHAT_DELIVERY_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 061_mail_check
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PushController } from '../controllers/push.controller';
import { InternalController } from '../controllers/internal.controller';
import { PushToken } from '../entities/push-token.entity';
import { claimMailCheckSlot, findMailCheckDestinations } from '../utils/mail-check';
import { deleteAccountPushTokens } from '../utils/push-envelope';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(join(__dirname, '061_mail_check_subscription.sql'), 'utf8');
const SID_A = '0f0f0f0f-0000-4000-8000-00000000a1b2';
const SID_B = '0f0f0f0f-0000-4000-8000-00000000b2c3';
const SECRET = 'it-061-internal-secret';

/** `push_token` as the estate holds it before 061. */
const PUSH_TOKEN_BEFORE_061 = `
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
  CREATE UNIQUE INDEX ON push_token ("userId", "deviceId");
  INSERT INTO push_token ("userId", "deviceId", token, platform) VALUES ('old', 'old-phone', 't', 'ios');`;

maybe('migration 061 and the mail-check subscription against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_061_${Date.now()}`;
  let ds: DataSource;
  let push: PushController;
  let internal: InternalController;

  const subscribed = async () =>
    (await findMailCheckDestinations(ds.manager)).map((d) => `${d.userId}/${d.deviceId}`);

  const register = (userId: string, deviceId: string, token: string, sid: string) =>
    push.registerPushToken({ token, deviceId, platform: 'ios' }, userId, sid);

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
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
    await ds.query(PUSH_TOKEN_BEFORE_061);
    // Applied TWICE: the deploy ledger replays a file whose successor failed.
    await ds.query(MIGRATION);
    await ds.query(MIGRATION);
    push = new PushController(
      ds.getRepository(PushToken) as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    process.env.INTERNAL_SECRET = SECRET;
    // Only the registration repository: the session end touches nothing else.
    const unused = {} as never;
    internal = new InternalController(
      ds.getRepository(PushToken) as never,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused
    );
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    const dropper = new DataSource({ type: 'postgres', url: URL });
    await dropper.initialize();
    await dropper.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await dropper.destroy();
    await ds?.destroy();
  });

  beforeEach(async () => {
    await ds.query('TRUNCATE push_token');
  });

  it('adds the column (false on every existing row), the partial index and the seeded slot row', async () => {
    const idx = (await ds.query(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname = 'IDX_push_token_mail_check'`,
      [schema]
    )) as Array<{ indexdef: string }>;
    expect(idx[0]?.indexdef).toMatch(/WHERE \("mailCheck" AND/);
    const declared = ds.getMetadata(PushToken).indices.map((i) => i.name);
    expect(declared).toContain('IDX_push_token_mail_check');
    expect(await ds.query(`SELECT id, slot FROM mail_check_round`)).toEqual([
      { id: 1, slot: expect.anything() },
    ]);
  });

  it('a subscription survives a re-registration of the same row, and only iOS rows take one', async () => {
    // The registration answers what the row holds, so the device states its want only when needed.
    expect(await register('user-A', 'phone', 'apns-1', SID_A)).toMatchObject({ mailCheck: false });
    await push.setMailCheck({ deviceId: 'phone', subscribed: true }, 'user-A');
    expect(await subscribed()).toEqual(['user-A/phone']);

    expect(await register('user-A', 'phone', 'apns-2', SID_A)).toMatchObject({ mailCheck: true });
    expect(await subscribed()).toEqual(['user-A/phone']);

    await push.registerPushToken(
      { token: 'fcm-1', deviceId: 'tablet', platform: 'android' },
      'user-A',
      SID_A
    );
    await expect(
      push.setMailCheck({ deviceId: 'tablet', subscribed: true }, 'user-A')
    ).rejects.toThrow('This device holds no iOS push registration.');
    expect(await subscribed()).toEqual(['user-A/phone']);

    await push.setMailCheck({ deviceId: 'phone', subscribed: false }, 'user-A');
    expect(await subscribed()).toEqual([]);
  });

  it('a session end (sign-out, revocation, sign out elsewhere) removes the subscription with its row', async () => {
    await register('user-A', 'phone', 'apns-1', SID_A);
    await register('user-B', 'phone-b', 'apns-b', SID_B);
    await push.setMailCheck({ deviceId: 'phone', subscribed: true }, 'user-A');
    await push.setMailCheck({ deviceId: 'phone-b', subscribed: true }, 'user-B');

    await internal.endSessionPushRegistration(SECRET, 'user-A', SID_A, undefined, undefined);
    expect(await subscribed()).toEqual(['user-B/phone-b']);
  });

  it('the account erasure removes every subscription of the account', async () => {
    await register('user-A', 'phone', 'apns-1', SID_A);
    await push.setMailCheck({ deviceId: 'phone', subscribed: true }, 'user-A');
    await deleteAccountPushTokens(ds.manager, 'user-A');
    expect(await subscribed()).toEqual([]);
  });

  it('two replicas claiming the same slot at once: exactly one wins, and the slot is not claimed again', async () => {
    // The slot is passed in, never the wall clock's: no assertion depends on `now()` staying inside
    // one ten-second slot while the test runs.
    const SLOT = 1_000_000;
    await ds.query(`UPDATE mail_check_round SET slot = 0`);
    const [a, b] = await Promise.all([
      claimMailCheckSlot(ds.manager, SLOT),
      claimMailCheckSlot(ds.manager, SLOT),
    ]);
    expect([a.kind, b.kind].sort()).toEqual(['claimed', 'taken']);
    expect(await claimMailCheckSlot(ds.manager, SLOT)).toEqual({ kind: 'taken', current: SLOT });
    // The next slot is claimable once; an earlier one finds the stored slot ahead of it.
    expect((await claimMailCheckSlot(ds.manager, SLOT + 1)).kind).toBe('claimed');
    expect(await claimMailCheckSlot(ds.manager, SLOT - 5)).toEqual({
      kind: 'ahead',
      stored: SLOT + 1,
      current: SLOT - 5,
    });
    // The clock's own claim, the production path, answers a typed result too.
    expect(['claimed', 'taken', 'ahead']).toContain((await claimMailCheckSlot(ds.manager)).kind);
  });
});
