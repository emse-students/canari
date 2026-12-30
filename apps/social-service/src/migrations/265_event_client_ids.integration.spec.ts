/// <reference types="jest" />

/**
 * MIGRATION 265 AGAINST A REAL POSTGRESQL: deleting an event row stamps the tombstone of its claim
 * (and only a claimed event has one), deleting an association forgets the claims naming it, and a
 * second run is a no-op.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every social-service integration spec. Throwaway schema.
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/db bun run test -- 265_event_client
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(join(__dirname, '265_event_client_ids.sql'), 'utf8');

const ASSO = '11111111-1111-4111-8111-111111111111';
const CLAIMED = '22222222-2222-4222-8222-222222222222';
const SERVER_MINTED = '33333333-3333-4333-8333-333333333333';

maybe('migration 265 tombstones a deleted event, against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `it_265_${Date.now()}`;
  let client: Client;

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await client.query(
      `CREATE TABLE associations (id uuid PRIMARY KEY);
       CREATE TABLE association_calendar_events (id uuid PRIMARY KEY, "associationId" uuid NOT NULL);`
    );
    await client.query(MIGRATION);
    // Applied TWICE: a replay of a file whose successor failed must do nothing.
    await client.query(MIGRATION);
  });

  afterAll(async () => {
    await client?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client?.end();
  });

  it('stamps deletedAt on a claimed event and writes nothing for an unclaimed one', async () => {
    await client.query(`INSERT INTO associations VALUES ($1)`, [ASSO]);
    await client.query(`INSERT INTO association_calendar_events VALUES ($1, $3), ($2, $3)`, [
      CLAIMED,
      SERVER_MINTED,
      ASSO,
    ]);
    await client.query(
      `INSERT INTO event_client_ids (id, "associationId", "userId") VALUES ($1, $2, 'u')`,
      [CLAIMED, ASSO]
    );
    await client.query(`DELETE FROM association_calendar_events WHERE id = ANY($1)`, [
      [CLAIMED, SERVER_MINTED],
    ]);
    const rows = (await client.query(`SELECT id, "deletedAt" FROM event_client_ids`)).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(CLAIMED);
    expect(rows[0].deletedAt).not.toBeNull();
  });

  it('forgets the claims of a deleted association', async () => {
    await client.query(`DELETE FROM associations WHERE id = $1`, [ASSO]);
    expect((await client.query(`SELECT 1 FROM event_client_ids`)).rows).toHaveLength(0);
  });
});
