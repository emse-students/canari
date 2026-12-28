/**
 * ONE AGENDA EVENT BY ID AGAINST A REAL POSTGRESQL - migrations 071, 078 and 132 applied.
 *
 * `GET calendar/events/:eventId` (what a notification or a push opens) runs the REAL controller and
 * service. It answers by the agenda's own rules, so the cases are the agenda's: an event hidden by the
 * reader's promo cutoff and one out of the reader's space are both the same 404; an accepted
 * co-organiser opens a door; a neutral event is masked; a multi-day event and an instant stored with
 * microseconds are still found; a pending event is shown to a proposer and refused to anyone else.
 *
 * The cast: `si` a student ICM x Saint-Etienne (promo 2024, so nothing before 2024-08-01), `prop` the
 * same plus PROPOSE_EVENT in N. N is open to ICM x Saint-Etienne, G to the whole Gardanne campus.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like every integration spec here. Locally:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- calendar-event-by-id.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
// FIRST: the review cohort the import-time fragments of reader-spaces are built with.
import {
  eventDecisionSeedTriggerDdl,
  eventSliceTablesDdl,
} from '../spaces/event-slices.it-fixture';
import '../spaces/review-cohort.it-fixture';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { AssociationsController } from './associations.controller';
import { AssociationsService } from './associations.service';
import { Association } from './entities/association.entity';
import { AssociationCalendarEvent } from './entities/association-calendar-event.entity';
import { AssociationCalendarEventCoOwner } from './entities/association-calendar-event-co-owner.entity';
import { AssociationMember, AssociationPermissionFlag } from './entities/association-member.entity';
import { Form } from '../forms/entities/form.entity';
import { Submission } from '../forms/entities/submission.entity';
import { FormSeatHold } from '../forms/entities/form-seat-hold.entity';
import { createPostNotificationsTable } from '../posts/post-notifications.it-schema';
import { testGridService } from '../grid/grid.fixture';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (file: string) => readFileSync(join(__dirname, '..', 'migrations', file), 'utf8');

const SE = 'saint-etienne';
const GA = 'gardanne';
const N = '00000000-0000-4000-8000-0000000a1001'; // ICM x Saint-Etienne
const G = '00000000-0000-4000-8000-0000000a1002'; // the whole Gardanne campus

const E_OK = '00000000-0000-4000-8000-0000000ae001';
const E_OUT = '00000000-0000-4000-8000-0000000ae002';
const E_OLD = '00000000-0000-4000-8000-0000000ae003';
const E_COORG = '00000000-0000-4000-8000-0000000ae004';
const E_NEUTRAL = '00000000-0000-4000-8000-0000000ae005';
const E_MULTI = '00000000-0000-4000-8000-0000000ae006';
const E_PENDING = '00000000-0000-4000-8000-0000000ae007';

maybe('one agenda event by id against PostgreSQL', () => {
  const schema = `event_by_id_it_${Math.random().toString(36).slice(2, 10)}`;
  const previousKey = process.env.AGENDA_SIGNING_KEY;
  let admin: Client;
  let ds: DataSource;
  let controller: AssociationsController;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

  /** The event as `reader` is served it, or null on the 404. */
  async function opened(eventId: string, reader: string) {
    try {
      return (await controller.calendarEventById(eventId, reader)) as {
        id: string;
        associationName: string;
      };
    } catch (err) {
      expect((err as Error).message).toBe('Event not found');
      return null;
    }
  }

  beforeAll(async () => {
    process.env.AGENDA_SIGNING_KEY = 'event-by-id-it-key-0123456789abcdef0123456789';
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
    await ds.synchronize();
    await q(`
      CREATE TABLE users (id varchar(255) PRIMARY KEY, admin boolean NOT NULL DEFAULT false,
        campus varchar(32), cursus jsonb NOT NULL DEFAULT '[]', promo int, posts text[] NOT NULL DEFAULT '{}');
      CREATE TABLE posts (id uuid PRIMARY KEY);
      ALTER TABLE associations ADD COLUMN "isBDE" boolean NOT NULL DEFAULT false;
    `);
    await createPostNotificationsTable(q);
    for (const [id, name] of [
      [N, 'Narrow'],
      [G, 'Gardanne club'],
    ]) {
      await q(
        `INSERT INTO associations (id, name, slug, type, "createdBy") VALUES ($1, $2, $3, 'association', 'it')`,
        [id, name, name.toLowerCase().replace(/ /g, '-')]
      );
    }
    // 249 and 250 are the tables every agenda read asks (the registration marker), as production has them.
    for (const file of [
      '071_spaces.sql',
      '078_read_grants.sql',
      '132_read_grant_readers.sql',
      '249_calendar_event_recurrence.sql',
      '250_event_participation.sql',
    ]) {
      await q(migration(file));
    }
    // The per-slice agenda tables, and the seeding trigger that decides what a bare `status` write meant (WP-E).
    await q(eventSliceTablesDdl());
    await q(eventDecisionSeedTriggerDdl());
    // 071 gave every association (ICM, saint-etienne); G is the whole Gardanne campus.
    await q(`DELETE FROM association_audiences WHERE "associationId" = $1`, [G]);
    await q(
      `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, NULL, $2)`,
      [G, GA]
    );
    const cursus = JSON.stringify([{ formation: 'ICM', promo: 2024 }]);
    await q(
      `INSERT INTO users (id, campus, cursus, promo) VALUES ('si', $1, $2, 2024), ('prop', $1, $2, 2024)`,
      [SE, cursus]
    );
    await q(
      `INSERT INTO association_members ("associationId", "userId", role, permissions)
         VALUES ($1, 'prop', 'member', $2)`,
      [N, AssociationPermissionFlag.PROPOSE_EVENT]
    );
    const soon = new Date(Date.now() + 7 * 24 * 3600 * 1000);
    const day = 24 * 3600 * 1000;
    const rows: [string, string, string | Date, Date | null, string, string][] = [
      // An instant stored with MICROSECONDS: a JS Date cannot hold them.
      [E_OK, N, '2099-06-01T18:00:00.123456Z', null, 'validated', 'association'],
      [E_OUT, G, soon, null, 'validated', 'association'],
      [E_OLD, N, '2020-01-01T10:00:00Z', null, 'validated', 'association'],
      [E_COORG, G, soon, null, 'validated', 'association'],
      [E_NEUTRAL, N, soon, null, 'validated', 'neutral'],
      [
        E_MULTI,
        N,
        new Date(Date.now() - day),
        new Date(Date.now() + 3 * day),
        'validated',
        'association',
      ],
      [E_PENDING, N, soon, null, 'pending', 'association'],
    ];
    for (const [id, owner, startsAt, endsAt, status, presentation] of rows) {
      await q(
        `INSERT INTO association_calendar_events (id, "associationId", title, "startsAt", "endsAt", "createdBy", status, presentation)
           VALUES ($1, $2, 'Evening', $3, $4, 'it', $5, $6)`,
        [id, owner, startsAt, endsAt, status, presentation]
      );
    }
    // N is an ACCEPTED co-organiser of G's event: that row exists only once accepted.
    await q(
      `INSERT INTO association_calendar_event_co_owners (event_id, association_id) VALUES ($1, $2)`,
      [E_COORG, N]
    );

    const none = {} as never;
    const redis = {
      incr: () => Promise.resolve(1),
      deleteByPattern: () => Promise.resolve(0),
    } as never;
    const service = new AssociationsService(
      ds.getRepository(Association),
      ds.getRepository(AssociationMember),
      ds.getRepository(AssociationCalendarEvent),
      ds.getRepository(AssociationCalendarEventCoOwner),
      none,
      none,
      none,
      ds.getRepository(Form),
      none,
      redis,
      none,
      none,
      none,
      { enabled: () => false, tell: async () => 0 } as never
    );
    controller = new AssociationsController(
      service,
      none,
      none,
      none,
      none,
      none,
      none,
      testGridService()
    );
  });

  afterAll(async () => {
    if (previousKey === undefined) delete process.env.AGENDA_SIGNING_KEY;
    else process.env.AGENDA_SIGNING_KEY = previousKey;
    if (ds?.isInitialized) await ds.destroy();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  });

  it('serves an event of the reader own space, even stored with microseconds', async () => {
    expect((await opened(E_OK, 'si'))?.id).toBe(E_OK);
  });

  it('answers the same 404 for an event out of the reader space and for one the promo cutoff hides', async () => {
    expect(await opened(E_OUT, 'si')).toBeNull();
    expect(await opened(E_OLD, 'si')).toBeNull();
  });

  it('answers the same 404 for an event that does not exist', async () => {
    expect(await opened('00000000-0000-4000-8000-0000000ae999', 'si')).toBeNull();
  });

  it('opens a door through an accepted co-organiser', async () => {
    expect((await opened(E_COORG, 'si'))?.id).toBe(E_COORG);
  });

  it('masks a neutral event to a reader who does not steward it', async () => {
    const ev = await opened(E_NEUTRAL, 'si');
    expect(ev?.id).toBe(E_NEUTRAL);
    expect(ev?.associationName).toBe('');
  });

  it('finds a multi-day event that started before today', async () => {
    expect((await opened(E_MULTI, 'si'))?.id).toBe(E_MULTI);
  });

  it('shows a pending event to a proposer and refuses it to anyone else', async () => {
    expect((await opened(E_PENDING, 'prop'))?.id).toBe(E_PENDING);
    expect(await opened(E_PENDING, 'si')).toBeNull();
  });
});
