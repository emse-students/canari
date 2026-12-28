import { readFileSync } from 'fs';
import { join } from 'path';
import type { Client } from 'pg';
import { applyFormationFisa } from './formation-fisa.it-fixture';

/** A migration of this service, as the deploy applies it. */
export const migration = (name: string): string =>
  readFileSync(join(__dirname, '..', 'migrations', name), 'utf8');

/** The migration under test: it creates the decisions table and backfills it. */
export const MIGRATION_261 = '261_event_decisions_per_space_slice.sql';

/**
 * The tables the event-slice predicates read, minimal and shaped as production's (the columns the
 * SQL names, nothing else). `users` and the TypeORM-synchronised tables are core's or the entities';
 * the spaces, audiences, read grants and the co-organiser trigger come from the real migrations,
 * applied by {@link applyReaderMigrations}.
 */
export const EVENT_SLICES_SCHEMA_SQL = `
  CREATE TABLE users (id varchar(255) PRIMARY KEY, admin boolean NOT NULL DEFAULT false,
    campus varchar(32), cursus jsonb NOT NULL DEFAULT '[]', promo int, formation varchar, posts text[] NOT NULL DEFAULT '{}');
  CREATE TABLE associations (id uuid PRIMARY KEY, name varchar NOT NULL,
    type varchar NOT NULL DEFAULT 'association', "isBDE" boolean NOT NULL DEFAULT false,
    archived boolean NOT NULL DEFAULT false);
  CREATE TABLE posts (id uuid PRIMARY KEY, "authorId" varchar(255) NOT NULL,
    "associationId" uuid, "studentsOnly" boolean NOT NULL DEFAULT false, anonymous boolean NOT NULL DEFAULT false);
  CREATE TABLE association_members (id serial PRIMARY KEY, "associationId" uuid NOT NULL,
    "userId" varchar(255) NOT NULL, permissions int NOT NULL DEFAULT 0);
  CREATE TABLE association_calendar_events (id uuid PRIMARY KEY, "associationId" uuid,
    title varchar NOT NULL DEFAULT 'ev', "startsAt" timestamptz NOT NULL DEFAULT now(), "endsAt" timestamptz,
    "recurrenceUntil" date, kind varchar(16) NOT NULL DEFAULT 'event',
    status varchar(16) NOT NULL DEFAULT 'pending',
    "validatedAt" timestamptz, "validatedBy" varchar(255), "rejectedAt" timestamptz,
    "rejectedBy" varchar(255), "rejectionReason" text,
    "createdBy" varchar(255) NOT NULL DEFAULT 'it', "createdAt" timestamptz NOT NULL DEFAULT now(),
    "reachPublic" varchar(16), "reachSpaces" jsonb, recurrence jsonb);
  CREATE TABLE association_calendar_event_co_owners (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL, association_id uuid NOT NULL);
  CREATE TABLE association_calendar_event_exceptions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid NOT NULL, move_status varchar(16), move_rejection_reason text);
`;

/** The real migrations the predicates' tables come from, plus the formation grid's FISA step. */
export async function applyReaderMigrations(client: Client): Promise<void> {
  for (const name of [
    '071_spaces.sql',
    '072_drop_is_bde.sql',
    '073_republications.sql',
    '074_coorganise.sql',
    '078_read_grants.sql',
  ]) {
    await client.query(migration(name));
  }
  await applyFormationFisa((sql) => client.query(sql));
}

/**
 * Migration 261's DDL alone (the table and its indexes, no backfill), for the integration specs that
 * hand-build their own minimal schema and only need the table to EXIST: every agenda predicate now
 * reads it. Needs `association_calendar_events` and `associations` (its foreign keys).
 */
export function eventDecisionsDdl(): string {
  const sql = migration(MIGRATION_261);
  return `${sql.slice(0, sql.indexOf('INSERT INTO association_calendar_event_decisions'))}\nCOMMIT;`;
}

/**
 * Every table the per-slice predicates name, created only where a hand-built schema lacks it: the
 * agenda statements resolve all their relations at parse time, so a spec whose queries reach them
 * (the bell's validator gate, the queues) needs them present even when it seeds no event.
 */
