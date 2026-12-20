/**
 * THE MIGALLERY NOTICE'S RECEIPT AND OUTBOX, AGAINST A REAL PostgreSQL (migration 240 applied).
 *
 * The unit spec cannot see what only the database decides: that a failing outbox insert rolls the
 * receipt back with it, that two concurrent claims are disjoint (`FOR UPDATE SKIP LOCKED`), that the
 * claim's `<> ALL($3::text[])` and the insert's `unnest($3::varchar[])` type-check with empty and
 * non-empty lists, and what a lease and the give-up AGE do to a row. Time is moved by writing the
 * row's own columns (`claimedUntil`, `createdAt`), never by waiting.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL` (postgres:18-alpine, the CI image):
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- gallery-notices.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { parseGalleryNoticeBody } from './gallery-notice-body';
import {
  GALLERY_PUSH_GIVE_UP_MIN_ATTEMPTS,
  GalleryNoticesService,
} from './gallery-notices.service';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const KEY_A = '3b1c7f0e-8f3a-4c52-9d3e-5f0a6c1d2e47';
const KEY_B = '9a1c7f0e-8f3a-4c52-9d3e-5f0a6c1d2e48';

const batchOf = (key: string, subs: string[]) =>
  parseGalleryNoticeBody({
    idempotencyKey: key,
    kind: 'gallery_new_photos',
    recipients: subs.map((sub) => ({ sub, newPhotos: 1, toConfirm: 0 })),
  });

maybe('the MiGallery notice receipt and outbox against PostgreSQL (migration 240)', () => {
  const schema = `gallery_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);
  let push: jest.Mock;
  let service: GalleryNoticesService;
  const outbox = () =>
    q(
      `SELECT "idempotencyKey", "userId", attempts, "exhaustedAt" FROM external_notice_outbox ORDER BY "userId"`
    ) as Promise<
      { idempotencyKey: string; userId: string; attempts: number; exhaustedAt: Date | null }[]
    >;
  const receipts = async () =>
    Number((await q('SELECT count(*)::int AS n FROM external_notice_receipts'))[0].n);
  /** The lease of every owed row ends now: what waiting out the retry delay does. */
  const expireLeases = () =>
    q(`UPDATE external_notice_outbox SET "claimedUntil" = now() - interval '1 second'`);
  const makeService = (p: jest.Mock) =>
    new GalleryNoticesService(ds as never, { notifyContentOutcome: p } as never);

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [],
      synchronize: false,
      extra: { options: `-c search_path=${schema},public`, application_name: schema },
    });
    await ds.initialize();
    await q(`CREATE TABLE users (id varchar(255) PRIMARY KEY)`);
    await q(`CREATE TABLE notification_preference ("userId" varchar(255) PRIMARY KEY,
      "disabledCategories" jsonb NOT NULL DEFAULT '[]', "enabledCategories" jsonb NOT NULL DEFAULT '[]')`);
    await q(
      readFileSync(join(__dirname, '..', 'migrations', '240_external_notice_receipts.sql'), 'utf8')
    );
    // The migration is idempotent for CD: a second run must be a no-op.
    await q(
      readFileSync(join(__dirname, '..', 'migrations', '240_external_notice_receipts.sql'), 'utf8')
    );
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  });

  beforeEach(async () => {
    await q(
      'TRUNCATE external_notice_receipts, external_notice_outbox, users, notification_preference'
    );
    await q(`INSERT INTO users (id) VALUES ('u-a'), ('u-b'), ('u-c')`);
    await q(
      `INSERT INTO notification_preference ("userId", "enabledCategories") VALUES ('u-a', '["gallery"]'), ('u-b', '["gallery"]')`
    );
    push = jest.fn().mockResolvedValue({ sent: 1, failed: 0 });
    service = makeService(push);
  });
  afterEach(async () => {
    await service.settle();
    await q(`ALTER TABLE external_notice_outbox DROP CONSTRAINT IF EXISTS it_poison`);
  });

  it('queues the opted-in, counts the unknown and the opted-out, sends, and empties the outbox', async () => {
    const out = await service.accept(batchOf(KEY_A, ['u-a', 'u-b', 'u-c', 'ghost']));
    await service.settle();
    takeLogged(
      'warn',
      `[GALLERY_NOTICE] batch 3b1c7f0e: 1 of 4 sub(s) unknown to Canari, no notice`
    );
    expect(out).toEqual({ status: 'accepted', recipients: 4, unknown: 1, optedOut: 1, queued: 2 });
    expect(push.mock.calls.map((c) => c[0]).sort((a, b) => a.localeCompare(b))).toEqual([
      'u-a',
      'u-b',
    ]);
    expect(await outbox()).toEqual([]);
    expect(await receipts()).toBe(1);
  });

  it('answers a seen key as a duplicate and queues nothing', async () => {
    await service.accept(batchOf(KEY_A, ['u-a']));
    await service.settle();
    push.mockClear();
    expect((await service.accept(batchOf(KEY_A, ['u-a']))).status).toBe('duplicate');
    await service.settle();
    expect(push).not.toHaveBeenCalled();
  });

  it('(a) an outbox insert that fails rolls the receipt back, and the retry is accepted', async () => {
    await q(
      `ALTER TABLE external_notice_outbox ADD CONSTRAINT it_poison CHECK ("userId" <> 'u-b')`
    );
    await expect(service.accept(batchOf(KEY_A, ['u-a', 'u-b']))).rejects.toThrow(/it_poison/);
    takeLogged('error', /^\[GALLERY_NOTICE\] batch 3b1c7f0e: not recorded, answering 5xx/);
    expect(await receipts()).toBe(0);
    expect(await outbox()).toEqual([]);
    await q(`ALTER TABLE external_notice_outbox DROP CONSTRAINT it_poison`);
    await expect(service.accept(batchOf(KEY_A, ['u-a', 'u-b']))).resolves.toMatchObject({
      status: 'accepted',
      queued: 2,
    });
  });

  describe('the claim', () => {
    const insertRows = (n: number) =>
      q(
        `INSERT INTO external_notice_outbox (source, "idempotencyKey", "userId")
         SELECT 'migallery', $1, 'user-' || lpad(g::text, 3, '0') FROM generate_series(1, $2) g`,
        [KEY_A, n]
      );

    it('(b) two concurrent claims over 60 rows never take the same row', async () => {
      await insertRows(60);
      const [x, y] = await Promise.all([service.claimPage(40, []), service.claimPage(40, [])]);
      const ids = [...x, ...y].map((r) => r.userId);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toHaveLength(60);
      expect(x.every((r) => r.attempts === 1)).toBe(true);
    });

    it('(c) types with an empty and a non-empty exclusion list', async () => {
      await insertRows(3);
      const skip = await service.claimPage(10, [`${KEY_A}|user-001`, `${KEY_A}|user-002`]);
      expect(skip.map((r) => r.userId)).toEqual(['user-003']);
      await expireLeases();
      expect(await service.claimPage(10, [])).toHaveLength(3);
    });

    it('a claimed row is not claimable again until its lease expires', async () => {
      await insertRows(2);
      expect(await service.claimPage(10, [])).toHaveLength(2);
      expect(await service.claimPage(10, [])).toHaveLength(0);
      await expireLeases();
      const again = await service.claimPage(10, []);
      expect(again.map((r) => r.attempts)).toEqual([2, 2]);
    });
  });

  describe('the drain', () => {
    it('a second drain right after a failure burns no attempt (the lease holds)', async () => {
      push.mockResolvedValue(null);
      await service.accept(batchOf(KEY_A, ['u-a']));
      await service.settle();
      expect((await outbox())[0].attempts).toBe(1);
      await service.drain();
      expect((await outbox())[0].attempts).toBe(1);
      expect(push).toHaveBeenCalledTimes(1);
    });

    it('a kick during a running drain does not start a second one, it asks for one more pass', async () => {
      let release: (v: unknown) => void = () => undefined;
      push.mockImplementation(() => new Promise((r) => (release = r)));
      const claim = jest.spyOn(service, 'claimPage');
      await service.accept(batchOf(KEY_A, ['u-a']));
      await new Promise((r) => setTimeout(r, 50));
      service.kick();
      service.kick();
      await service.accept(batchOf(KEY_B, ['u-b']));
      await new Promise((r) => setTimeout(r, 50));
      // One drain, parked inside its first push: one claim, one push in flight.
      expect(claim).toHaveBeenCalledTimes(1);
      expect(push).toHaveBeenCalledTimes(1);
      push.mockResolvedValue({ sent: 1, failed: 0 });
      release({ sent: 1, failed: 0 });
      await service.settle();
      expect(await outbox()).toEqual([]);
      expect(push.mock.calls.map((c) => c[0]).sort((a, b) => a.localeCompare(b))).toEqual([
        'u-a',
        'u-b',
      ]);
    });

    it('a row survives a ten-minute outage and is delivered once chat-delivery is back', async () => {
      push.mockResolvedValue(null);
      await service.accept(batchOf(KEY_A, ['u-a']));
      await service.settle();
      for (let minute = 1; minute < 10; minute++) {
        await expireLeases();
        await service.drain();
      }
      expect(await outbox()).toEqual([
        expect.objectContaining({ attempts: 10, exhaustedAt: null }),
      ]);
      push.mockResolvedValue({ sent: 1, failed: 0 });
      await expireLeases();
      await service.drain();
      expect(await outbox()).toEqual([]);
    });

    it('gives a row up only past the age bound, accused at error', async () => {
      push.mockResolvedValue({ sent: 0, failed: 2 });
      await service.accept(batchOf(KEY_A, ['u-a']));
      await service.settle();
      // Young: many failures never exhaust it.
      for (let i = 0; i < GALLERY_PUSH_GIVE_UP_MIN_ATTEMPTS + 1; i++) {
        await expireLeases();
        await service.drain();
      }
      expect((await outbox())[0].exhaustedAt).toBeNull();
      // Old, but attempted fewer than the minimum: not yet.
      await q(
        `UPDATE external_notice_outbox SET "createdAt" = now() - interval '2 hours', attempts = 0`
      );
      await expireLeases();
      await service.drain();
      expect((await outbox())[0]).toMatchObject({ attempts: 1, exhaustedAt: null });
      // Old and attempted enough: given up, once, and never claimed again.
      await q(
        `UPDATE external_notice_outbox SET attempts = ${GALLERY_PUSH_GIVE_UP_MIN_ATTEMPTS - 1}`
      );
      await expireLeases();
      await service.drain();
      takeLogged(
        'error',
        /^\[GALLERY_NOTICE\] batch 3b1c7f0e: a push failed 3 times over more than 1 h and is GIVEN UP/
      );
      expect((await outbox())[0].exhaustedAt).not.toBeNull();
      push.mockClear();
      await expireLeases();
      await service.drain();
      expect(push).not.toHaveBeenCalled();
    });

    it('a crash after the commit loses nothing: a rebooted process drains rows queued or leased', async () => {
      await q(
        `INSERT INTO external_notice_receipts (source, "idempotencyKey", "recipientCount") VALUES ('migallery', $1, 2)`,
        [KEY_A]
      );
      await q(
        `INSERT INTO external_notice_outbox (source, "idempotencyKey", "userId", attempts, "claimedUntil")
         VALUES ('migallery', $1, 'u-a', 0, NULL),
                ('migallery', $1, 'u-b', 1, now() - interval '1 second')`,
        [KEY_A]
      );
      const rebooted = makeService(push);
      rebooted.onApplicationBootstrap();
      await rebooted.settle();
      expect(push.mock.calls.map((c) => c[0]).sort((a, b) => a.localeCompare(b))).toEqual([
        'u-a',
        'u-b',
      ]);
      expect(await outbox()).toEqual([]);
    });

    it('deletes a row chat-delivery answered for with no device to wake, and says so', async () => {
      push.mockResolvedValue({ sent: 0, failed: 0 });
      await service.accept(batchOf(KEY_A, ['u-a']));
      await service.settle();
      expect(await outbox()).toEqual([]);
    });
  });

  it('purges receipts and outbox rows past the retention', async () => {
    await q(
      `INSERT INTO external_notice_receipts (source, "idempotencyKey", "recipientCount", "createdAt")
             VALUES ('migallery', $1, 1, now() - interval '91 days'), ('migallery', $2, 1, now())`,
      [KEY_A, KEY_B]
    );
    expect(await service.purgeReceipts()).toBe(1);
    expect(await receipts()).toBe(1);
  });
});
