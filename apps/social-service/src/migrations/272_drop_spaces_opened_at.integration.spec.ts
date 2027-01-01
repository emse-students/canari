/// <reference types="jest" />

/**
 * MIGRATION 272 AGAINST A REAL POSTGRESQL: `spaces."openedAt"` is dropped, every other column and row
 * survives, a second run is a no-op (the deploy ledger replays a file whose successor failed), and an
 * insert that omits the column keeps working, as an image that no longer maps it does.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every social-service integration spec: skipped without it,
 * run by the `test-social-integration` job in `ci.yml`. Works in a throwaway schema.
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 272_drop_spaces
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(join(__dirname, '272_drop_spaces_opened_at.sql'), 'utf8');

maybe('migration 272 drops spaces."openedAt", against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_272_${Date.now()}`;
  let client: Client;

  const columns = async (): Promise<string[]> =>
    (
      await client.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'spaces' ORDER BY column_name`,
        [schema]
      )
    ).rows.map((r) => r.column_name);

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    // Migration 071's table as it made it (hand-written: nothing else names the column).
    await client.query(
      `CREATE TABLE spaces (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         formation varchar(16) NOT NULL, campus varchar(32) NOT NULL,
         "openedAt" timestamptz NOT NULL DEFAULT now(), "bdeAssociationId" uuid,
         CONSTRAINT "UQ_spaces_formation_campus" UNIQUE (formation, campus));
       INSERT INTO spaces (formation, campus) VALUES ('ICM', 'gardanne');`
    );
  });

  afterAll(async () => {
    await client?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client?.end();
  });

  it('drops the column, keeps the rows and constraints, and replays as a no-op', async () => {
    expect(await columns()).toContain('openedAt');

    await client.query(MIGRATION);
    // Applied TWICE: a replay of a file whose successor failed must do nothing.
    await client.query(MIGRATION);

    expect(await columns()).toEqual(['bdeAssociationId', 'campus', 'formation', 'id']);
    await client.query(`INSERT INTO spaces (formation, campus) VALUES ('ISMIN', 'gardanne')`);
    const rows = (await client.query(`SELECT formation FROM spaces ORDER BY formation`)).rows;
    expect(rows).toEqual([{ formation: 'ICM' }, { formation: 'ISMIN' }]);
    await expect(
      client.query(`INSERT INTO spaces (formation, campus) VALUES ('ICM', 'gardanne')`)
    ).rejects.toThrow(/UQ_spaces_formation_campus/);
  });
});
