/**
 * THE REGISTRATION MARKER'S SQL against a REAL PostgreSQL (`registrationMarkers`, `event-delete-base.ts`).
 *
 * It runs on EVERY agenda feed load, so a SQL mistake would break the agenda for everyone, and the
 * unit spec can only match the query text. Here the real query runs on the tables' real shape
 * (migrations 249 and 250): it computes for a page of events with and without participants or
 * exceptions; an exception UPDATED IN PLACE through the upsert shape the service uses moves it (count
 * and creation instant unchanged); a leave-then-join moves it; an unrelated event's change does not.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files (CI's `test-social-integration`
 * sets it and fails on a skipped test). Everything happens in a throwaway schema, dropped at the end.
 */
import { Client } from 'pg';
import { registrationMarkers } from './event-delete-base';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const E1 = '00000000-0000-4000-8000-000000000001';
const E2 = '00000000-0000-4000-8000-000000000002';
const E3 = '00000000-0000-4000-8000-000000000003';
const START = '2026-12-30T19:00:00Z';

maybe('registrationMarkers against PostgreSQL', () => {
  const schema = `marker_it_${Math.random().toString(36).slice(2, 10)}`;
  let client: Client;
  const markers = async (ids: string[]) =>
    registrationMarkers(async (sql, params) => (await client.query(sql, params)).rows, ids);
  const marker = async (id: string) => (await markers([id])).get(id);

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    // The columns the marker reads, in the shape of migrations 249 and 250.
    await client.query(`CREATE TABLE association_calendar_events (id uuid PRIMARY KEY)`);
    await client.query(`CREATE TABLE association_calendar_event_exceptions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id uuid NOT NULL REFERENCES association_calendar_events (id) ON DELETE CASCADE,
      original_start timestamptz NOT NULL,
      scope varchar(16) NOT NULL,
      cancelled boolean NOT NULL DEFAULT false,
      title varchar(200),
      description text,
      shift_minutes integer,
      duration_minutes integer,
      move_status varchar(16),
      move_rejection_reason text,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT association_calendar_event_exceptions_unique UNIQUE (event_id, original_start, scope)
    )`);
    await client.query(`CREATE TABLE event_participants (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "eventId" uuid NOT NULL REFERENCES association_calendar_events ("id") ON DELETE CASCADE,
      "occurrenceKey" varchar(24) NOT NULL DEFAULT '',
      "userId" varchar(255) NOT NULL,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      UNIQUE ("eventId", "occurrenceKey", "userId")
    )`);
    await client.query(`INSERT INTO association_calendar_events (id) VALUES ($1), ($2), ($3)`, [
      E1,
      E2,
      E3,
    ]);
  });

  afterAll(async () => {
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  });

  /** The service's upsert shape: ON CONFLICT on the unique key, DO UPDATE of the content columns. */
  const upsertException = (eventId: string, title: string) =>
    client.query(
      `INSERT INTO association_calendar_event_exceptions (event_id, original_start, scope, title)
       VALUES ($1, $2, 'one', $3)
       ON CONFLICT (event_id, original_start, scope) DO UPDATE SET title = EXCLUDED.title`,
      [eventId, START, title]
    );

  it('computes for a page of events with and without participants or exceptions', async () => {
    await client.query(`INSERT INTO event_participants ("eventId", "userId") VALUES ($1, 'u1')`, [
      E1,
    ]);
    await upsertException(E2, 'v1');
    const all = await markers([E1, E2, E3]);
    expect([...all.keys()].sort()).toEqual([E1, E2, E3]);
    for (const v of all.values()) expect(v).toMatch(/^[0-9a-f]{16}$/);
    expect(new Set(all.values()).size).toBe(3); // each state differs from the others
  });

  it('moves when an exception is UPDATED IN PLACE (same count, same creation instant)', async () => {
    const before = await marker(E2);
    await upsertException(E2, 'v2');
    const { rows } = await client.query(
      `SELECT count(*)::int AS n FROM association_calendar_event_exceptions WHERE event_id = $1`,
      [E2]
    );
    expect(rows[0].n).toBe(1);
    expect(await marker(E2)).not.toBe(before);
  });

  it('moves on a leave then a join of the same person', async () => {
    const before = await marker(E1);
    await client.query(`DELETE FROM event_participants WHERE "eventId" = $1 AND "userId" = 'u1'`, [
      E1,
    ]);
    // `now()` is the transaction start; pg_sleep keeps the re-join's instant strictly later.
    await client.query(`SELECT pg_sleep(0.01)`);
    await client.query(`INSERT INTO event_participants ("eventId", "userId") VALUES ($1, 'u1')`, [
      E1,
    ]);
    expect(await marker(E1)).not.toBe(before);
  });

  it("does not move for an unrelated event's change", async () => {
    const before = await marker(E3);
    await upsertException(E2, 'v3');
    await client.query(`INSERT INTO event_participants ("eventId", "userId") VALUES ($1, 'u9')`, [
      E1,
    ]);
    expect(await marker(E3)).toBe(before);
  });
});
