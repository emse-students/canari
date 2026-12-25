/// <reference types="jest" />

/**
 * MIGRATION 251 AGAINST A REAL POSTGRESQL: the retired `read_grant_readers` table is dropped, the
 * append-only `read_grant_journal` and its rows survive untouched, and a second run is a no-op (the
 * deploy ledger replays a file whose successor failed).
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every social-service integration spec: skipped without it,
 * run by the `test-social-integration` job in `ci.yml`. Works in a throwaway schema.
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 251_read_grant_readers
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(join(__dirname, '251_read_grant_readers_drop.sql'), 'utf8');
/** The rollback block, between its two markers, with the comment prefix removed. */
const ROLLBACK = (/-- DOWN BEGIN\n([\s\S]*?)-- DOWN END/.exec(MIGRATION)?.[1] ?? '')
  .split('\n')
  .map((line) => line.replace(/^--\s+--\s?/, ''))
  .join('\n');

maybe('migration 251 drops read_grant_readers, against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_251_${Date.now()}`;
  let client: Client;

  const exists = async (table: string): Promise<boolean> =>
    (await client.query(`SELECT to_regclass($1) IS NOT NULL AS present`, [table])).rows[0].present;

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    // Hand-written tables are enough: the baseline holds only the primary key on the retired table
    // and no foreign key, view or trigger names it.
    await client.query(
      `CREATE TABLE read_grant_readers (user_id varchar(255) PRIMARY KEY,
         sees_comments boolean NOT NULL DEFAULT false, updated_by varchar(255) NOT NULL,
         updated_at timestamptz NOT NULL DEFAULT now());
       CREATE TABLE read_grant_journal (id serial PRIMARY KEY, action varchar NOT NULL);
       INSERT INTO read_grant_readers (user_id, updated_by) VALUES ('u1', 'admin1');
       INSERT INTO read_grant_journal (action) VALUES ('cmt_show')`
    );
  });

  afterAll(async () => {
    await client?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client?.end();
  });

  it('drops the table, leaves the journal, replays as a no-op', async () => {
    expect(await exists('read_grant_readers')).toBe(true);

    await client.query(MIGRATION);
    // Applied TWICE: a replay of a file whose successor failed must do nothing.
    await client.query(MIGRATION);

    expect(await exists('read_grant_readers')).toBe(false);
    const journal = (await client.query(`SELECT action FROM read_grant_journal`)).rows;
    expect(journal).toEqual([{ action: 'cmt_show' }]);
  });

  it('the rollback block re-creates the EMPTY table as migration 132 made it', async () => {
    await client.query(ROLLBACK);

    expect(await exists('read_grant_readers')).toBe(true);
    expect(
      (await client.query(`SELECT count(*)::int AS n FROM read_grant_readers`)).rows[0].n
    ).toBe(0);
    const cols = (
      await client.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'read_grant_readers' ORDER BY column_name`,
        [schema]
      )
    ).rows.map((r) => r.column_name);
    expect(cols).toEqual(['sees_comments', 'updated_at', 'updated_by', 'user_id']);
  });
});
