/// <reference types="jest" />

/**
 * MIGRATION 247 AGAINST A REAL POSTGRESQL: the two-column prefix index of `queued_message` is dropped
 * while the covering keyset index stays, a second run is a no-op, and the migration REFUSES (and drops
 * nothing) when the covering index is missing.
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`: skipped without it, run by the
 * `test-chat-delivery-integration` job in `ci.yml`. Works in a throwaway schema.
 *
 *   CHAT_DELIVERY_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 247_drop_queued
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(
  join(__dirname, '247_drop_queued_message_recipient_device_index.sql'),
  'utf8'
);
const PREFIX = 'IDX_e6b70a54dd380c36f627fac768';
const KEYSET = 'IDX_queued_message_pull_keyset';

maybe('migration 247 drops the redundant queued_message index, against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_247_${Date.now()}`;
  let ds: DataSource;

  const indexes = async (): Promise<string[]> =>
    (
      (await ds.query(
        `SELECT indexname FROM pg_indexes
         WHERE schemaname = $1 AND tablename = 'queued_message' AND indexname <> 'queued_message_pkey'
         ORDER BY indexname`,
        [schema]
      )) as { indexname: string }[]
    ).map((r) => r.indexname);

  beforeAll(async () => {
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      synchronize: false,
      installExtensions: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    await ds.query(`CREATE SCHEMA ${schema}`);
    await ds.query(
      `CREATE TABLE queued_message (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         "recipientId" varchar NOT NULL, "deviceId" varchar NOT NULL,
         "createdAt" timestamptz NOT NULL DEFAULT now())`
    );
    await ds.query(`CREATE INDEX "${PREFIX}" ON queued_message ("recipientId", "deviceId")`);
  });

  afterAll(async () => {
    await ds?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds?.destroy();
  });

  it('refuses while the covering index is missing, and drops nothing', async () => {
    await expect(ds.query(MIGRATION)).rejects.toThrow(/IDX_queued_message_pull_keyset/);
    expect(await indexes()).toEqual([PREFIX]);
  });

  it('drops the prefix index once the covering one exists, and replays as a no-op', async () => {
    await ds.query(
      `CREATE INDEX "${KEYSET}" ON queued_message ("recipientId", "deviceId", "createdAt", id)`
    );
    await ds.query(MIGRATION);
    await ds.query(MIGRATION);
    expect(await indexes()).toEqual([KEYSET]);
  });
});
