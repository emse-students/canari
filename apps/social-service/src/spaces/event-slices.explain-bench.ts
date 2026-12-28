/**
 * THE COST OF THE PER-SLICE AGENDA, MEASURED (WP-E, reform 4.3 "Cost": "the agenda predicate gains a
 * join on the decisions, keyed by event_id; EXPLAIN owed with WP-E") on a realistic seed.
 *
 * Not an assertion suite: it seeds a school-sized estate, runs migration 261's backfill (timed), then
 * prints `EXPLAIN (ANALYZE, BUFFERS)` of the four statements the change touches - the signed-in
 * agenda, the anonymous selection behind the .ics feed, the validator's pending queue and the badge
 * count - each next to its BASELINE (the same statement with the slice conditions left out), and
 * fails only if one of them exceeds a generous ceiling, so a plan that stops using its index shows.
 * Its name is NOT a `*.spec.ts`, so no suite (CI included) ever selects it: a skipped test is a CI failure,
 * so the benchmark lives outside the pattern and runs by hand only. The plans go to stdout and, when
 * `EVENT_SLICES_EXPLAIN_OUT` names a file, to it:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch \
 *     bun run test -- --testRegex 'explain-bench\.ts$'
 *
 * The seed (all synthetic): 10 spaces of the real grid, 3 governors, 400 associations (60% one couple,
 * 25% a whole campus, 15% two couples), 6 000 students (one couple each), 15 000 memberships, 20 000
 * events over three years (70% validated, 20% pending, 10% rejected), 1 000 of them co-organised.
 */
import { appendFileSync } from 'fs';
import { Client } from 'pg';
import { calendarEventPendingSql } from '../admin-queues/admin-queue-sql';
import {
  EVENT_SLICES_SCHEMA_SQL,
  MIGRATION_261,
  applyReaderMigrations,
  migration,
} from './event-slices.it-fixture';
import { holdsAgendaRightOverEventSql } from './event-slices';
import {
  associationVisibleToUserSql,
  eventReachesSpaceMatchingSql,
  eventVisibleToViewerSql,
} from './reader-spaces';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;
const OUT = process.env.EVENT_SLICES_EXPLAIN_OUT;

