/**
 * THE REFUSAL REASON OF A SLICE AGAINST A REAL POSTGRESQL: `redactSliceReasons` runs its two real
 * statements over the three tables they name (members, events, co-owners), hand-built and minimal.
 *
 * The cast: event E is organised by ORG, co-organised by an accepted PARTNER, and BDE_B refused its
 * slice with a reason. `orgMember` belongs to ORG, `partnerMember` to PARTNER, `validatorB` holds
 * VALIDATE_EVENTS in BDE_B, `outsider` holds VALIDATE_EVENTS in BDE_A only. The first three read the
 * reason; the outsider reads null.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration specs. Locally:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- event-decisions.redact.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
import { Client } from 'pg';
import { redactSliceReasons, type DecisionDb, type EventSlice } from './event-decisions';
import { AssociationPermissionFlag } from './entities/association-member.entity';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const E = '00000000-0000-4000-8000-0000000ae101';
const ORG = '00000000-0000-4000-8000-0000000b0101';
const PARTNER = '00000000-0000-4000-8000-0000000b0102';
const BDE_A = '00000000-0000-4000-8000-0000000b0103';
const BDE_B = '00000000-0000-4000-8000-0000000b0104';

maybe('a slice refusal reason against PostgreSQL', () => {
  const schema = `slice_reason_it_${Math.random().toString(36).slice(2, 10)}`;
  let client: Client;
  const db: DecisionDb = {
    query: async (sql, params) => (await client.query(sql, params as unknown[])).rows,
  };

  const slices = (): Map<string, EventSlice[]> =>
    new Map([
      [
        E,
        [
          {
            governorId: BDE_B,
            governorName: 'BDE B',
            verdict: 'rejected',
            reason: 'too late',
            decidedAt: null,
          },
        ],
      ],
    ]);
  const reasonFor = async (userId: string) =>
    (await redactSliceReasons(db, slices(), { userId, isGlobalAdmin: false })).get(E)![0].reason;

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}, public`);
    await client.query(`
      CREATE TABLE association_members (id serial PRIMARY KEY, "associationId" uuid NOT NULL,
        "userId" varchar(255) NOT NULL, permissions int NOT NULL DEFAULT 0);
      CREATE TABLE association_calendar_events (id uuid PRIMARY KEY, "associationId" uuid);
      CREATE TABLE association_calendar_event_co_owners (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id uuid NOT NULL, association_id uuid NOT NULL);`);
    await client.query(
      `INSERT INTO association_calendar_events (id, "associationId") VALUES ($1, $2)`,
      [E, ORG]
    );
    await client.query(
      `INSERT INTO association_calendar_event_co_owners (event_id, association_id) VALUES ($1, $2)`,
      [E, PARTNER]
    );
    const validate = AssociationPermissionFlag.VALIDATE_EVENTS;
    for (const [assoc, user, perms] of [
      [ORG, 'orgMember', 0],
      [PARTNER, 'partnerMember', 0],
      [BDE_B, 'validatorB', validate],
      [BDE_A, 'outsider', validate],
    ] as const) {
      await client.query(
        `INSERT INTO association_members ("associationId", "userId", permissions) VALUES ($1, $2, $3)`,
        [assoc, user, perms]
      );
    }
  });

  afterAll(async () => {
    if (!client) return;
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  });

  it('gives the reason to a member of the organiser', async () => {
    expect(await reasonFor('orgMember')).toBe('too late');
  });

  it('gives the reason to a member of an accepted partner', async () => {
    expect(await reasonFor('partnerMember')).toBe('too late');
  });

  it('gives the reason to a VALIDATE_EVENTS holder of the deciding governor', async () => {
    expect(await reasonFor('validatorB')).toBe('too late');
  });

  it('hides the reason from an outsider, even one who validates in another governor', async () => {
    expect(await reasonFor('outsider')).toBeNull();
  });
});
