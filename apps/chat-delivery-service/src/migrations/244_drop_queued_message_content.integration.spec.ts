/// <reference types="jest" />

/**
 * MIGRATION 244 AGAINST A REAL POSTGRESQL: `queued_message."content"` is dropped, every other column
 * and row of the queue survives, and a second run is a no-op (the deploy ledger replays a file whose
 * successor failed).
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`, the one name every chat-delivery integration spec reads:
 * skipped without it, and run by the `test-chat-delivery-integration` job in `ci.yml`. Works in a
 * throwaway schema.
 *
 *   CHAT_DELIVERY_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 244_drop_queued_message
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(join(__dirname, '244_drop_queued_message_content.sql'), 'utf8');

maybe('migration 244 drops queued_message.content, against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_244_${Date.now()}`;
  let ds: DataSource;

  const columns = async (): Promise<string[]> =>
    (
      (await ds.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'queued_message' ORDER BY column_name`,
        [schema]
      )) as { column_name: string }[]
    ).map((r) => r.column_name);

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
    // A hand-written table is enough: the real baseline (baseline.sql:468 is its only mention of
    // `content`) has no index, view or constraint on the column, so nothing else can interfere.
    await ds.query(
      `CREATE TABLE queued_message (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         "recipientId" varchar(255) NOT NULL, "deviceId" varchar NOT NULL, proto varchar,
         content varchar, "createdAt" timestamp NOT NULL DEFAULT now())`
    );
    await ds.query(
      `INSERT INTO queued_message ("recipientId", "deviceId", proto) VALUES ('u1', 'd1', 'UFJPVE8=')`
    );
  });

  afterAll(async () => {
    await ds?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds?.destroy();
  });

  it('drops the column, keeps the others and the rows, and replays as a no-op', async () => {
    expect(await columns()).toContain('content');

    await ds.query(MIGRATION);
    // Applied TWICE: a replay of a file whose successor failed must do nothing.
    await ds.query(MIGRATION);

    expect(await columns()).toEqual(['createdAt', 'deviceId', 'id', 'proto', 'recipientId']);
    const rows = (await ds.query(`SELECT proto FROM queued_message`)) as { proto: string }[];
    expect(rows).toEqual([{ proto: 'UFJPVE8=' }]);
  });
});