maybe('EXPLAIN of the per-slice agenda on a realistic seed', () => {
  const schema = `event_slices_explain_${Math.random().toString(36).slice(2, 10)}`;
  let client: Client;
  const emit = (text: string) => {
    process.stdout.write(`${text}\n`);
    if (OUT) appendFileSync(OUT, `${text}\n`);
  };

  /** Runs EXPLAIN ANALYZE, prints the plan, returns the execution time in ms. */
  const explain = async (label: string, sql: string, params: unknown[]): Promise<number> => {
    const { rows } = await client.query(`EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) ${sql}`, params);
    const lines = rows.map((r) => r['QUERY PLAN'] as string);
    emit(`\n### ${label}\n${lines.join('\n')}`);
    const ms = Number(/Execution Time: ([\d.]+) ms/.exec(lines.join('\n'))?.[1] ?? 'NaN');
    return ms;
  };

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}, public`);
    await client.query(EVENT_SLICES_SCHEMA_SQL);
    await applyReaderMigrations(client);
    await client.query(`
      INSERT INTO associations (id, name, type)
        SELECT gen_random_uuid(), 'asso ' || n, CASE WHEN n <= 3 THEN 'association' ELSE 'association' END
          FROM generate_series(1, 400) n;
      CREATE TEMP TABLE seed_assos AS
        SELECT id, row_number() OVER (ORDER BY name) AS n FROM associations;
      UPDATE spaces SET "bdeAssociationId" = (SELECT id FROM seed_assos WHERE n = 1)
        WHERE campus = 'saint-etienne' AND formation IN ('ICM', 'FISA');
      UPDATE spaces SET "bdeAssociationId" = (SELECT id FROM seed_assos WHERE n = 2)
        WHERE campus = 'gardanne' AND formation = 'ISMIN';
      UPDATE spaces SET "bdeAssociationId" = (SELECT id FROM seed_assos WHERE n = 3)
        WHERE campus = 'saint-etienne' AND formation = 'PDIS';
      -- 60% one couple, 25% a whole campus, 15% two couples.
      INSERT INTO association_audiences ("associationId", formation, campus)
        SELECT a.id, s.formation, s.campus FROM seed_assos a
          JOIN LATERAL (SELECT formation, campus FROM spaces ORDER BY md5(a.n::text || formation || campus) LIMIT 1) s ON true
         WHERE a.n % 20 < 12;
      INSERT INTO association_audiences ("associationId", formation, campus)
        SELECT a.id, NULL, CASE WHEN a.n % 2 = 0 THEN 'saint-etienne' ELSE 'gardanne' END
          FROM seed_assos a WHERE a.n % 20 BETWEEN 12 AND 16;
      INSERT INTO association_audiences ("associationId", formation, campus)
        SELECT a.id, s.formation, s.campus FROM seed_assos a
          JOIN LATERAL (SELECT formation, campus FROM spaces ORDER BY md5(a.n::text || 'two' || formation || campus) LIMIT 2) s ON true
         WHERE a.n % 20 > 16;
      INSERT INTO users (id, campus, cursus)
        SELECT 'u' || n, s.campus, jsonb_build_array(jsonb_build_object('formation', s.formation, 'campus', s.campus))
          FROM generate_series(1, 6000) n
          JOIN LATERAL (SELECT formation, campus FROM spaces ORDER BY md5(n::text || formation || campus) LIMIT 1) s ON true;
      INSERT INTO association_members ("associationId", "userId", permissions)
        SELECT (SELECT id FROM seed_assos WHERE n = 1 + (g % 400)), 'u' || (1 + (g % 6000)), 0
          FROM generate_series(1, 15000) g;
      INSERT INTO association_members ("associationId", "userId", permissions)
        VALUES ((SELECT id FROM seed_assos WHERE n = 1), 'validator-se', 32),
               ((SELECT id FROM seed_assos WHERE n = 2), 'validator-ga', 32);
      INSERT INTO association_calendar_events (id, "associationId", title, "startsAt", status,
          "validatedBy", "validatedAt", "createdAt")
        SELECT gen_random_uuid(), (SELECT id FROM seed_assos WHERE n = 1 + (g % 400)), 'ev ' || g,
               now() - interval '1 year' + (g * interval '79 minutes'),
               CASE WHEN g % 10 < 7 THEN 'validated' WHEN g % 10 < 9 THEN 'pending' ELSE 'rejected' END,
               'seed', now(), now()
          FROM generate_series(1, 20000) g;
      INSERT INTO association_calendar_event_co_owners (event_id, association_id)
        SELECT x.id, (SELECT id FROM seed_assos WHERE n = 1 + (x.rn * 7 % 400))
          FROM (SELECT id, row_number() OVER () AS rn FROM association_calendar_events
                 WHERE title LIKE 'ev %0' LIMIT 1000) x;
    `);
    await client.query(`ANALYZE`);
  }, 120_000);

  afterAll(async () => {
    if (!client) return;
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  });

  it('measures the backfill and the four statements', async () => {
    emit(
      `\n## EXPLAIN of the per-slice agenda (synthetic seed, ${new Date().toISOString().slice(0, 10)})`
    );
    const t0 = Date.now();
    await client.query(migration(MIGRATION_261));
    emit(`\nbackfill of migration 261: ${Date.now() - t0} ms`);
    const counts = (
      await client.query(`SELECT
        (SELECT count(*) FROM association_calendar_events) AS events,
        (SELECT count(*) FROM association_calendar_event_decisions) AS decisions`)
    ).rows[0];
    emit(`events=${counts.events} decisions=${counts.decisions}`);
    await client.query(`ANALYZE`);

    const window = ["now() - interval '90 days'", "now() + interval '365 days'"];
    const base = (where: string) =>
      `SELECT e.id FROM association_calendar_events e WHERE e.status = 'validated'
         AND e."startsAt" BETWEEN ${window[0]} AND ${window[1]} AND ${where}`;

    const times: Record<string, number> = {};
    // 1. The signed-in agenda: a student of ICM x saint-etienne.
    const student = (
      await client.query(
        `SELECT id FROM users WHERE cursus @> '[{"formation":"ICM","campus":"saint-etienne"}]' ORDER BY id LIMIT 1`
      )
    ).rows[0].id;
    times.agendaBaseline = await explain(
      'signed-in agenda - BASELINE (organiser door only, no slice condition)',
      base(
        `EXISTS (SELECT 1 FROM users u WHERE u.id = $1 AND ${associationVisibleToUserSql('e."associationId"', 'u', { readGrants: true })})`
      ),
      [student]
    );
    times.agenda = await explain(
      'signed-in agenda - NEW (per-slice predicate)',
      base(eventVisibleToViewerSql('e', '$1')),
      [student]
    );
    times.agendaPending = await explain(
      'signed-in agenda for a proposer - NEW (includePending: pending slices too)',
      base(eventVisibleToViewerSql('e', '$1', true)),
      [student]
    );
    // 2. The anonymous selection (the .ics feed of a campus).
    times.selection = await explain(
      'anonymous selection (the .ics feed) - NEW',
      base(eventReachesSpaceMatchingSql('e', { campus: '$1', formation: null })),
      ['saint-etienne']
    );
    // 3. The validator's queue.
    times.queueBaseline = await explain(
      'validator queue - BASELINE (status only)',
      `SELECT e.id FROM association_calendar_events e WHERE e.status = 'pending'`,
      []
    );
    times.queue = await explain(
      'validator queue - NEW (pending, or a pending slice; the viewer holds the right over it)',
      `SELECT e.id FROM association_calendar_events e
        WHERE ${calendarEventPendingSql('e')} AND ${holdsAgendaRightOverEventSql('$1', 'e', true)}`,
      ['validator-se']
    );
    // 4. The badge: the same count the page lists.
    times.badge = await explain(
      'queue badge count for a validator - NEW',
      `SELECT count(*) FROM association_calendar_events e
        WHERE ${calendarEventPendingSql('e')} AND ${holdsAgendaRightOverEventSql('$1', 'e', true)}`,
      ['validator-ga']
    );
    emit(`\ntimes (ms): ${JSON.stringify(times)}`);
    for (const [name, ms] of Object.entries(times)) {
      // A generous ceiling (10 s; the seed runs on a laptop container): the point is that a plan which stops using its index shows, not a benchmark.
      expect({ name, ok: ms < 10_000 }).toEqual({ name, ok: true });
    }
  }, 120_000);
});
