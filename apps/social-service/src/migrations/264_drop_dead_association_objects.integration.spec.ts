/// <reference types="jest" />

/**
 * MIGRATION 264 AGAINST A REAL POSTGRESQL: `associations."categoryId"`, `association_categories` and
 * `association_logo_url_rewrites` are dropped, every other column and row of `associations` survives, a
 * second run is a no-op (the deploy ledger replays a file whose successor failed), and an insert that
 * omits the column keeps working, as an image that no longer maps it does.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every social-service integration spec: skipped without it,
 * run by the `test-social-integration` job in `ci.yml`. Works in a throwaway schema.
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 264_drop_dead
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(join(__dirname, '264_drop_dead_association_objects.sql'), 'utf8');

maybe('migration 264 drops the dead association objects, against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_264_${Date.now()}`;
  let client: Client;

  const exists = async (table: string): Promise<boolean> =>
    (await client.query(`SELECT to_regclass($1) IS NOT NULL AS present`, [table])).rows[0].present;

  const columns = async (): Promise<string[]> =>
    (
      await client.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'associations' ORDER BY column_name`,
        [schema]
      )
    ).rows.map((r) => r.column_name);

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    // Migrations 021 and 106 as they made the objects (hand-written: nothing else names them).
    await client.query(
      `CREATE TABLE association_categories (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         label varchar(100) NOT NULL, slug varchar(60) NOT NULL UNIQUE);
       CREATE TABLE associations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         slug varchar NOT NULL, "categoryId" uuid);
       CREATE INDEX idx_associations_category ON associations ("categoryId");
       CREATE TABLE association_logo_url_rewrites (id bigserial PRIMARY KEY,
         "associationId" uuid NOT NULL, "oldLogoUrl" text NOT NULL);
       INSERT INTO association_categories (label, slug) VALUES ('Sport', 'sport');
       INSERT INTO associations (slug, "categoryId")
         SELECT 'bde', id FROM association_categories;`
    );
  });

  afterAll(async () => {
    await client?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client?.end();
  });

  it('drops the column and both tables, keeps the associations, and replays as a no-op', async () => {
    expect(await columns()).toContain('categoryId');
    expect(await exists('association_categories')).toBe(true);
    expect(await exists('association_logo_url_rewrites')).toBe(true);

    await client.query(MIGRATION);
    // Applied TWICE: a replay of a file whose successor failed must do nothing.
    await client.query(MIGRATION);

    expect(await columns()).toEqual(['id', 'slug']);
    expect(await exists('association_categories')).toBe(false);
    expect(await exists('association_logo_url_rewrites')).toBe(false);
    await client.query(`INSERT INTO associations (slug) VALUES ('club')`);
    const rows = (await client.query(`SELECT slug FROM associations ORDER BY slug`)).rows;
    expect(rows).toEqual([{ slug: 'bde' }, { slug: 'club' }]);
  });
});
