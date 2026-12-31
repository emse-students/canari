/**
 * THE DEV SEED, CHECKED AGAINST THE ENTITIES IT LANDS IN AND AGAINST THE PROMISE IT MAKES.
 *
 * Every assertion here stands in for a failure that would otherwise surface on the box, mid-reset,
 * inside the transaction that has just truncated dev - which rolls back cleanly, but only tells
 * you after the fact and only on the estate. So the questions are asked on the pull request:
 *
 *   - is the committed `infrastructure/dev/seed.sql` what the generator produces, every time;
 *   - is every person, association and address in it visibly fake;
 *   - does every reference inside the set point at a row the set contains;
 *   - does the SQL name only tables and columns the ENTITIES declare, give every column an INSERT
 *     cannot omit, and use only the values a closed type allows - derived by parsing the entity
 *     files, so a renamed column fails here and not on dev;
 *   - does every row satisfy every CHECK the entities and the migrations put on its table.
 *
 * Run by `make test-ci-scripts`: `bun test ./tools/dev-seed/`.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error a plain module shared with the CI script tests, no declaration file
import { seededGrid } from '../../.github/scripts/tests/campus-grid-seed.mjs';
import { entityFiles, normalizeCheck, parseEntityFile, readChecks, readSchema } from './entities';
import {
  REPO_ROOT,
  SEED_EMAIL_DOMAIN,
  SEED_MARKER,
  SEED_SQL_PATH,
  type SeedRows,
  type SqlValue,
  buildSeed,
  renderSql,
  userId,
} from './seed';

const rows: SeedRows = buildSeed();
const schema = readSchema(REPO_ROOT);

/** Every string value anywhere in the seed, JSON included, for the "is it fake" sweeps. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') {
    if ('expr' in value) return [];
    return Object.values(value).flatMap(strings);
  }
  return [];
}

const ids = (table: string, column = 'id') => new Set(rows[table].map((r) => r[column]));

describe('determinism', () => {
  test('two renders are byte-identical', () => {
    expect(renderSql(buildSeed())).toBe(renderSql(buildSeed()));
  });

  test('the committed seed.sql is the generator output (run `bun tools/dev-seed/seed.ts --write`)', () => {
    const committed = readFileSync(join(REPO_ROOT, SEED_SQL_PATH), 'utf8').replace(/\r\n/g, '\n');
    expect(committed).toBe(renderSql(rows));
  });

  test('no clock and no randomness reach the SQL: every time is relative to now()', () => {
    const sql = renderSql(rows);
    expect(sql).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    for (const value of Object.values(rows)
      .flat()
      .flatMap((r) => Object.values(r))) {
      if (value && typeof value === 'object' && 'expr' in value) {
        expect(value.expr).toMatch(
          /^(now\(\) - interval '\d+ days \d+ hours'|date_trunc\('day', now\(\)\) \+ interval '\d+ days \d+ hours')$/
        );
      }
    }
  });
});

describe('the SQL is data and nothing else', () => {
  const sql = renderSql(rows);
  const code = sql
    .split('\n')
    .filter((l) => !l.startsWith('--'))
    .join('\n')
    .replace(/'(?:[^']|'')*'/g, "''");

  test('it carries no transaction control and no statement but INSERT', () => {
    expect(code).not.toMatch(
      /\b(BEGIN|COMMIT|ROLLBACK|TRUNCATE|DELETE|UPDATE|DROP|ALTER|CREATE|GRANT|COPY)\b/i
    );
    const statements = code
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const s of statements) expect(s.startsWith('INSERT INTO "')).toBe(true);
  });

  test('the header the reset script reads matches the rows', () => {
    expect(sql).toContain(`-- seed-users: ${rows.users.length}\n`);
    expect(sql).toContain(`-- seed-marker: ${SEED_MARKER}\n`);
    expect(sql).toContain(`-- seed-tables: ${Object.keys(rows).join(' ')}\n`);
  });

  test('no media, no push token, nothing under MLS', () => {
    const forbidden =
      /^(push_token|key_package|one_time_key_package|dm_|mls_|queued_message|channel|workspace|pin_verifier|revoked_device|device_signature_key|auth_sessions)/;
    for (const table of Object.keys(rows)) expect(table).not.toMatch(forbidden);
    for (const list of Object.values(rows)) {
      for (const row of list) {
        for (const column of Object.keys(row)) {
          expect(column.toLowerCase()).not.toMatch(/media|logourl|imageurl|attachments|images/);
        }
      }
    }
  });
});

describe('every person and every address is fake', () => {
  test('every user carries the marker as the end of the last name and of the display name', () => {
    expect(rows.users.length).toBeGreaterThan(0);
    for (const u of rows.users) {
      expect(String(u.lastName)).toEndWith(SEED_MARKER);
      expect(String(u.displayName)).toEndWith(` ${SEED_MARKER}`);
      expect(String(u.displayName)).toBe(`${u.firstName} ${u.lastName}`);
    }
  });

  test('the family names sort differently from the given names, so a family-name sort discriminates', () => {
    const byGiven = [...rows.users].sort((a, b) =>
      String(a.firstName).localeCompare(String(b.firstName))
    );
    const byFamily = [...rows.users].sort(
      (a, b) =>
        String(a.lastName).localeCompare(String(b.lastName)) ||
        String(a.firstName).localeCompare(String(b.firstName))
    );
    expect(byFamily.map((u) => u.id)).not.toEqual(byGiven.map((u) => u.id));
    // Alice, Bruno and Chloe: given order A < B < C, family order reversed.
    const ranks = ['alice', 'bruno', 'chloe'].map((k) =>
      byFamily.findIndex((u) => u.id === userId(k))
    );
    expect(ranks[0]).toBeGreaterThan(ranks[1]);
    expect(ranks[1]).toBeGreaterThan(ranks[2]);
  });

  test('every user id is the sha256 derivation of a public key, in the shape mentions expect', () => {
    for (const u of rows.users) expect(String(u.id)).toMatch(/^[0-9a-f]{64}$/);
    expect(rows.users[0].id).toBe(userId('alice'));
  });

  test('every association name says it is fictional', () => {
    for (const a of rows.associations) expect(String(a.name)).toMatch(/Fictif|Fictive/);
  });

  test('every e-mail anywhere is on the reserved, never-resolving domain', () => {
    const emails = Object.values(rows)
      .flat()
      .flatMap((r) => strings(r))
      .flatMap((s) => s.match(/[^\s@'"]+@[^\s@'"]+/g) ?? []);
    expect(emails.length).toBeGreaterThan(0);
    for (const e of emails) expect(e).toEndWith(`@${SEED_EMAIL_DOMAIN}`);
  });

  test('no EMSE address and no real-looking school domain', () => {
    for (const s of Object.values(rows)
      .flat()
      .flatMap((r) => strings(r))) {
      expect(s.toLowerCase()).not.toMatch(/emse\.fr|mines-stetienne|rootz/);
    }
  });
});

describe('references inside the set resolve', () => {
  const users = ids('users');
  const associations = ids('associations');
  const fks: [string, string, Set<unknown>, boolean][] = [
    ['associations', 'createdBy', users, false],
    ['association_audiences', 'associationId', associations, false],
    ['spaces', 'bdeAssociationId', associations, true],
    ['association_members', 'associationId', associations, false],
    ['association_members', 'userId', users, false],
    ['association_follows', 'followerUserId', users, false],
    ['association_follows', 'associationId', associations, false],
    ['user_follows', 'followerUserId', users, false],
    ['user_follows', 'followedUserId', users, false],
    ['association_calendar_events', 'associationId', associations, false],
    ['association_calendar_events', 'createdBy', users, false],
    ['association_calendar_events', 'validatedBy', users, true],
    ['posts', 'authorId', users, false],
    ['posts', 'associationId', associations, true],
  ];
  for (const [table, column, target, nullable] of fks) {
    test(`${table}.${column}`, () => {
      for (const row of rows[table]) {
        const value = row[column];
        if (value === null && nullable) continue;
        expect(target.has(value)).toBe(true);
      }
    });
  }

  test('ids are unique per table, and unique keys hold', () => {
    for (const [table, list] of Object.entries(rows)) {
      expect(new Set(list.map((r) => r.id)).size).toBe(list.length);
      void table;
    }
    expect(ids('associations', 'slug').size).toBe(rows.associations.length);
    const pairs = (t: string, a: string, b: string) =>
      new Set(rows[t].map((r) => `${r[a]}|${r[b]}`));
    expect(pairs('association_members', 'associationId', 'userId').size).toBe(
      rows.association_members.length
    );
    expect(pairs('spaces', 'formation', 'campus').size).toBe(6);
  });

  // `spaces` has a FOREIGN KEY on `formation_campuses` (FK_spaces_couple). The seed does not fill that
  // table: migrations 247 then 248 leave exactly six couples, and a space for any other couple makes the
  // reset violate the key and roll back every time once 248 is applied on dev.
  test('every seeded space is a couple that survives migrations 247 and 248', () => {
    const grid = seededGrid(
      readFileSync(
        join(REPO_ROOT, 'apps/social-service/src/migrations/247_campus_formation_grid.sql'),
        'utf8'
      ),
      readFileSync(
        join(REPO_ROOT, 'apps/social-service/src/migrations/248_remove_nonexistent_couples.sql'),
        'utf8'
      )
    );
    const kept = new Set(
      grid.formations.flatMap((f: { slug: string; campuses: string[] }) =>
        f.campuses.map((c) => `${f.slug}|${c}`)
      )
    );
    expect(kept.size).toBe(6);
    const seeded = rows.spaces.map((r) => `${r.formation}|${r.campus}`);
    expect(seeded.filter((couple) => !kept.has(couple))).toEqual([]);
    expect(new Set(seeded)).toEqual(kept);
  });
});

/** A seeded value that is present and not NULL; an expression (`now() - ...`) is never NULL. */
const given = (v: SqlValue | undefined) => v !== null && v !== undefined;
const oneOf =
  (column: string, values: string[], nullable = false) =>
  (row: Record<string, SqlValue>) =>
    nullable && !given(row[column]) ? true : values.includes(row[column] as string);
