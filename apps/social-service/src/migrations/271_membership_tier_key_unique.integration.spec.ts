/// <reference types="jest" />

/**
 * MIGRATION 271 AGAINST A REAL POSTGRESQL: the partial unique indexes on membership tier keys refuse a
 * second product with the same (association, tier key), the base tier's NULL key included; they leave
 * alone what the application never forbade (other product types, other associations, the same key in
 * two associations); the advisory-lock path the application uses for a derived key still works
 * (the second writer waits, then reads the first's row and takes the next key); and a replay is a
 * no-op (the deploy ledger replays a file whose successor failed).
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every social-service integration spec: skipped without it,
 * run by the `test-social-integration` job in `ci.yml`. Works in a throwaway schema.
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 271_membership
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { isUniqueViolation, violatesUniqueIndex } from '../common/pg-errors';
import {
  TIER_BASE_UNIQUE_INDEX,
  TIER_KEY_UNIQUE_INDEX,
} from '../associations/cotisation-namespace';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(join(__dirname, '271_membership_tier_key_unique.sql'), 'utf8');

maybe('migration 271 keeps membership tier keys unique, against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_271_${Date.now()}`;
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';
  let client: Client;

  const insert = (c: Client, associationId: string, type: string, variantKey: string | null) =>
    c.query(
      `INSERT INTO association_products ("associationId", name, type, "variantKey")
       VALUES ($1, 'p', $2, $3)`,
      [associationId, type, variantKey]
    );

  const refusal = async (p: Promise<unknown>): Promise<unknown> =>
    p.then(
      () => null,
      (e: unknown) => e
    );

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    // The columns of the table that matter here, as the baseline declares them.
    await client.query(
      `CREATE TABLE association_products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         "associationId" uuid NOT NULL, name varchar(200) NOT NULL, type varchar(50) NOT NULL,
         "variantKey" varchar(100), "isActive" boolean NOT NULL DEFAULT true)`
    );
    await client.query(MIGRATION);
    // Applied TWICE: a replay of a file whose successor failed must do nothing.
    await client.query(MIGRATION);
  });

  afterAll(async () => {
    await client?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client?.end();
  });

  beforeEach(async () => {
    await client.query(`TRUNCATE association_products`);
  });

  it('refuses a second named tier with the same key, active or not, and names the index', async () => {
    await insert(client, A, 'membership', 'gold');
    await client.query(`UPDATE association_products SET "isActive" = false`);

    const err = await refusal(insert(client, A, 'membership', 'gold'));

    expect(isUniqueViolation(err)).toBe(true);
    expect(violatesUniqueIndex(err, TIER_KEY_UNIQUE_INDEX)).toBe(true);
  });

  it('refuses a second base tier (NULL key), which a plain unique index would let through', async () => {
    await insert(client, A, 'membership', null);

    const err = await refusal(insert(client, A, 'membership', null));

    expect(violatesUniqueIndex(err, TIER_BASE_UNIQUE_INDEX)).toBe(true);
  });

  it('leaves alone what the application never forbade', async () => {
    await insert(client, A, 'membership', 'gold');
    await insert(client, A, 'membership', 'silver');
    await insert(client, A, 'membership', null);
    // The same key in another association.
    await insert(client, B, 'membership', 'gold');
    await insert(client, B, 'membership', null);
    // Products that are not membership tiers share keys and NULLs freely.
    await insert(client, A, 'ticket', 'gold');
    await insert(client, A, 'ticket', 'gold');
    await insert(client, A, 'ticket', null);
    await insert(client, A, 'ticket', null);

    const { rows } = await client.query(`SELECT count(*)::int AS n FROM association_products`);
    expect(rows[0].n).toBe(9);
  });

  // The application's derived-key create: the association's advisory lock, the sibling read, the
  // insert (`saveTierWithDerivedKey`). The index must not get in its way: the second writer waits for
  // the first to commit, sees its row and takes the next key.
  it('keeps the advisory-lock path working: the waiter reads the committed row and takes the next key', async () => {
    const other = new Client({ connectionString: URL });
    await other.connect();
    await other.query(`SET search_path TO ${schema}`);
    try {
      const lock = `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`;
      const key = `tier:${A}`;
      const claim = async (c: Client): Promise<string> => {
        await c.query('BEGIN');
        await c.query(lock, [key]);
        const siblings = (
          await c.query(
            `SELECT "variantKey" FROM association_products WHERE "associationId" = $1 AND type = 'membership'`,
            [A]
          )
        ).rows.map((r) => r.variantKey);
        const chosen = siblings.includes('gold') ? 'gold-2' : 'gold';
        await insert(c, A, 'membership', chosen);
        return chosen;
      };

      const first = await claim(client);
      // The second blocks on the lock until the first commits.
      const second = claim(other);
      await new Promise((r) => setTimeout(r, 300));
      await client.query('COMMIT');

      expect(first).toBe('gold');
      expect(await second).toBe('gold-2');
      await other.query('COMMIT');
    } finally {
      await other.query('ROLLBACK').catch(() => undefined);
      await other.end();
    }
    const { rows } = await client.query(
      `SELECT "variantKey" FROM association_products ORDER BY "variantKey"`
    );
    expect(rows.map((r) => r.variantKey)).toEqual(['gold', 'gold-2']);
  });

  it('refuses to build over an existing duplicate, so a duplicate stops the deploy before it is recorded', async () => {
    const throwaway = `${schema}_dup`;
    await client.query(`CREATE SCHEMA ${throwaway}`);
    try {
      await client.query(`SET search_path TO ${throwaway}`);
      await client.query(
        `CREATE TABLE association_products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
           "associationId" uuid NOT NULL, name varchar(200) NOT NULL, type varchar(50) NOT NULL,
           "variantKey" varchar(100))`
      );
      await insert(client, A, 'membership', 'gold');
      await insert(client, A, 'membership', 'gold');
      expect(isUniqueViolation(await refusal(client.query(MIGRATION)))).toBe(true);
      await client.query('ROLLBACK').catch(() => undefined);
    } finally {
      await client.query(`SET search_path TO ${schema}`);
      await client.query(`DROP SCHEMA ${throwaway} CASCADE`);
    }
  });
});
