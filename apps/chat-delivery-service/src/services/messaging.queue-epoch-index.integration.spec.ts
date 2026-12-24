/**
 * MIGRATION 242 AGAINST A REAL POSTGRESQL: the queue-epoch read of the commit gate
 * (`queuedFrameEpochsOf`) is served by `IDX_queued_message_queue_epoch`, an index range scan of ONE
 * group's rows already in order - not a walk of the device's whole queue filtered by group.
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL` (see `utils/queued-payload.integration.spec.ts`): skipped
 * without it, run by CI's `test-chat-delivery-integration` job, which refuses a skip. It builds its
 * own throwaway database.
 *
 *   CHAT_DELIVERY_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- queue-epoch-index
 */
import type { DataSource } from 'typeorm';
import { applyMigrationFile } from '../testing/applyMigrationFile';
import { isolatedSource, dropIsolatedDatabase } from '../testing/isolatedDatabase';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION_FILE = '242_queued_message_queue_epoch_index.sql';
const INDEX = 'IDX_queued_message_queue_epoch';
const GROUP = '68227a77-0515-43d7-b7ee-2943bfa78f1f';

/** The read of `queuedFrameEpochsOf`, as its query builder spells it. */
const QUEUE_EPOCH_READ = `EXPLAIN SELECT q.id FROM queued_message q
   WHERE q."recipientId" = 'u' AND q."deviceId" = 'd' AND q."groupId" = '${GROUP}'
     AND q."isCommit" IS NOT TRUE AND q."isWelcome" IS NOT TRUE
   ORDER BY q."createdAt" ASC LIMIT 1025`;

const planOf = async (ds: DataSource): Promise<string> => {
  const plan = (await ds.query(QUEUE_EPOCH_READ)) as Array<{ 'QUERY PLAN': string }>;
  return plan.map((r) => r['QUERY PLAN']).join('\n');
};

maybe('migration 242 (the queue-epoch index) against PostgreSQL', () => {
  jest.setTimeout(120_000);
  const schema = `queue_epoch_mig_${Date.now()}`;
  let ds: DataSource;

  beforeAll(async () => {
    ds = await isolatedSource(URL as string, schema);
    // The queue as the estates hold it before 242: the two older indexes only.
    await ds.query(
      `CREATE TABLE queued_message (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         "recipientId" varchar(255) NOT NULL, "deviceId" varchar NOT NULL, "groupId" varchar,
         "isCommit" boolean, "isWelcome" boolean, proto varchar,
         "createdAt" timestamp NOT NULL DEFAULT now())`
    );
    await ds.query(`CREATE INDEX ON queued_message ("recipientId", "deviceId")`);
    await ds.query(
      `CREATE INDEX "IDX_queued_message_pull_keyset" ON queued_message ("recipientId", "deviceId", "createdAt", id)`
    );
    // ONE device with a long queue over 40 groups (the target group holds 60 frames), plus other devices.
    await ds.query(
      `INSERT INTO queued_message ("recipientId", "deviceId", "groupId", proto)
         SELECT 'u', 'd', (CASE WHEN g % 1000 < 3 THEN '${GROUP}'
                                ELSE '00000000-0000-4000-8000-' || lpad((g % 40)::text, 12, '0') END),
                'p' || g
           FROM generate_series(1, 20000) g`
    );
    await ds.query(
      `INSERT INTO queued_message ("recipientId", "deviceId", "groupId", proto)
         SELECT 'u' || (g % 50), 'd' || (g % 3), '${GROUP}', 'o' || g FROM generate_series(1, 5000) g`
    );
    await ds.query(`ANALYZE queued_message`);
    // A CONCURRENT build that failed, as the lock timeout can fail it: an INVALID index left under
    // the migration's own name (here a unique build over rows sharing a device).
    const leftover = await ds
      .query(`CREATE UNIQUE INDEX CONCURRENTLY "${INDEX}" ON queued_message ("deviceId")`)
      .then(
        () => 'built',
        (e: unknown) => String(e)
      );
    if (!/duplicate key|could not create unique index/i.test(leftover)) {
      throw new Error(`the unique build was meant to fail and leave an INVALID index: ${leftover}`);
    }
    // Applied TWICE: the deploy ledger replays a file whose successor failed.
    await applyMigrationFile(ds, MIGRATION_FILE);
    await applyMigrationFile(ds, MIGRATION_FILE);
    await ds.query(`ANALYZE queued_message`);
  }, 60_000);

  afterAll(async () => {
    await ds?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds?.destroy();
    await dropIsolatedDatabase(URL as string, schema);
  }, 60_000);

  it('replaces an INVALID leftover with one VALID index over (recipientId, deviceId, groupId, createdAt), rows untouched', async () => {
    const [index] = await ds.query(
      `SELECT i.indisvalid AS valid, pg_get_indexdef(i.indexrelid) AS def
         FROM pg_index i WHERE i.indexrelid = to_regclass('"${INDEX}"')`
    );
    expect(index.valid).toBe(true);
    expect(index.def).toContain('("recipientId", "deviceId", "groupId", "createdAt")');
    expect(Number((await ds.query(`SELECT count(*) AS n FROM queued_message`))[0].n)).toBe(25000);
  });

  it('serves the queue-epoch read from that index', async () => {
    const text = await planOf(ds);
    expect(text).toContain(INDEX);
    // The group is an index condition, not a Filter applied after the device's rows were read.
    expect(text).toMatch(/Index Cond:[^\n]*"groupId"/);
    expect(text).not.toMatch(/\bSort\b/);
  });
});