/** An institution's ticked spaces (posts 162, events 165): absent, or a non-empty array. */
const reachSpacesShapeHolds = (r: Record<string, SqlValue>) => {
  if (!given(r.reachSpaces)) return true;
  const v = typeof r.reachSpaces === 'string' ? JSON.parse(r.reachSpaces) : r.reachSpaces;
  return Array.isArray(v) && v.length > 0;
};
/** A retention duration in days (core 025): left out, it takes its in-range column default. */
const daysWithin =
  (column: string, min: number, max: number) => (row: Record<string, SqlValue>) => {
    const v = row[column];
    return !given(v) || (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max);
  };
const FORMATIONS = ['ICM', 'ISMIN', 'FISA', 'PDIS', 'Autre'];
const CAMPUSES = ['saint-etienne', 'gardanne'];

/**
 * EVERY CHECK ON A SEEDED TABLE, RESTATED AS WHAT IT REQUIRES OF A ROW. `readChecks` finds them
 * in the entities and the migrations; one with no entry here fails, so a new constraint is met on
 * the pull request that adds it and never by the dev reset rolling back on the box. A column the
 * seed leaves out takes its column default, written next to the predicate that reads it.
 *
 * Each entry also carries the expression it was written against (`sql`, compared through
 * `normalizeCheck`): a migration that drops a constraint and adds it back under the SAME name with
 * a different meaning fails here too, rather than passing on a predicate that restates the old one.
 */