export function eventSliceTablesDdl(): string {
  return `
    CREATE TABLE IF NOT EXISTS association_calendar_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "associationId" uuid, "startsAt" timestamptz NOT NULL DEFAULT now(), "endsAt" timestamptz,
      "recurrenceUntil" date, kind varchar(16) NOT NULL DEFAULT 'event',
      status varchar(16) NOT NULL DEFAULT 'pending', "validatedAt" timestamptz, "validatedBy" varchar(255),
      "rejectedAt" timestamptz, "rejectedBy" varchar(255), "rejectionReason" text,
      "createdBy" varchar(255), "reachPublic" varchar(16), "reachSpaces" jsonb);
    ALTER TABLE association_calendar_events ADD COLUMN IF NOT EXISTS status varchar(16) NOT NULL DEFAULT 'pending';
    ALTER TABLE association_calendar_events
      ADD COLUMN IF NOT EXISTS "associationId" uuid,
      ADD COLUMN IF NOT EXISTS "startsAt" timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS "endsAt" timestamptz,
      ADD COLUMN IF NOT EXISTS "recurrenceUntil" date,
      ADD COLUMN IF NOT EXISTS kind varchar(16) NOT NULL DEFAULT 'event',
      ADD COLUMN IF NOT EXISTS "validatedAt" timestamptz,
      ADD COLUMN IF NOT EXISTS "validatedBy" varchar(255),
      ADD COLUMN IF NOT EXISTS "rejectedAt" timestamptz,
      ADD COLUMN IF NOT EXISTS "rejectedBy" varchar(255),
      ADD COLUMN IF NOT EXISTS "rejectionReason" text,
      ADD COLUMN IF NOT EXISTS "createdBy" varchar(255),
      ADD COLUMN IF NOT EXISTS "createdAt" timestamptz NOT NULL DEFAULT now();
    ALTER TABLE association_calendar_events ADD COLUMN IF NOT EXISTS "reachPublic" varchar(16);
    ALTER TABLE association_calendar_events ADD COLUMN IF NOT EXISTS "reachSpaces" jsonb;
    CREATE TABLE IF NOT EXISTS association_calendar_event_co_owners (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id uuid NOT NULL, association_id uuid NOT NULL);
    CREATE TABLE IF NOT EXISTS association_calendar_event_exceptions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid NOT NULL, move_status varchar(16), move_rejection_reason text);
    ${eventDecisionsDdl()}`;
}

/**
 * A SEEDING TRIGGER for the specs that make an event `validated` or `rejected` with a bare `INSERT` or
 * `UPDATE` of `status` (the way every spec written before WP-E does): it runs migration 261's own
 * backfill for that event, so such a seed means what it always meant ("this event was decided, by
 * the governors its ceiling reaches"). It acts only on an event with NO decision row, so the
 * service's own writes (which insert the decision first and recompute the summary after) are never
 * overwritten, and it never DELETES a decision (a seed that sets `pending` again leaves the rows, which a refusal of the service must survive).
 * Applied after {@link eventDecisionsDdl}; the function body is the migration's INSERT, narrowed to
 * `NEW.id` by one textual substitution that is checked, so a change of the migration fails loudly.
 */
export function eventDecisionSeedTriggerDdl(): string {
  const sql = migration(MIGRATION_261);
  const insert = sql.slice(
    sql.indexOf('INSERT INTO association_calendar_event_decisions'),
    sql.lastIndexOf('COMMIT;')
  );
  const narrowed = insert.replace(
    "WHERE ev.status IN ('validated', 'rejected')",
    "WHERE ev.id = NEW.id AND ev.status IN ('validated', 'rejected')"
  );
  if (narrowed === insert)
    throw new Error('migration 261: the backfill filter changed, update the seeding trigger');
  return `
    CREATE OR REPLACE FUNCTION it_seed_event_decisions() RETURNS trigger AS $f$
    BEGIN
      IF NEW.status <> 'pending' AND NOT EXISTS (SELECT 1 FROM association_calendar_event_decisions WHERE event_id = NEW.id) THEN
        ${narrowed.replace(/;\s*$/, '')};
      END IF;
      RETURN NULL;
    END $f$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS it_seed_event_decisions ON association_calendar_events;
    CREATE TRIGGER it_seed_event_decisions AFTER INSERT OR UPDATE OF status ON association_calendar_events
      FOR EACH ROW EXECUTE FUNCTION it_seed_event_decisions();`;
}

/**
 * ONE statement string for the specs that hand-build a schema: the per-slice tables
 * ({@link eventSliceTablesDdl}), the seeding trigger ({@link eventDecisionSeedTriggerDdl}) and migration
 * 261's own backfill run once over what the spec has seeded so far. Run it at the END of the
 * schema-and-seed setup, where every table it names exists: a seed written as a bare `status` then
 * means what it meant before WP-E (the governors its ceiling reaches decided it).
 */
export function eventSliceSetupSql(): string {
  const sql = migration(MIGRATION_261);
  const backfill = sql.slice(
    sql.indexOf('INSERT INTO association_calendar_event_decisions'),
    sql.lastIndexOf('COMMIT;')
  );
  return `${eventSliceTablesDdl()}\n${eventDecisionSeedTriggerDdl()}\n${backfill}`;
}
