/**
 * THE REGISTRATION MARKER'S SQL against a REAL PostgreSQL (`registrationMarkers`, `event-delete-base.ts`).
 *
 * It runs on EVERY agenda feed load, so a SQL mistake would break the agenda for everyone, and the
 * unit spec can only match the query text. Here the real query runs on the tables' real shape
 * (migrations 249 and 250, REPLAYED): it computes for a page of events with and without participants or
 * exceptions; an exception UPDATED IN PLACE through the upsert shape the service uses moves it (count
 * and creation instant unchanged); a leave-then-join moves it; an unrelated event's change does not.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files (CI's `test-social-integration`
 * sets it and fails on a skipped test). Everything happens in a throwaway schema, dropped at the end.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { registrationMarkers } from './event-delete-base';
import { Association } from './entities/association.entity';
import { AssociationMember } from './entities/association-member.entity';
import { AssociationCalendarEvent } from './entities/association-calendar-event.entity';
import { AssociationCalendarEventCoOwner } from './entities/association-calendar-event-co-owner.entity';
import { Form } from '../forms/entities/form.entity';
import { Submission } from '../forms/entities/submission.entity';
import { FormSeatHold } from '../forms/entities/form-seat-hold.entity';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (file: string) => readFileSync(join(__dirname, '..', 'migrations', file), 'utf8');

const ASSO = '00000000-0000-4000-8000-0000000000a1';
const E1 = '00000000-0000-4000-8000-000000000001';
const E2 = '00000000-0000-4000-8000-000000000002';
const E3 = '00000000-0000-4000-8000-000000000003';
const START = '2026-12-30T19:00:00Z';

maybe('registrationMarkers against PostgreSQL', () => {
  const schema = `marker_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  const markers = async (ids: string[]) =>
    registrationMarkers(async (sql, params) => ds.query(sql, params), ids);
  const marker = async (id: string) => (await markers([id])).get(id);

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [
        Association,
        AssociationMember,
        AssociationCalendarEvent,
        AssociationCalendarEventCoOwner,
        Form,
        Submission,
        FormSeatHold,
      ],
      synchronize: false,
      extra: { options: `-c search_path=${schema},public`, application_name: schema },
    });
    await ds.initialize();
    // The REAL schema: the events table as production's `synchronize` builds it, then the REAL
    // migrations that add the exceptions table (249) and the participants table (250). A column the
    // marker SQL names wrongly fails here, where a hand-written stand-in would have been written to match.
    await ds.synchronize();
    for (const file of ['249_calendar_event_recurrence.sql', '250_event_participation.sql']) {
      await ds.query(migration(file));
    }
    await ds.query(
      `INSERT INTO associations (id, name, slug, type, "createdBy") VALUES ($1, 'A', 'a', 'association', 'it')`,
      [ASSO]
    );
    for (const id of [E1, E2, E3]) {
      await ds.query(
        `INSERT INTO association_calendar_events (id, "associationId", title, "startsAt", "createdBy", status)
         VALUES ($1, $2, 'T', $3, 'it', 'validated')`,
        [id, ASSO, START]
      );
    }
  });

  afterAll(async () => {
    await ds.destroy();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  /** The service's upsert shape: ON CONFLICT on the unique key, DO UPDATE of the content columns. */
  const upsertException = (eventId: string, title: string) =>
    ds.query(
      `INSERT INTO association_calendar_event_exceptions (event_id, original_start, scope, title)
       VALUES ($1, $2, 'one', $3)
       ON CONFLICT (event_id, original_start, scope) DO UPDATE SET title = EXCLUDED.title`,
      [eventId, START, title]
    );

  it('computes for a page of events with and without participants or exceptions', async () => {
    await ds.query(`INSERT INTO event_participants ("eventId", "userId") VALUES ($1, 'u1')`, [E1]);
    await upsertException(E2, 'v1');
    const all = await markers([E1, E2, E3]);
    expect([...all.keys()].sort()).toEqual([E1, E2, E3]);
    for (const v of all.values()) expect(v).toMatch(/^[0-9a-f]{16}$/);
    expect(new Set(all.values()).size).toBe(3); // each state differs from the others
  });

  it('moves when an exception is UPDATED IN PLACE (same count, same creation instant)', async () => {
    const before = await marker(E2);
    await upsertException(E2, 'v2');
    const rows = await ds.query(
      `SELECT count(*)::int AS n FROM association_calendar_event_exceptions WHERE event_id = $1`,
      [E2]
    );
    expect(rows[0].n).toBe(1);
    expect(await marker(E2)).not.toBe(before);
  });

  it('moves on a leave then a join of the same person', async () => {
    const before = await marker(E1);
    await ds.query(`DELETE FROM event_participants WHERE "eventId" = $1 AND "userId" = 'u1'`, [E1]);
    // `now()` is the transaction start; pg_sleep keeps the re-join's instant strictly later.
    await ds.query(`SELECT pg_sleep(0.01)`);
    await ds.query(`INSERT INTO event_participants ("eventId", "userId") VALUES ($1, 'u1')`, [E1]);
    expect(await marker(E1)).not.toBe(before);
  });

  it("does not move for an unrelated event's change", async () => {
    const before = await marker(E3);
    await upsertException(E2, 'v3');
    await ds.query(`INSERT INTO event_participants ("eventId", "userId") VALUES ($1, 'u9')`, [E1]);
    expect(await marker(E3)).toBe(before);
  });
});