type CheckPredicate = { sql: string; holds: (row: Record<string, SqlValue>) => boolean };
const CHECK_PREDICATES: Record<string, CheckPredicate> = {
  CHK_association_audiences_campus: {
    sql: "campus IS NULL OR campus IN ('saint-etienne', 'gardanne')",
    holds: oneOf('campus', CAMPUSES, true),
  },
  CHK_association_audiences_formation: {
    sql: "formation IS NULL OR formation IN ('ICM', 'ISMIN', 'FISA', 'PDIS', 'Autre')",
    holds: oneOf('formation', FORMATIONS, true),
  },
  CHK_associations_type: {
    sql: "type IN ('association', 'list', 'institution')",
    holds: oneOf('type', ['association', 'list', 'institution']),
  },
  // A BDE's colour for its neutral events (social 171): left out, it is NULL (no default).
  associations_neutral_event_colour_check: {
    sql: `"neutralEventColor" IS NULL OR "neutralEventColor" ~ '^#[0-9A-Fa-f]{6}$'`,
    holds: (r) =>
      !given(r.neutralEventColor) || /^#[0-9A-Fa-f]{6}$/.test(String(r.neutralEventColor)),
  },
  // The participation of an event (social 250): a seeded event takes the defaults ('none', no limit),
  // so the row holds as long as it names no other mode and no limit.
  association_calendar_events_participation_chk: {
    sql: `"participationMode" IN ('none', 'simple', 'form')
  AND ("participantLimit" IS NULL OR ("participationMode" = 'simple' AND "participantLimit" >= 1))`,
    holds: (r) =>
      (!given(r.participationMode) ||
        ['none', 'simple', 'form'].includes(String(r.participationMode))) &&
      (!given(r.participantLimit) ||
        (r.participationMode === 'simple' && Number(r.participantLimit) >= 1)),
  },
  CHK_platform_config_calls_mode: {
    sql: "calls_mode IN ('off', 'audio', 'audio_video')",
    holds: oneOf('calls_mode', ['off', 'audio', 'audio_video']),
  },
  CHK_platform_config_lives_mode: {
    sql: "lives_mode IN ('off', 'on')",
    holds: oneOf('lives_mode', ['off', 'on']),
  },
  CHK_platform_config_checkpoint_skip_mode: {
    sql: "checkpoint_skip_mode IN ('off', 'on')",
    holds: oneOf('checkpoint_skip_mode', ['off', 'on']),
  },
  CHK_platform_config_call_answer_unlock_mode: {
    sql: "call_answer_unlock_mode IN ('off', 'on')",
    holds: oneOf('call_answer_unlock_mode', ['off', 'on']),
  },
  CHK_platform_config_mail_mode: {
    sql: "mail_mode IN ('off', 'on')",
    holds: oneOf('mail_mode', ['off', 'on']),
  },
  CHK_platform_config_group_calls_mode: {
    sql: "group_calls_mode IN ('off', 'mesh')",
    // Unmapped and no longer seeded (the column keeps its DB default `off` until its held drop):
    // absent holds, a stated value must still fit.
    holds: oneOf('group_calls_mode', ['off', 'mesh'], true),
  },
  CHK_platform_config_admission_gate_mode: {
    sql: "admission_gate_mode IN ('count', 'refuse')",
    holds: oneOf('admission_gate_mode', ['count', 'refuse'], true),
  },
  CHK_platform_config_call_relay: {
    sql: "call_relay IN ('none', 'call-service', 'cloudflare')",
    holds: oneOf('call_relay', ['none', 'call-service', 'cloudflare']),
  },
  CHK_platform_config_retention_reel_days: {
    sql: 'retention_reel_days BETWEEN 1 AND 3650',
    holds: daysWithin('retention_reel_days', 1, 3650),
  },
  CHK_platform_config_retention_live_replay_days: {
    sql: 'retention_live_replay_days BETWEEN 1 AND 365',
    holds: daysWithin('retention_live_replay_days', 1, 365),
  },
  CHK_platform_config_retention_chat_reel_days: {
    sql: 'retention_chat_reel_days BETWEEN 1 AND 365',
    holds: daysWithin('retention_chat_reel_days', 1, 365),
  },
  CHK_platform_config_retention_idle_file_days: {
    sql: 'retention_idle_file_days BETWEEN 1 AND 3650',
    holds: daysWithin('retention_idle_file_days', 1, 3650),
  },
  CHK_platform_config_retention_channel_message_days: {
    sql: 'retention_channel_message_days BETWEEN 365 AND 3650',
    holds: daysWithin('retention_channel_message_days', 365, 3650),
  },
  CHK_platform_config_retention_channel_tombstone_days: {
    sql: 'retention_channel_tombstone_days BETWEEN 1 AND 365',
    holds: daysWithin('retention_channel_tombstone_days', 1, 365),
  },
  CHK_platform_config_retention_notification_days: {
    sql: 'retention_notification_days BETWEEN 1 AND 3650',
    holds: daysWithin('retention_notification_days', 1, 3650),
  },
  CHK_platform_config_retention_opening_reminder_days: {
    sql: 'retention_opening_reminder_days BETWEEN 1 AND 365',
    holds: daysWithin('retention_opening_reminder_days', 1, 365),
  },
  CHK_platform_config_retention_handled_report_days: {
    sql: 'retention_handled_report_days BETWEEN 90 AND 3650',
    holds: daysWithin('retention_handled_report_days', 90, 3650),
  },
  CHK_platform_config_retention_live_cut_days: {
    sql: 'retention_live_cut_days BETWEEN 90 AND 3650',
    holds: daysWithin('retention_live_cut_days', 90, 3650),
  },
  CHK_platform_config_retention_booking_days: {
    sql: 'retention_booking_days BETWEEN 30 AND 3650',
    holds: daysWithin('retention_booking_days', 30, 3650),
  },
  CHK_platform_config_retention_queued_message_days: {
    sql: 'retention_queued_message_days BETWEEN 90 AND 3650',
    holds: daysWithin('retention_queued_message_days', 90, 3650),
  },
  CHK_platform_config_retention_commit_log_days: {
    sql: 'retention_commit_log_days BETWEEN 90 AND 3650',
    holds: daysWithin('retention_commit_log_days', 90, 3650),
  },
  CHK_platform_config_media_max_mb: {
    sql: 'media_max_mb BETWEEN 10 AND 1000',
    holds: daysWithin('media_max_mb', 10, 1000),
  },
  CHK_spaces_campus: {
    sql: "campus IN ('saint-etienne', 'gardanne')",
    holds: oneOf('campus', CAMPUSES),
  },
  CHK_spaces_formation: {
    sql: "formation IN ('ICM', 'ISMIN', 'FISA', 'PDIS', 'Autre')",
    holds: oneOf('formation', FORMATIONS),
  },
  // `status` defaults to 'pending' since migration 114.
  CHK_user_follows_status: {
    sql: "status IN ('pending', 'accepted')",
    holds: (r) => ['pending', 'accepted'].includes((r.status ?? 'pending') as string),
  },
  CHK_user_follows_accepted_at: {
    sql: `status <> 'accepted' OR "acceptedAt" IS NOT NULL`,
    holds: (r) => (r.status ?? 'pending') !== 'accepted' || given(r.acceptedAt),
  },
  // `studentsOnly` defaults to false since migration 133.
  CHK_posts_students_only_entity: {
    sql: `NOT "studentsOnly" OR "associationId" IS NOT NULL`,
    holds: (r) => r.studentsOnly !== true || given(r.associationId),
  },
  // `reachPublic` and `reachSpaces` default to NULL since migration 162; the seed writes no reach.
  CHK_posts_reach_public: {
    sql: `"reachPublic" IS NULL OR "reachPublic" IN ('all', 'students', 'staff')`,
    holds: oneOf('reachPublic', ['all', 'students', 'staff'], true),
  },
  CHK_posts_reach_together: {
    sql: `("reachPublic" IS NULL) = ("reachSpaces" IS NULL)
    AND ("reachPublic" IS NULL OR "associationId" IS NOT NULL)`,
    holds: (r) =>
      given(r.reachPublic) === given(r.reachSpaces) &&
      (!given(r.reachPublic) || given(r.associationId)),
  },
  CHK_posts_reach_spaces_shape: {
    sql: `"reachSpaces" IS NULL
    OR CASE WHEN jsonb_typeof("reachSpaces") = 'array'
         THEN jsonb_array_length("reachSpaces") > 0 ELSE false END`,
    holds: reachSpacesShapeHolds,
  },
  // `presentation` defaults to 'association' since migration 144; the seed files no neutral event.
  association_calendar_events_presentation_check: {
    sql: "presentation IN ('association', 'neutral')",
    holds: oneOf('presentation', ['association', 'neutral'], true),
  },
  // An institution event's reach (migration 165) mirrors the posts' columns; the seed writes none.
  CHK_calendar_events_reach_public: {
    sql: `"reachPublic" IS NULL OR "reachPublic" IN ('all', 'students', 'staff')`,
    holds: oneOf('reachPublic', ['all', 'students', 'staff'], true),
  },
  CHK_calendar_events_reach_together: {
    sql: `("reachPublic" IS NULL) = ("reachSpaces" IS NULL)`,
    holds: (r) => given(r.reachPublic) === given(r.reachSpaces),
  },
  CHK_calendar_events_reach_spaces_shape: {
    sql: `"reachSpaces" IS NULL
    OR CASE WHEN jsonb_typeof("reachSpaces") = 'array'
         THEN jsonb_array_length("reachSpaces") > 0 ELSE false END`,
    holds: reachSpacesShapeHolds,
  },
  association_calendar_events_neutral_no_form_check: {
    sql: `presentation <> 'neutral' OR "linkedFormId" IS NULL`,
    holds: (r) => (r.presentation ?? 'association') !== 'neutral' || !given(r.linkedFormId),
  },
  // A series (migration 249) carries its rule and its end date together; the seed files no series.
  association_calendar_events_recurrence_pair_check: {
    sql: `(recurrence IS NULL) = ("recurrenceUntil" IS NULL)`,
    holds: (r) => given(r.recurrence) === given(r.recurrenceUntil),
  },
  // `kind` defaults to 'post'.
  posts_kind_shape: {
    sql: `(kind = 'post' AND "durationMs" IS NULL AND "expiresAt" IS NULL AND "liveId" IS NULL)
       OR (kind = 'reel' AND ("durationMs" IS NULL OR "durationMs" > 0) AND "expiresAt" IS NOT NULL
           AND "liveId" IS NULL)
       OR (kind = 'replay' AND "durationMs" IS NOT NULL AND "durationMs" > 0 AND "expiresAt" IS NOT NULL
           AND "liveId" IS NOT NULL)`,
    holds: (r) => {
      const kind = r.kind ?? 'post';
      if (kind === 'post') return !given(r.durationMs) && !given(r.expiresAt) && !given(r.liveId);
      const timed = typeof r.durationMs === 'number' && r.durationMs > 0 && given(r.expiresAt);
      // A reel may carry no length: the posts held migration 176 converted (nobody declared one).
      if (kind === 'reel') {
        const length =
          !given(r.durationMs) || (typeof r.durationMs === 'number' && r.durationMs > 0);
        return length && given(r.expiresAt) && !given(r.liveId);
      }
      return kind === 'replay' && timed && given(r.liveId);
    },
  },
};
const checks = readChecks(REPO_ROOT);

