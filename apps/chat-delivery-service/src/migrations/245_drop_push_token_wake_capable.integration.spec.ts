/// <reference types="jest" />

/**
 * MIGRATION 245 AGAINST A REAL POSTGRESQL: `push_token."wakeCapable"` is dropped, every other column
 * and row survives, and a second run is a no-op (the deploy ledger replays a file whose successor
 * failed). An insert that omits the column keeps working, as an image that no longer maps it does.
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`: skipped without it, run by the
 * `test-chat-delivery-integration` job in `ci.yml`. Works in a throwaway schema.
 *
 *   CHAT_DELIVERY_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 245_drop_push_token
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(join(__dirname, '245_drop_push_token_wake_capable.sql'), 'utf8');

maybe('migration 245 drops push_token.wakeCapable, against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_245_${Date.now()}`;
  let ds: DataSource;

  const columns = async (): Promise<string[]> =>
    (
      (await ds.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'push_token' ORDER BY column_name`,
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
    // A hand-written table is enough: nothing else in the baseline names the column.
    await ds.query(
      `CREATE TABLE push_token (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         "userId" varchar NOT NULL, token varchar NOT NULL,
         "wakeVersion" integer NOT NULL DEFAULT 0,
         "wakeCapable" boolean NOT NULL DEFAULT false)`
    );
    await ds.query(
      `INSERT INTO push_token ("userId", token, "wakeVersion", "wakeCapable") VALUES ('u1', 't1', 2, true)`
    );
  });

  afterAll(async () => {
    await ds?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds?.destroy();
  });

  it('drops the column, keeps the others and the rows, and replays as a no-op', async () => {
    expect(await columns()).toContain('wakeCapable');

    await ds.query(MIGRATION);
    // Applied TWICE: a replay of a file whose successor failed must do nothing.
    await ds.query(MIGRATION);

    expect(await columns()).toEqual(['id', 'token', 'userId', 'wakeVersion']);
    await ds.query(`INSERT INTO push_token ("userId", token) VALUES ('u2', 't2')`);
    const rows = (await ds.query(`SELECT token, "wakeVersion" FROM push_token ORDER BY token`)) as {
      token: string;
      wakeVersion: number;
    }[];
    expect(rows).toEqual([
      { token: 't1', wakeVersion: 2 },
      { token: 't2', wakeVersion: 0 },
    ]);
  });
});
