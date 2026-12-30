#!/usr/bin/env bun
/**
 * THE BENCH SEATS: WHAT A SIGNED-IN TEST ACCOUNT NEEDS TO OPEN THE SCREENS THE SEED CANNOT GIVE IT.
 *
 * WHY IT IS NOT IN `seed.sql`. The seed is fixed text, loaded by a reset into an empty database. A
 * bench account is not a seeded person: it is created by the app at its first sign-in
 * (`findOrCreateFromOidc`), under its OIDC subject, which a PUBLIC repository must never carry. So
 * the account-bound rows are generated for the subject the lead passes on the command line, and
 * nothing here is committed: the output goes to stdout and from there to dev's database.
 *
 * WHAT IT GRANTS (every row is fictional, every id derived from a public string):
 *   - a seat in `BDE Fictif` holding the flags that open the readings: POST_AS_ASSO (republish a
 *     post as the BDE), PROPOSE_EVENT and VALIDATE_EVENTS (edit an event of the BDE), MODERATE
 *     (the mute dialog of `/admin/moderation`, whose targets are the people of the BDE's space);
 *   - one VALIDATED weekly event of the BDE created by that account, four sessions starting
 *     tomorrow, so the occurrence editor opens on a session with no pending event to validate.
 *   The post to republish needs no row: the `Fanfare Fictive` post of the seed is public to all.
 *   NOT built: a community with a poll composer. A community is MLS (see `seed.ts`): rows without
 *   a key-distribution group are unreadable, so the tester creates one through the product.
 *
 * IDEMPOTENT. Ids are fixed, the seat is `ON CONFLICT DO NOTHING`, and the event is refreshed
 * (`DO UPDATE`) so a second run moves its window to "tomorrow" again. It REFUSES, in SQL, a subject
 * whose `users` row does not exist yet: sign in once first. Dev only: the reset script's own guard
 * (project label `canari-dev`) is the one to reach the database through; nothing here names a host.
 *
 * Usage (on the dev box, `DEV_PG` found by the compose label as in `dev-environment.md`):
 *   bun tools/dev-seed/bench.ts <oidc-subject> | docker exec -i "$DEV_PG" \
 *     sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d auth_db'
 */
import { sqlLiteral, uuid, userId, type SqlValue } from './seed';

/** The BDE flags the readings need, from `AssociationPermissionFlag` (bit numbers asserted by the test). */
export const BENCH_FLAG_BITS = {
  POST_AS_ASSO: 0,
  PROPOSE_EVENT: 1,
  VALIDATE_EVENTS: 5,
  MODERATE: 7,
} as const;

/** What an OIDC subject may look like here: refuses anything that could close a SQL literal. */
export const SUBJECT_PATTERN = /^[A-Za-z0-9_.:@-]{1,255}$/;

/** The role label of the bench seat, so the roster says what the row is. */
export const BENCH_ROLE = "Banc d'essai";

/** The start of the weekly event, tomorrow at 18:00 UTC: a Paris evening, the same calendar day. */
const START = `date_trunc('day', now()) + interval '1 days 18 hours'`;

type Row = Record<string, SqlValue>;

/** The rows granted to `subject`, by table. Throws on a subject that is not a plain identifier. */
export function buildBenchRows(subject: string): Record<string, Row[]> {
  console.error(`[dev-seed] bench rows for a subject of ${subject.length} characters`);
  if (!SUBJECT_PATTERN.test(subject)) {
    throw new Error('the subject must be 1-255 characters of [A-Za-z0-9_.:@-]');
  }
  const bde = uuid('association:bde');
  const permissions = Object.values(BENCH_FLAG_BITS).reduce((sum, bit) => sum + 2 ** bit, 0);
  return {
    association_members: [
      {
        id: uuid(`bench:member:${subject}`),
        associationId: bde,
        userId: subject,
        role: BENCH_ROLE,
        permissions,
        sortOrder: 99,
      },
    ],
    association_calendar_events: [
      {
        id: uuid(`bench:event:${subject}`),
        associationId: bde,
        title: "Séance hebdomadaire fictive (banc d'essai)",
        description: "Série fictive de quatre séances, pour lire l'éditeur d'occurrence.",
        startsAt: { expr: START },
        endsAt: { expr: `${START} + interval '2 hours'` },
        createdBy: subject,
        kind: 'event',
        status: 'validated',
        validatedAt: { expr: `now() - interval '0 days 1 hours'` },
        validatedBy: userId('alice'),
        rejectedAt: null,
        rejectedBy: null,
        rejectionReason: null,
        // The rule is written against the start's own Paris weekday, so the first session is always
        // on a weekday of the rule (RECURRENCE_START_NOT_ON_WEEKDAY otherwise), whenever it runs.
        recurrence: {
          expr: `jsonb_build_object('weekdays', jsonb_build_array(extract(isodow from (${START}) at time zone 'Europe/Paris')::int), 'intervalWeeks', 1, 'until', to_char(((${START}) at time zone 'Europe/Paris')::date + 21, 'YYYY-MM-DD'))`,
        },
        recurrenceUntil: { expr: `((${START}) at time zone 'Europe/Paris')::date + 21` },
      },
    ],
  };
}

/** The SQL for `subject`: a guard that the account exists, then one idempotent INSERT per row. */
export function renderBenchSql(subject: string): string {
  const rows = buildBenchRows(subject);
  const lines = [
    '-- Bench seats for one signed-in dev account. GENERATED by tools/dev-seed/bench.ts, never committed.',
    'BEGIN;',
    // Dev-only guard: the BDE below carries an id derived from the seed's public key and a name only
    // the seed writes, so a database that is not a seeded dev one fails here, before any insert.
    `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM associations WHERE id = ${sqlLiteral(uuid('association:bde'))} AND name = 'BDE Fictif') THEN RAISE EXCEPTION 'not a seeded dev database: the BDE Fictif row is absent'; END IF; END $$;`,
    `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM users WHERE id = ${sqlLiteral(subject)}) THEN RAISE EXCEPTION 'no users row for this subject: sign in on dev once first'; END IF; END $$;`,
  ];
  for (const [table, list] of Object.entries(rows)) {
    for (const row of list) {
      const columns = Object.keys(row);
      const conflict =
        table === 'association_calendar_events'
          ? `ON CONFLICT (id) DO UPDATE SET ${['startsAt', 'endsAt', 'recurrence', 'recurrenceUntil'].map((c) => `"${c}" = EXCLUDED."${c}"`).join(', ')}`
          : 'ON CONFLICT DO NOTHING';
      lines.push(
        `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map((c) => sqlLiteral(row[c])).join(', ')}) ${conflict};`
      );
    }
  }
  lines.push('COMMIT;', '');
  return lines.join('\n');
}

if (import.meta.main) {
  const subject = process.argv[2];
  if (!subject) {
    console.error('usage: bun tools/dev-seed/bench.ts <oidc-subject>');
    process.exit(2);
  }
  process.stdout.write(renderBenchSql(subject));
}