describe('the SQL fits the schema the entities declare', () => {
  test('the check reader finds both kinds of declaration, so an empty list cannot pass', () => {
    const names = new Set(checks.map((c) => c.name));
    // An entity `@Check` and a migration-only constraint.
    expect(names.has('CHK_user_follows_accepted_at')).toBe(true);
    expect(names.has('posts_kind_shape')).toBe(true);
  });

  test('the parser reads every entity file it is given, so an empty schema cannot pass', () => {
    const files = entityFiles(REPO_ROOT);
    expect(files.length).toBeGreaterThan(50);
    const parsed = files.map((f) => parseEntityFile(REPO_ROOT, f)).filter(Boolean);
    expect(parsed.length).toBe(files.length);
    expect(schema.get('users')?.columns.has('lastName')).toBe(true);
    // The decorator, not the property, names the column: `post.media` lives in `images`.
    expect(schema.get('posts')?.columns.has('images')).toBe(true);
    expect(schema.get('posts')?.columns.has('media')).toBe(false);
    expect(schema.get('platform_config')?.columns.has('min_client_version')).toBe(true);
  });

  for (const [table, list] of Object.entries(rows)) {
    describe(table, () => {
      const declared = schema.get(table);

      test('is a table an entity declares', () => {
        expect(declared).toBeDefined();
      });

      test('names only declared, insertable columns', () => {
        for (const column of Object.keys(list[0] ?? {})) {
          const c = declared?.columns.get(column);
          expect(c, `${table}.${column} is not declared by ${declared?.file}`).toBeDefined();
          expect(c?.readOnly, `${table}.${column} is insert: false`).toBe(false);
        }
      });

      test('provides every column an INSERT cannot omit', () => {
        const given = new Set(Object.keys(list[0] ?? {}));
        for (const c of declared?.columns.values() ?? []) {
          if (!c.optional) expect(given.has(c.name), `${table}.${c.name} is required`).toBe(true);
        }
      });

      test('satisfies every CHECK the schema puts on it', () => {
        for (const check of checks.filter((c) => c.table === table)) {
          const predicate = CHECK_PREDICATES[check.name];
          expect(
            predicate,
            `${table}: ${check.name} (${check.file}) has no predicate in CHECK_PREDICATES - state what it requires of a seeded row`
          ).toBeDefined();
          expect(
            check.sql,
            `${table}: ${check.name} (${check.file}) no longer reads as its predicate was written - restate it`
          ).toBe(normalizeCheck(predicate?.sql ?? ''));
          for (const row of list) {
            expect(predicate?.holds(row), `${table}.${String(row.id)} breaks ${check.name}`).toBe(
              true
            );
          }
        }
      });

      test('writes only the values a closed type allows', () => {
        for (const row of list) {
          for (const [column, value] of Object.entries(row)) {
            const allowed = declared?.columns.get(column)?.allowed;
            if (!allowed || value === null) continue;
            expect(allowed, `${table}.${column}`).toContain(value as string);
          }
        }
      });
    });
  }
});
