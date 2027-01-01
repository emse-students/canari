/// <reference types="jest" />

/**
 * MIGRATION 272 AGAINST A REAL POSTGRESQL: `association_push_mutes` and its mirror function
 * `canari_push_mute_to_bell()` are dropped (migrations 080 and 143 build them here), `account_bells` and
 * its rows survive untouched, a second run is a no-op, and the file also runs where the table is already
 * gone (a replay of a file whose successor failed).
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every social-service integration spec: skipped without it,
 * run by the `test-social-integration` job in `ci.yml`. Works in a throwaway schema.
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 272_drop_association
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const read = (name: string): string => readFileSync(join(__dirname, name), 'utf8');
const MIGRATION = read('272_drop_association_push_mutes.sql');

maybe('migration 272 drops the legacy push-mute table and its function, against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_272_${Date.now()}`;
  let client: Client;

  const exists = async (table: string): Promise<boolean> =>
    (await client.query(`SELECT to_regclass($1) IS NOT NULL AS present`, [table])).rows[0].present;

  const functionExists = async (): Promise<boolean> =>
    (
      await client.query(
        `SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = $1 AND p.proname = 'canari_push_mute_to_bell'`,
        [schema]
      )
    ).rows[0].n === 1;

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    // The objects as migrations 080 and 143 made them; `account_bells` is hand-written (142's shape
    // reduced to what 143 writes), and `associations` only gives 080's foreign key something to name.
    await client.query(
      `CREATE TABLE associations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug varchar NOT NULL);
       CREATE TABLE account_bells ("userId" varchar(255) NOT NULL, "targetKind" varchar NOT NULL,
         "targetId" varchar NOT NULL, level varchar NOT NULL, "updatedAt" timestamptz NOT NULL DEFAULT now(),
         PRIMARY KEY ("userId", "targetKind", "targetId"));`
    );
    await client.query(read('080_association_push_mutes.sql'));
    await client.query(read('143_account_bells_copy_push_mutes.sql'));
    const bde = (await client.query(`INSERT INTO associations (slug) VALUES ('bde') RETURNING id`))
      .rows[0].id;
    // The trigger still mirrors a mute into the bell before the drop.
    await client.query(
      `INSERT INTO association_push_mutes ("userId", "associationId") VALUES ('ann', $1)`,
      [bde]
    );
  });

  afterAll(async () => {
    await client?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client?.end();
  });

  it('drops the table, its trigger function, keeps every bell, and replays as a no-op', async () => {
    expect(await exists('association_push_mutes')).toBe(true);
    expect(await functionExists()).toBe(true);
    expect((await client.query(`SELECT count(*)::int AS n FROM account_bells`)).rows[0].n).toBe(1);

    await client.query(MIGRATION);
    // Applied TWICE: a replay of a file whose successor failed must do nothing, and must not need the table.
    await client.query(MIGRATION);

    expect(await exists('association_push_mutes')).toBe(false);
    expect(await functionExists()).toBe(false);
    const bells = (await client.query(`SELECT "userId", level FROM account_bells`)).rows;
    expect(bells).toEqual([{ userId: 'ann', level: 'none' }]);
  });
});
