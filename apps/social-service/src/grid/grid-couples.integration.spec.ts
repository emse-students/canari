/**
 * THE CAMPUS AND FORMATION GRID against a REAL PostgreSQL (WP-D1b, owner decisions of 2026-12-24):
 * migration 247 (the tables, the ten seeded pairs, the foreign keys that replace the CHECKs),
 * migration 248 (HELD: the four non-existent couples removed with their exact rules) and
 * `GridService` (attach, detach with "Autoriser et nettoyer", the outside-grid counters).
 *
 * THE RULE UNDER TEST: removing a couple deletes the audience rules and read grants that name EXACTLY
 * that couple, clears its governor, and KEEPS a rule with a NULL side - it still reaches other couples.
 * Migration 248 and the service are run on the SAME fixtures and must leave the same rows. CONTENT IS
 * NEVER DELETED SILENTLY: a poster map, a month project, a post pin or an institution reach that would
 * lose its LAST space refuses the removal (service: typed 409; migration: RAISE), and migration 248
 * refuses while any account still holds a couple it removes under the LEGACY rule (users.campus plus a
 * cursus entry with no campus key) as under the per-entry campus. Every grid write pushes the grid into
 * MiConnect: a failed push is a typed 502 and the change stays saved.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files:
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- grid-couples.integration
 *
 * Everything happens in a throwaway schema per test, dropped at the end.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import type { RedisService } from '../common/redis/redis.service';
import { BadGatewayException } from '@nestjs/common';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { eventSliceSetupSql } from '../spaces/event-slices.it-fixture';
import { eventSliceValidatedSql } from '../spaces/event-slices';
import { decideSlices, recomputeEventSummary } from '../associations/event-decisions';
import { AssociationsService } from '../associations/associations.service';
import { SpacesService } from '../spaces/spaces.service';
import { Space } from '../spaces/space.entity';
import { AssociationAudience } from '../spaces/association-audience.entity';
import { GRID_PUSH_FAILED, type GridPublisher } from './grid-publisher';
import { GRID_ERROR, GridService } from './grid.service';

jest.unmock('./grid');

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const sql = (file: string) => readFileSync(join(__dirname, '..', 'migrations', file), 'utf8');
const M247 = sql('247_campus_formation_grid.sql');
const M248 = sql('248_remove_nonexistent_couples.sql');

const A1 = '00000000-0000-4000-8000-0000000000a1';
const A2 = '00000000-0000-4000-8000-0000000000a2';
const A3 = '00000000-0000-4000-8000-0000000000a3';
const BDE = '00000000-0000-4000-8000-0000000000b1';
const E1 = '00000000-0000-4000-8000-0000000000e1';
const E2 = '00000000-0000-4000-8000-0000000000e2';
const P1 = '00000000-0000-4000-8000-0000000000f1';
const M1 = '00000000-0000-4000-8000-0000000000c1';
const M2 = '00000000-0000-4000-8000-0000000000c2';

/** The tables a grid change touches, in the shape 071, 078, 129 and 147 left them. */
const PRE_247 = `
  CREATE TABLE associations (id uuid PRIMARY KEY, name text NOT NULL DEFAULT 'a');
  CREATE TABLE users (id varchar(255) PRIMARY KEY, campus varchar(32) NULL,
    cursus jsonb NOT NULL DEFAULT '[]'::jsonb);
  CREATE TABLE spaces (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), formation varchar(16) NOT NULL,
    campus varchar(32) NOT NULL, "openedAt" timestamptz NOT NULL DEFAULT now(),
    "bdeAssociationId" uuid NULL REFERENCES associations (id) ON DELETE SET NULL,
    CONSTRAINT "UQ_spaces_formation_campus" UNIQUE (formation, campus),
    CONSTRAINT "CHK_spaces_formation" CHECK (formation IN ('ICM', 'ISMIN', 'FISA', 'PDIS', 'Autre')),
    CONSTRAINT "CHK_spaces_campus" CHECK (campus IN ('saint-etienne', 'gardanne')));
  CREATE TABLE association_audiences (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "associationId" uuid NOT NULL REFERENCES associations (id) ON DELETE CASCADE,
    formation varchar(16) NULL, campus varchar(32) NULL,
    CONSTRAINT "CHK_association_audiences_formation" CHECK (formation IS NULL OR formation IN ('ICM', 'ISMIN', 'FISA', 'PDIS', 'Autre')),
    CONSTRAINT "CHK_association_audiences_campus" CHECK (campus IS NULL OR campus IN ('saint-etienne', 'gardanne')));
  CREATE UNIQUE INDEX "UQ_association_audiences_rule"
    ON association_audiences ("associationId", COALESCE(formation, ''), COALESCE(campus, ''));
  CREATE TABLE read_grants (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id varchar(255) NOT NULL,
    campus varchar(32) NOT NULL CHECK (campus IN ('saint-etienne', 'gardanne')),
    formation varchar(16) NULL CHECK (formation IS NULL OR formation IN ('ICM', 'ISMIN', 'FISA', 'PDIS', 'Autre')),
    granted_by varchar(255) NOT NULL DEFAULT 'x', created_at timestamptz NOT NULL DEFAULT now());
  CREATE TABLE read_grant_journal (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id varchar(255) NOT NULL,
    campus varchar(32) NOT NULL, formation varchar(16) NULL, action varchar(8) NOT NULL,
    actor varchar(255) NOT NULL, at timestamptz NOT NULL DEFAULT now());
  CREATE TABLE dependency_journal (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), subject_kind varchar(8) NOT NULL,
    subject_id uuid NOT NULL, from_id uuid NULL, to_id uuid NULL, actor varchar(255) NULL,
    source varchar(32) NOT NULL DEFAULT 'admin', at timestamptz NOT NULL DEFAULT now());
  CREATE TABLE poster_projects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "spaceId" uuid NULL REFERENCES spaces (id) ON DELETE RESTRICT);
  CREATE TABLE agenda_subscriptions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "userId" varchar(255) NOT NULL,
    campus varchar(32) NULL, formation varchar(16) NULL, "associationId" uuid NULL,
    "selectionKey" varchar(96) NOT NULL DEFAULT 'k');
  CREATE TABLE calendar_month_projects (id uuid NOT NULL, month char(7) NOT NULL, UNIQUE (id, month));
  CREATE TABLE calendar_month_project_spaces ("projectId" uuid NOT NULL,
    "spaceId" uuid NOT NULL REFERENCES spaces (id) ON DELETE CASCADE, month char(7) NOT NULL,
    PRIMARY KEY ("projectId", "spaceId"));
  CREATE TABLE post_space_pins (post_id uuid NOT NULL,
    space_id uuid NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
    pinned_by varchar(255) NOT NULL DEFAULT 'x', pinned_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (post_id, space_id));
  CREATE TABLE association_calendar_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "reachSpaces" jsonb NULL);
  CREATE TABLE posts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "reachSpaces" jsonb NULL);
  CREATE TABLE forms (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), items jsonb NOT NULL DEFAULT '[]'::jsonb,
    "priceMatrix" jsonb NULL, "submitCondition" jsonb NULL);
  INSERT INTO associations (id) VALUES ('${A1}'), ('${A2}'), ('${A3}'), ('${BDE}');
  INSERT INTO spaces (formation, campus)
    SELECT f, c FROM unnest(ARRAY['ICM', 'ISMIN', 'FISA', 'PDIS', 'Autre']) f
    CROSS JOIN unnest(ARRAY['saint-etienne', 'gardanne']) c;
`;

/** The fixtures of the removal: exact rules to delete, wildcard rules to keep, a governor, grants. */
const FIXTURE = `
  INSERT INTO association_audiences ("associationId", formation, campus) VALUES
    ('${A1}', 'ISMIN', 'saint-etienne'), ('${A2}', 'ISMIN', 'saint-etienne'),
    ('${A1}', 'ICM', 'gardanne'), ('${A3}', 'FISA', 'gardanne'),
    ('${A2}', NULL, 'saint-etienne'), ('${A3}', 'ISMIN', NULL), ('${A1}', NULL, NULL),
    ('${A3}', 'ICM', 'saint-etienne'), ('${A2}', 'ISMIN', 'gardanne');
  INSERT INTO read_grants (user_id, campus, formation) VALUES
    ('u1', 'saint-etienne', 'ISMIN'), ('u2', 'saint-etienne', NULL), ('u3', 'gardanne', 'PDIS');
  UPDATE spaces SET "bdeAssociationId" = '${BDE}'
    WHERE (formation, campus) IN (('ISMIN', 'saint-etienne'), ('ICM', 'saint-etienne'));
  INSERT INTO users (id, campus, cursus) VALUES
    ('s1', 'saint-etienne', '[{"formation":"ICM","promo":2023,"campus":"saint-etienne"}]'),
    ('s2', 'gardanne', '[{"formation":"ISMIN","promo":2023,"campus":"gardanne"},{"formation":"ICM","promo":2020,"campus":"saint-etienne"}]'),
    ('legacy', 'saint-etienne', '[{"formation":"ICM","promo":2022}]'),
    ('mars', 'saint-etienne', '[{"formation":"ICM","promo":2023,"campus":"mars"}]'),
    ('staff', 'saint-etienne', '[]');
  INSERT INTO agenda_subscriptions ("userId", campus, formation, "selectionKey") VALUES
    ('s1', 'saint-etienne', 'ISMIN', 'a'), ('s1', 'saint-etienne', NULL, 'b'), ('s2', 'gardanne', 'ISMIN', 'c');
  INSERT INTO association_calendar_events (id, "reachSpaces") VALUES
    ('${E1}', '[{"formation":"ISMIN","campus":"saint-etienne"},{"formation":"ICM","campus":"saint-etienne"}]'),
    ('${E2}', '[{"formation":"ICM","campus":"saint-etienne"}]');
  INSERT INTO posts (id, "reachSpaces") VALUES
    ('${P1}', '[{"formation":"FISA","campus":"gardanne"},{"formation":"ICM","campus":"saint-etienne"}]');
  INSERT INTO calendar_month_projects (id, month) VALUES ('${M1}', '2026-12');
  INSERT INTO calendar_month_project_spaces ("projectId", "spaceId", month)
    SELECT '${M1}', id, '2026-12' FROM spaces
     WHERE (formation, campus) IN (('ISMIN', 'saint-etienne'), ('ICM', 'saint-etienne'));
  INSERT INTO post_space_pins (post_id, space_id)
    SELECT '${P1}', id FROM spaces WHERE (formation, campus) IN (('FISA', 'gardanne'), ('ICM', 'saint-etienne'));
`;

/** What the two ways of removing the four couples must leave identical. */
const SNAPSHOT = `
  SELECT 'rule' AS kind, "associationId"::text AS a, coalesce(formation, '*') AS f, coalesce(campus, '*') AS c
    FROM association_audiences
  UNION ALL SELECT 'grant', user_id, coalesce(formation, '*'), campus FROM read_grants
  UNION ALL SELECT 'space', coalesce("bdeAssociationId"::text, '-'), formation, campus FROM spaces
  UNION ALL SELECT 'couple', '-', formation, campus FROM formation_campuses
  UNION ALL SELECT 'subscription', "userId", coalesce(formation, '*'), coalesce(campus, '*') FROM agenda_subscriptions
  UNION ALL SELECT 'event-reach', id::text, "reachSpaces"::text, '-' FROM association_calendar_events
  UNION ALL SELECT 'post-reach', id::text, "reachSpaces"::text, '-' FROM posts
  UNION ALL SELECT 'month-link', "projectId"::text, s.formation, s.campus
    FROM calendar_month_project_spaces l JOIN spaces s ON s.id = l."spaceId"
  UNION ALL SELECT 'pin', post_id::text, s.formation, s.campus
    FROM post_space_pins p JOIN spaces s ON s.id = p.space_id
  UNION ALL SELECT 'journal', action, count(*)::text, '-' FROM grid_journal WHERE action NOT LIKE 'miconnect%' GROUP BY action
  ORDER BY 1, 2, 3, 4`;

const FOUR = [
  ['ISMIN', 'saint-etienne'],
  ['ICM', 'gardanne'],
  ['FISA', 'gardanne'],
  ['PDIS', 'gardanne'],
] as const;

maybe('the campus and formation grid against PostgreSQL', () => {
  let admin: Client;
  const schemas: string[] = [];

  /** A fresh schema holding the pre-247 tables, with 247 applied; returns a client set on it. */
  async function fresh(apply247 = true): Promise<{ client: Client; schema: string }> {
    const schema = `grid_it_${Math.random().toString(36).slice(2, 10)}`;
    schemas.push(schema);
    await admin.query(`CREATE SCHEMA ${schema}`);
    const client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`SET search_path TO ${schema}`);
    await client.query(PRE_247);
    await client.query(eventSliceSetupSql());
    if (apply247) await client.query(M247);
    return { client, schema };
  }

  async function service(schema: string): Promise<{
    svc: GridService;
    ds: DataSource;
    publisher: { fail: boolean };
    published: { campuses: unknown[]; formations: { slug: string; campuses: string[] }[] }[];
  }> {
    const ds = new DataSource({
      type: 'postgres',
      url: URL,
      synchronize: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    const redis = {
      incr: async () => 1,
      deleteByPattern: async () => 0,
    } as unknown as RedisService;
    const published: { campuses: unknown[]; formations: { slug: string; campuses: string[] }[] }[] =
      [];
    const publisher = {
      fail: false,
      publish: async (grid: (typeof published)[number]) => {
        if (publisher.fail) {
          throw new BadGatewayException({
            statusCode: 502,
            code: GRID_PUSH_FAILED,
            reason: 'upstream',
          });
        }
        published.push(grid);
        return { pushed: true };
      },
    };
    return {
      svc: new GridService(ds, redis, publisher as unknown as GridPublisher),
      ds,
      publisher,
      published,
    };
  }

  const rows = async (client: Client, q: string) => (await client.query(q)).rows;

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
  });

  afterAll(async () => {
    for (const s of schemas) await admin.query(`DROP SCHEMA IF EXISTS ${s} CASCADE`);
    await admin.end();
  });

  it('247 seeds the ten pairs and the foreign keys refuse a pair that is not a couple', async () => {
    const { client } = await fresh();
    expect(await rows(client, `SELECT count(*)::int AS n FROM formation_campuses`)).toEqual([
      { n: 10 },
    ]);
    // A wildcard side is not checked against the pair key (MATCH SIMPLE) ...
    await client.query(
      `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ('${A1}', 'ICM', NULL), ('${A2}', NULL, 'gardanne')`
    );
    // ... an unknown slug on either side is refused.
    await expect(
      client.query(`INSERT INTO spaces (formation, campus) VALUES ('ICM', 'mars')`)
    ).rejects.toThrow(/FK_spaces_couple/);
    await expect(
      client.query(
        `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ('${A3}', 'MBA', NULL)`
      )
    ).rejects.toThrow(/FK_association_audiences_formation/);
    await expect(
      client.query(`INSERT INTO read_grants (user_id, campus) VALUES ('u', 'mars')`)
    ).rejects.toThrow(/FK_read_grants_campus/);
    // Detaching a couple under a rule that names it exactly is refused by the database itself.
    await client.query(
      `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ('${A3}', 'ICM', 'gardanne')`
    );
    await expect(
      client.query(`DELETE FROM formation_campuses WHERE formation = 'ICM' AND campus = 'gardanne'`)
    ).rejects.toThrow(/FK_association_audiences_couple|FK_spaces_couple/);
    await client.end();
  });

  it('247 is idempotent: a second run changes nothing', async () => {
    const { client } = await fresh();
    await client.query(M247);
    expect(await rows(client, `SELECT count(*)::int AS n FROM formation_campuses`)).toEqual([
      { n: 10 },
    ]);
    await client.end();
  });

  it('248 removes the four couples, deletes EXACT rules and grants, KEEPS wildcard rules, clears the governor', async () => {
    const { client } = await fresh();
    await client.query(FIXTURE);
    await client.query(M248);

    const rules = await rows(
      client,
      `SELECT "associationId"::text AS a, coalesce(formation, '*') AS f, coalesce(campus, '*') AS c
         FROM association_audiences ORDER BY 1, 2, 3`
    );
    // Gone: ISMIN x saint-etienne (two rules), ICM x gardanne, FISA x gardanne.
    // Kept: every wildcard (NULL side), the kept couples ICM x saint-etienne and ISMIN x gardanne.
    expect(rules).toEqual([
      { a: A1, f: '*', c: '*' },
      { a: A2, f: '*', c: 'saint-etienne' },
      { a: A2, f: 'ISMIN', c: 'gardanne' },
      { a: A3, f: 'ICM', c: 'saint-etienne' },
      { a: A3, f: 'ISMIN', c: '*' },
    ]);
    // The grants on the removed couples (ISMIN x saint-etienne, PDIS x gardanne) are revoked; the
    // whole-campus grant stays.
    expect(
      await rows(client, `SELECT user_id, campus, formation FROM read_grants ORDER BY 1`)
    ).toEqual([{ user_id: 'u2', campus: 'saint-etienne', formation: null }]);
    expect(
      await rows(
        client,
        `SELECT campus || ':' || formation AS c FROM formation_campuses ORDER BY 1`
      )
    ).toEqual(
      [
        'gardanne:Autre',
        'gardanne:ISMIN',
        'saint-etienne:Autre',
        'saint-etienne:FISA',
        'saint-etienne:ICM',
        'saint-etienne:PDIS',
      ].map((c) => ({ c }))
    );
    // The governor of the removed ISMIN x saint-etienne is gone with its space; ICM x saint-etienne keeps its.
    expect(
      await rows(
        client,
        `SELECT formation, campus FROM spaces WHERE "bdeAssociationId" IS NOT NULL`
      )
    ).toEqual([{ formation: 'ICM', campus: 'saint-etienne' }]);
    expect(await rows(client, `SELECT count(*)::int AS n FROM spaces`)).toEqual([{ n: 6 }]);
    // The exact agenda subscription goes; the one with a NULL formation and another couple's stay.
    expect(
      await rows(client, `SELECT "selectionKey" AS k FROM agenda_subscriptions ORDER BY 1`)
    ).toEqual([{ k: 'b' }, { k: 'c' }]);
    // A reach that named a removed space AND another keeps the other; one on a kept couple is untouched.
    expect(
      await rows(
        client,
        `SELECT id::text AS id, "reachSpaces" AS r FROM association_calendar_events ORDER BY 1`
      )
    ).toEqual([
      { id: E1, r: [{ formation: 'ICM', campus: 'saint-etienne' }] },
      { id: E2, r: [{ formation: 'ICM', campus: 'saint-etienne' }] },
    ]);
    expect(await rows(client, `SELECT "reachSpaces" AS r FROM posts`)).toEqual([
      { r: [{ formation: 'ICM', campus: 'saint-etienne' }] },
    ]);
    // The month project and the pin survive: another space keeps each, only the link and the pin go.
    expect(await rows(client, `SELECT count(*)::int AS n FROM calendar_month_projects`)).toEqual([
      { n: 1 },
    ]);
    expect(
      await rows(
        client,
        `SELECT s.formation || ':' || s.campus AS s FROM calendar_month_project_spaces l
           JOIN spaces s ON s.id = l."spaceId"`
      )
    ).toEqual([{ s: 'ICM:saint-etienne' }]);
    expect(
      await rows(
        client,
        `SELECT s.formation || ':' || s.campus AS s FROM post_space_pins p JOIN spaces s ON s.id = p.space_id`
      )
    ).toEqual([{ s: 'ICM:saint-etienne' }]);
    // Journaled: four detached couples, the deletions, the cleared governor, the revoked grants, the rest.
    const journal = await rows(
      client,
      `SELECT action, count(*)::int AS n FROM grid_journal WHERE source = 'migration-248' GROUP BY 1 ORDER BY 1`
    );
    expect(journal).toEqual([
      { action: 'couple_detached', n: 4 },
      { action: 'governor_cleared', n: 1 },
      { action: 'grant_revoked', n: 2 },
      { action: 'links_unlinked', n: 2 },
      { action: 'reach_cleaned', n: 2 },
      { action: 'rule_deleted', n: 4 },
      { action: 'subscriptions_deleted', n: 1 },
    ]);
    expect(
      await rows(client, `SELECT from_id::text AS f, to_id, source FROM dependency_journal`)
    ).toEqual([{ f: BDE, to_id: null, source: 'grid' }]);
    // A second run finds no couple: nothing more is written.
    await client.query(M248);
    expect(await rows(client, `SELECT count(*)::int AS n FROM grid_journal`)).toEqual([{ n: 16 }]);
    await client.end();
  });

  describe('248 REFUSES while an account still holds a couple it removes', () => {
    /** Runs 248, expects the refusal, rolls back, and proves nothing was written. */
    async function refused(client: Client, why: RegExp): Promise<void> {
      await expect(client.query(M248)).rejects.toThrow(why);
      await client.query('ROLLBACK');
      expect(await rows(client, `SELECT count(*)::int AS n FROM formation_campuses`)).toEqual([
        { n: 10 },
      ]);
      expect(await rows(client, `SELECT count(*)::int AS n FROM grid_journal`)).toEqual([{ n: 0 }]);
    }

    it('the LEGACY shape: users.campus = gardanne and a cursus entry ICM with no campus key (the production case)', async () => {
      const { client } = await fresh();
      await client.query(FIXTURE);
      await client.query(
        `INSERT INTO users (id, campus, cursus) VALUES ('old', 'gardanne', '[{"formation":"ICM","promo":2022}]')`
      );
      // The per-entry containment an earlier count used reads 0 here: THAT is why it was a gate, not a count.
      expect(
        await rows(
          client,
          `SELECT count(*)::int AS n FROM users
            WHERE cursus @> '[{"formation":"ICM","campus":"gardanne"}]'`
        )
      ).toEqual([{ n: 0 }]);
      await refused(client, /1 account\(s\) still hold the couple ICM:gardanne/);
      // The owner switches the account by hand (an admin profile edit): the migration then runs.
      await client.query(
        `UPDATE users SET campus = 'saint-etienne', cursus = '[{"formation":"ICM","promo":2022,"campus":"saint-etienne"}]'
          WHERE id = 'old'`
      );
      await client.query(M248);
      expect(await rows(client, `SELECT count(*)::int AS n FROM formation_campuses`)).toEqual([
        { n: 6 },
      ]);
      await client.end();
    });

    it('the PER-ENTRY campus, a second entry of a person who also holds a kept couple', async () => {
      const { client } = await fresh();
      await client.query(
        `INSERT INTO users (id, campus, cursus) VALUES
           ('two', 'gardanne', '[{"formation":"ISMIN","campus":"gardanne"},{"formation":"ISMIN","campus":"saint-etienne"}]')`
      );
      await refused(client, /1 account\(s\) still hold the couple ISMIN:saint-etienne/);
      await client.end();
    });

    it('holds nothing: a null campus key, a cursus that is not a list, an entry on a KEPT couple', async () => {
      const { client } = await fresh();
      await client.query(
        `INSERT INTO users (id, campus, cursus) VALUES
           ('n', 'gardanne', '[{"formation":"ICM","campus":null}]'),
           ('o', 'gardanne', '{"formation":"ICM"}'),
           ('k', 'gardanne', '[{"formation":"ISMIN","promo":2024}]'),
           ('s', 'saint-etienne', '[{"formation":"ICM"}]')`
      );
      await client.query(M248);
      expect(await rows(client, `SELECT count(*)::int AS n FROM formation_campuses`)).toEqual([
        { n: 6 },
      ]);
      await client.end();
    });
  });

  describe('248 REFUSES while content would lose its last space', () => {
    const cases: [string, string, RegExp][] = [
      [
        'a poster map',
        `INSERT INTO poster_projects ("spaceId") SELECT id FROM spaces WHERE formation = 'FISA' AND campus = 'gardanne'`,
        /1 poster map\(s\)/,
      ],
      [
        'a month project covering only that space',
        `INSERT INTO calendar_month_projects (id, month) VALUES ('${M1}', '2026-12');
         INSERT INTO calendar_month_project_spaces ("projectId", "spaceId", month)
           SELECT '${M1}', id, '2026-12' FROM spaces WHERE formation = 'FISA' AND campus = 'gardanne'`,
        /1 month project\(s\)/,
      ],
      [
        'a post pinned only in that space',
        `INSERT INTO post_space_pins (post_id, space_id)
           SELECT '${P1}', id FROM spaces WHERE formation = 'PDIS' AND campus = 'gardanne'`,
        /1 pin\(s\)/,
      ],
      [
        'an institution event whose reach is only that space',
        `INSERT INTO association_calendar_events (id, "reachSpaces")
           VALUES ('${E1}', '[{"formation":"ICM","campus":"gardanne"}]')`,
        /1 institution reach\(es\)/,
      ],
      [
        'an institution post whose reach is only that space',
        `INSERT INTO posts (id, "reachSpaces") VALUES ('${P1}', '[{"formation":"ISMIN","campus":"saint-etienne"}]')`,
        /1 institution reach\(es\)/,
      ],
    ];
    it.each(cases)('%s', async (_name, seed, why) => {
      const { client } = await fresh();
      await client.query(seed);
      await expect(client.query(M248)).rejects.toThrow(why);
      await client.query('ROLLBACK');
      expect(await rows(client, `SELECT count(*)::int AS n FROM formation_campuses`)).toEqual([
        { n: 10 },
      ]);
      expect(await rows(client, `SELECT count(*)::int AS n FROM spaces`)).toEqual([{ n: 10 }]);
      await client.end();
    });
  });

  describe('248 gates ALL FOUR couples before it writes anything', () => {
    it('a month project spread over two removed couples is refused, naming the first, and nothing is written', async () => {
      const { client } = await fresh();
      // Each removed space has "another space" for the project, but both are removed: it would be orphaned.
      await client.query(
        `INSERT INTO calendar_month_projects (id, month) VALUES ('${M1}', '2026-12');
         INSERT INTO calendar_month_project_spaces ("projectId", "spaceId", month)
           SELECT '${M1}', id, '2026-12' FROM spaces
            WHERE (formation, campus) IN (('ISMIN', 'saint-etienne'), ('FISA', 'gardanne'))`
      );
      // A rule on the FIRST couple: a per-couple loop would already have deleted it before reaching FISA.
      await client.query(
        `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ('${A1}', 'ISMIN', 'saint-etienne')`
      );
      await expect(client.query(M248)).rejects.toThrow(
        /content would lose its last space on ISMIN:saint-etienne: 0 poster map\(s\), 1 month project\(s\)/
      );
      await client.query('ROLLBACK');
      expect(await rows(client, `SELECT count(*)::int AS n FROM formation_campuses`)).toEqual([
        { n: 10 },
      ]);
      expect(await rows(client, `SELECT count(*)::int AS n FROM association_audiences`)).toEqual([
        { n: 1 },
      ]);
      expect(await rows(client, `SELECT count(*)::int AS n FROM grid_journal`)).toEqual([{ n: 0 }]);
      await client.end();
    });

    it('an institution reach on two removed couples is refused; with a kept space it is cleaned instead', async () => {
      const { client } = await fresh();
      await client.query(
        `INSERT INTO posts (id, "reachSpaces")
           VALUES ('${P1}', '[{"formation":"ICM","campus":"gardanne"},{"formation":"PDIS","campus":"gardanne"}]')`
      );
      await expect(client.query(M248)).rejects.toThrow(
        /content would lose its last space on ICM:gardanne: .* 1 institution reach\(es\)/
      );
      await client.query('ROLLBACK');
      expect(await rows(client, `SELECT count(*)::int AS n FROM formation_campuses`)).toEqual([
        { n: 10 },
      ]);
      await client.query(
        `UPDATE posts SET "reachSpaces" = '[{"formation":"ICM","campus":"gardanne"},{"formation":"PDIS","campus":"gardanne"},{"formation":"Autre","campus":"gardanne"}]'`
      );
      await client.query(M248);
      expect(await rows(client, `SELECT "reachSpaces" AS r FROM posts`)).toEqual([
        { r: [{ formation: 'Autre', campus: 'gardanne' }] },
      ]);
      await client.end();
    });

    it('a pin spread over two removed couples is refused, naming the first, and nothing is written', async () => {
      const { client } = await fresh();
      await client.query(
        `INSERT INTO post_space_pins (post_id, space_id)
           SELECT '${P1}', id FROM spaces
            WHERE (formation, campus) IN (('ICM', 'gardanne'), ('PDIS', 'gardanne'))`
      );
      await client.query(
        `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ('${A1}', 'ICM', 'gardanne')`
      );
      await expect(client.query(M248)).rejects.toThrow(
        /content would lose its last space on ICM:gardanne: 0 poster map\(s\), 0 month project\(s\), 1 pin\(s\)/
      );
      await client.query('ROLLBACK');
      expect(await rows(client, `SELECT count(*)::int AS n FROM formation_campuses`)).toEqual([
        { n: 10 },
      ]);
      expect(await rows(client, `SELECT count(*)::int AS n FROM association_audiences`)).toEqual([
        { n: 1 },
      ]);
      expect(await rows(client, `SELECT count(*)::int AS n FROM post_space_pins`)).toEqual([
        { n: 2 },
      ]);
      expect(await rows(client, `SELECT count(*)::int AS n FROM grid_journal`)).toEqual([{ n: 0 }]);
      await client.end();
    });

    it('a reachSpaces that is not a list (legacy row, CHECK not validated) neither raises nor blocks', async () => {
      const { client } = await fresh();
      await client.query(
        `INSERT INTO posts (id, "reachSpaces") VALUES ('${P1}', '{"formation":"ICM","campus":"gardanne"}');
         INSERT INTO association_calendar_events (id, "reachSpaces") VALUES ('${E1}', '"x"')`
      );
      await client.query(M248);
      expect(await rows(client, `SELECT count(*)::int AS n FROM formation_campuses`)).toEqual([
        { n: 6 },
      ]);
      expect(await rows(client, `SELECT "reachSpaces" AS r FROM posts`)).toEqual([
        { r: { formation: 'ICM', campus: 'gardanne' } },
      ]);
      await client.end();
    });

    it('a re-run after success skips every couple already gone and writes nothing', async () => {
      const { client } = await fresh();
      await client.query(M248);
      const before = await rows(client, `SELECT count(*)::int AS n FROM grid_journal`);
      await client.query(M248);
      expect(await rows(client, `SELECT count(*)::int AS n FROM grid_journal`)).toEqual(before);
      await client.end();
    });
  });

  it('the service removes a couple exactly as 248 does: the same rows are left on the same fixtures', async () => {
    const viaMigration = await fresh();
    await viaMigration.client.query(FIXTURE);
    await viaMigration.client.query(M248);
    const expected = await rows(viaMigration.client, SNAPSHOT);
    await viaMigration.client.end();

    const viaService = await fresh();
    await viaService.client.query(FIXTURE);
    const { svc, ds } = await service(viaService.schema);
    for (const [formation, campus] of FOUR) await svc.detach(formation, campus, 'admin-1');
    expect(await rows(viaService.client, SNAPSHOT)).toEqual(expected);
    // The service names its actor in the journal.
    expect(
      await rows(
        viaService.client,
        `SELECT DISTINCT actor, source FROM grid_journal WHERE action NOT LIKE 'miconnect%' ORDER BY 1`
      )
    ).toEqual([{ actor: 'admin-1', source: 'admin' }]);
    await ds.destroy();
    await viaService.client.end();
  });

  it('impact counts what a removal would touch, a wildcard rule as KEPT, and refuses an unattached couple', async () => {
    const { client, schema } = await fresh();
    await client.query(FIXTURE);
    // Two accounts hold ISMIN at saint-etienne: one per entry, one LEGACY (no campus key, the account's own).
    await client.query(
      `INSERT INTO users (id, campus, cursus) VALUES
         ('lost', 'saint-etienne', '[{"formation":"ISMIN","promo":2023,"campus":"saint-etienne"}]'),
         ('oldie', 'saint-etienne', '[{"formation":"ISMIN","promo":2019}]'),
         ('elsewhere', 'gardanne', '[{"formation":"ISMIN","promo":2019}]')`
    );
    const { svc, ds } = await service(schema);
    expect(await svc.impact('ISMIN', 'saint-etienne')).toEqual({
      rules: 2,
      // (NULL, saint-etienne), (ISMIN, NULL), (NULL, NULL): they stay.
      rulesKept: 3,
      grants: 1,
      governor: BDE,
      users: 2,
      subscriptions: 1,
      // The month project keeps ICM x saint-etienne: only its link goes.
      monthLinks: 1,
      pins: 0,
      reachCleaned: 1,
      posterMaps: 0,
      monthProjectsLost: 0,
      pinsLost: 0,
      reachLost: 0,
    });
    expect(await svc.impact('FISA', 'gardanne')).toMatchObject({ pins: 1, reachCleaned: 1 });
    await expect(svc.impact('ISMIN', 'mars')).rejects.toMatchObject({
      response: { code: GRID_ERROR.COUPLE_NOT_ATTACHED },
    });
    await ds.destroy();
    await client.end();
  });

  describe('the service refuses a detach that would lose content, typed, and deletes nothing', () => {
    const cases: [string, string, Record<string, number>][] = [
      [
        'a poster map',
        `INSERT INTO poster_projects ("spaceId") SELECT id FROM spaces WHERE formation = 'ISMIN' AND campus = 'saint-etienne'`,
        { posterMaps: 1 },
      ],
      [
        'a month project covering only that space',
        `INSERT INTO calendar_month_projects (id, month) VALUES ('${M2}', '2026-11');
         INSERT INTO calendar_month_project_spaces ("projectId", "spaceId", month)
           SELECT '${M2}', id, '2026-11' FROM spaces WHERE formation = 'ISMIN' AND campus = 'saint-etienne'`,
        { monthProjects: 1 },
      ],
      [
        'a post pinned only there',
        `INSERT INTO post_space_pins (post_id, space_id)
           SELECT '${E2}', id FROM spaces WHERE formation = 'ISMIN' AND campus = 'saint-etienne'`,
        { pins: 1 },
      ],
      [
        'an institution reach that is only that space',
        `INSERT INTO posts (id, "reachSpaces") VALUES ('${E2}', '[{"formation":"ISMIN","campus":"saint-etienne"}]')`,
        { reach: 1 },
      ],
    ];
    it.each(cases)('%s', async (_name, seed, blockers) => {
      const { client, schema } = await fresh();
      await client.query(FIXTURE);
      await client.query(seed);
      const { svc, ds } = await service(schema);
      await expect(svc.detach('ISMIN', 'saint-etienne', 'admin-1')).rejects.toMatchObject({
        response: { code: GRID_ERROR.COUPLE_HAS_CONTENT, blockers },
      });
      expect(await rows(client, `SELECT count(*)::int AS n FROM association_audiences`)).toEqual([
        { n: 9 },
      ]);
      expect(await rows(client, `SELECT count(*)::int AS n FROM spaces`)).toEqual([{ n: 10 }]);
      expect(await rows(client, `SELECT count(*)::int AS n FROM formation_campuses`)).toEqual([
        { n: 10 },
      ]);
      await ds.destroy();
      await client.end();
    });
  });

  it('attaching a formation to a second campus creates ONE couple and its space; the formation stays one', async () => {
    const { client, schema } = await fresh();
    const { svc, ds } = await service(schema);
    await svc.upsertFormation('MBA', 'MBA', 'admin-1');
    await svc.attach('MBA', 'saint-etienne', 'admin-1');
    await svc.attach('MBA', 'gardanne', 'admin-1');
    expect(
      await rows(client, `SELECT count(*)::int AS n FROM formations WHERE slug = 'MBA'`)
    ).toEqual([{ n: 1 }]);
    expect(
      await rows(client, `SELECT campus FROM spaces WHERE formation = 'MBA' ORDER BY 1`)
    ).toEqual([{ campus: 'gardanne' }, { campus: 'saint-etienne' }]);
    await expect(svc.attach('MBA', 'gardanne', 'admin-1')).rejects.toMatchObject({
      response: { code: GRID_ERROR.COUPLE_EXISTS },
    });
    // A formation or a campus cannot be deleted while attached; once detached, it can.
    await expect(svc.deleteFormation('MBA', 'admin-1')).rejects.toMatchObject({
      response: { code: GRID_ERROR.STILL_ATTACHED },
    });
    await svc.detach('MBA', 'saint-etienne', 'admin-1');
    await svc.detach('MBA', 'gardanne', 'admin-1');
    await svc.deleteFormation('MBA', 'admin-1');
    await ds.destroy();
    await client.end();
  });

  describe('deleting a formation REFUSES while a form names it, and lists nothing silently edited', () => {
    const shapes: [string, string, string][] = [
      [
        'a question shown by formation',
        'items',
        `'[{"id":"q","showIf":{"formation":{"values":["MBA"]}}}]'`,
      ],
      [
        'a price grid tier on formation',
        '"priceMatrix"',
        `'{"dimensions":[{"id":"d","kind":"formation","buckets":[{"id":"b","values":["MBA"]}]}]}'`,
      ],
      ['a submit condition', '"submitCondition"', `'{"formation":{"values":["MBA"]}}'`],
      [
        'a product grid tier inside a question',
        'items',
        `'[{"id":"g","productGrid":{"pricing":{"tiers":{"kind":"formation","buckets":[{"values":["MBA"]}]}}}}]'`,
      ],
    ];
    it.each(shapes)('%s', async (_name, column, json) => {
      const { client, schema } = await fresh();
      const { svc, ds } = await service(schema);
      await svc.upsertFormation('MBA', 'MBA', 'admin-1');
      await client.query(`INSERT INTO forms (${column}) VALUES (${json}::jsonb)`);
      await expect(svc.deleteFormation('MBA', 'admin-1')).rejects.toMatchObject({
        response: { code: GRID_ERROR.FORMATION_IN_FORMS, forms: 1 },
      });
      expect(
        await rows(client, `SELECT count(*)::int AS n FROM formations WHERE slug = 'MBA'`)
      ).toEqual([{ n: 1 }]);
      // The organiser edits the form; the deletion then goes through.
      await client.query(
        `UPDATE forms SET items = '[]', "priceMatrix" = NULL, "submitCondition" = NULL`
      );
      await svc.deleteFormation('MBA', 'admin-1');
      await ds.destroy();
      await client.end();
    });

    it('a form that merely HAS the word in a label does not block', async () => {
      const { client, schema } = await fresh();
      const { svc, ds } = await service(schema);
      await svc.upsertFormation('MBA', 'MBA', 'admin-1');
      await client.query(
        `INSERT INTO forms (items) VALUES ('[{"label":"MBA","options":["MBA"]}]'::jsonb)`
      );
      await svc.deleteFormation('MBA', 'admin-1');
      await ds.destroy();
      await client.end();
    });
  });

  it('counts the profiles outside the grid under the LEGACY rule too, and the students left with no space', async () => {
    const { client, schema } = await fresh();
    await client.query(FIXTURE);
    await client.query(M248);
    // After 248: a per-entry ISMIN at saint-etienne, and a LEGACY ICM entry on a gardanne account (the
    // production shape: no campus key). Both are outside the grid; the old per-entry count saw one.
    await client.query(
      `INSERT INTO users (id, campus, cursus) VALUES
         ('lost', 'saint-etienne', '[{"formation":"ISMIN","promo":2023,"campus":"saint-etienne"}]'),
         ('gold', 'gardanne', '[{"formation":"ICM","promo":2022}]')`
    );
    const { svc, ds } = await service(schema);
    const overview = await svc.overview();
    // `lost`, `gold` and `mars` (an unknown campus) are outside the grid; s1, s2 (two couples) and the
    // legacy ICM entry on a saint-etienne account are inside.
    expect(overview.outsideGrid).toBe(3);
    // None of the three has ANY attached entry: a student with no space.
    expect(overview.withoutSpace).toBe(3);
    expect(overview.grid.formations.find((f) => f.slug === 'ICM')?.campuses).toEqual([
      'saint-etienne',
    ]);
    await ds.destroy();
    await client.end();
  });

  describe('every write PUSHES the grid into MiConnect, and a failed push is a typed 502 that keeps the change', () => {
    it('pushes the grid after an attach, journals it, and shows it in the overview', async () => {
      const { client, schema } = await fresh();
      const { svc, ds, published } = await service(schema);
      expect((await svc.overview()).miconnect).toBeNull();
      await svc.upsertFormation('MBA', 'MBA', 'admin-1');
      await svc.attach('MBA', 'gardanne', 'admin-1');
      expect(published).toHaveLength(2);
      expect(published[1].formations.find((f) => f.slug === 'MBA')?.campuses).toEqual(['gardanne']);
      // A rename that changes nothing pushes nothing.
      await svc.upsertFormation('MBA', 'MBA', 'admin-1');
      expect(published).toHaveLength(2);
      const overview = await svc.overview();
      expect(overview.miconnect).toMatchObject({ ok: true, reason: null });
      await ds.destroy();
      await client.end();
    });

    it('answers 502 GRID_PUSH_FAILED when MiConnect does not take it; the change stays; republish heals', async () => {
      const { client, schema } = await fresh();
      const { svc, ds, publisher, published } = await service(schema);
      publisher.fail = true;
      await expect(svc.upsertFormation('MBA', 'MBA', 'admin-1')).rejects.toMatchObject({
        response: { code: GRID_PUSH_FAILED, reason: 'upstream' },
      });
      // Saved in Canari all the same.
      expect(
        await rows(client, `SELECT count(*)::int AS n FROM formations WHERE slug = 'MBA'`)
      ).toEqual([{ n: 1 }]);
      takeLogged('error', '[grid] push to MiConnect failed (upstream), source admin');
      expect((await svc.overview()).miconnect).toMatchObject({ ok: false, reason: 'upstream' });
      // The next push (the screen's "publish again") succeeds and the screen stops accusing.
      publisher.fail = false;
      await svc.republish('admin-1');
      expect(published).toHaveLength(1);
      expect((await svc.overview()).miconnect).toMatchObject({ ok: true });
      await ds.destroy();
      await client.end();
    });
  });

  /**
   * EVERY PATH THAT CHANGES WHICH SLICE A SPACE BELONGS TO RE-ASKS THE SLICE (WP-E, review rounds 1 and 2):
   * each case runs the REAL service method, then reads the door every reader goes through
   * (`eventSliceValidatedSql`) on the newly reached space. Deleting the wiring call of a path makes its case fail.
   */
  describe('a path that moves a space between slices re-asks the slice it enlarged', () => {
    const Z = '00000000-0000-4000-8000-00000000c0a1';
    const G1 = '00000000-0000-4000-8000-00000000c0b1';
    const G2 = '00000000-0000-4000-8000-00000000c0b2';
    const EV = '00000000-0000-4000-8000-00000000c0e1';

    const opened: (() => Promise<void>)[] = [];
    /** A failed expectation must not leave a connection open (the run would never exit). */
    afterEach(async () => {
      for (const close of opened.splice(0)) await close().catch(() => undefined);
    });

    /** A schema with a governor G1 over ICM and ISMIN at saint-etienne, and a validated live event of Z. */
    async function scene(rules: [string | null, string | null][]) {
      const made = await fresh();
      const c = made.client;
      await c.query(`ALTER TABLE associations ADD COLUMN type varchar NOT NULL DEFAULT 'association',
        ADD COLUMN archived boolean NOT NULL DEFAULT false, ADD COLUMN promo integer, ADD COLUMN "parentAssociationId" uuid,
        ADD COLUMN "displayParentAssociationId" uuid`);
      for (const [id, name] of [
        [Z, 'Z'],
        [G1, 'G1'],
        [G2, 'G2'],
      ]) {
        await c.query(`INSERT INTO associations (id, name) VALUES ($1, $2)`, [id, name]);
      }
      await c.query(
        `UPDATE spaces SET "bdeAssociationId" = $1 WHERE campus = 'saint-etienne' AND formation IN ('ICM', 'ISMIN')`,
        [G1]
      );
      for (const [formation, campus] of rules) {
        await c.query(
          `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, $2, $3)`,
          [Z, formation, campus]
        );
      }
      // Seeded as validated: the seeding trigger gives every governor its reach decided (as the backfill would).
      await c.query(
        `INSERT INTO association_calendar_events (id, "associationId", "startsAt", status) VALUES ($1, $2, now() + interval '10 days', 'validated')`,
        [EV, Z]
      );
      const ds = new DataSource({
        type: 'postgres',
        url: URL,
        entities: [Space, AssociationAudience],
        synchronize: false,
        extra: { options: `-c search_path=${made.schema}` },
      });
      await ds.initialize();
      const db = {
        query: async (sql: string, params?: unknown[]) =>
          (await c.query(sql, params as unknown[])).rows,
      };
      /** Does the door of space (formation, campus) show the event: its governor validated it. */
      const door = async (formation: string, campus: string) =>
        (
          await c.query(
            `SELECT ${eventSliceValidatedSql('e', 'sp')} AS ok FROM association_calendar_events e, spaces sp
              WHERE e.id = $1 AND sp.formation = $2 AND sp.campus = $3`,
            [EV, formation, campus]
          )
        ).rows[0].ok as boolean;
      const redis = { incr: async () => 1, deleteByPattern: async () => 0 } as never;
      const spaces = new SpacesService(
        ds.getRepository(Space),
        {
          findOne: async ({ where }: { where: { id: string } }) => ({
            id: where.id,
            type: 'association',
            parentAssociationId: null,
          }),
        } as never,
        ds.getRepository(AssociationAudience),
        ds,
        redis
      );
      const close = async () => {
        await ds.destroy();
        await made.client.end();
      };
      opened.push(close);
      return { ...made, c, ds, db, door, spaces, close, redis };
    }

    it('GridService.attach: the platform admin slice gained a space, so its validation is spent', async () => {
      const t = await scene([[null, 'gardanne']]);
      const { svc, ds: gridDs } = await service(t.schema);
      opened.push(async () => gridDs.destroy());
      expect(await t.door('ICM', 'gardanne')).toBe(true);
      await svc.upsertFormation('MBA', 'MBA', 'admin-1');
      await svc.attach('MBA', 'gardanne', 'admin-1');
      takeLogged(
        'warn',
        "[EVENT_SLICE] couple MBA:gardanne attached: 1 live event(s) re-asked of the platform admin's slice"
      );
      expect(await t.door('MBA', 'gardanne')).toBe(false);
      expect(await t.door('ICM', 'gardanne')).toBe(false);
      await decideSlices(t.db, EV, [null], 'validated', 'admin-1');
      await recomputeEventSummary(t.db, EV);
      expect(await t.door('MBA', 'gardanne')).toBe(true);
      await gridDs.destroy();
    });

    it('SpacesService.setBde: a governor that gains a space must validate again', async () => {
      const t = await scene([
        [null, 'saint-etienne'],
        [null, 'gardanne'],
      ]);
      expect(await t.door('ICM', 'saint-etienne')).toBe(true);
      const gardanneIcm = (
        await t.c.query(`SELECT id FROM spaces WHERE formation = 'ICM' AND campus = 'gardanne'`)
      ).rows[0].id as string;
      await t.spaces.setBde(gardanneIcm, G1, { userId: 'admin-1', isGlobalAdmin: true } as never);
      expect(await t.door('ICM', 'gardanne')).toBe(false);
      expect(await t.door('ICM', 'saint-etienne')).toBe(false);
      await decideSlices(t.db, EV, [G1], 'validated', 'v');
      expect(await t.door('ICM', 'gardanne')).toBe(true);
    });

    it('SpacesService.setAudiences: a governor whose set gains a space must validate again', async () => {
      const t = await scene([['ICM', 'saint-etienne']]);
      expect(await t.door('ICM', 'saint-etienne')).toBe(true);
      await t.spaces.setAudiences(
        Z,
        [
          { formation: 'ICM', campus: 'saint-etienne' },
          { formation: 'ISMIN', campus: 'saint-etienne' },
        ],
        { userId: 'admin-1', isGlobalAdmin: true }
      );
      expect(await t.door('ISMIN', 'saint-etienne')).toBe(false);
      expect(await t.door('ICM', 'saint-etienne')).toBe(false);
      await decideSlices(t.db, EV, [G1], 'validated', 'v');
      expect(await t.door('ISMIN', 'saint-etienne')).toBe(true);
    });

    it('releaseDependents (the association delete): the spaces fall to the admin slice, which must validate', async () => {
      const t = await scene([[null, 'saint-etienne']]);
      const assos = new (AssociationsService as unknown as new (...deps: unknown[]) => object)(
        ...Array.from({ length: 14 }, () => ({}))
      );
      expect(await t.door('ICM', 'saint-etienne')).toBe(true);
      await t.ds.transaction(async (manager) => {
        await (
          assos as unknown as {
            releaseDependents: (m: unknown, id: string, actor: string) => Promise<void>;
          }
        ).releaseDependents(manager, G1, 'admin-1');
      });
      takeLogged(
        'warn',
        `[EVENT_SLICE] DELETE ${G1}: 1 live event(s) re-asked of the platform admin's slice`
      );
      takeLogged(
        'warn',
        `[DEPENDENCY] DELETE ${G1}: 0 child(ren) left without a parent, 2 space(s) without a governor, 0 label(s) cleared`
      );
      expect(await t.door('ICM', 'saint-etienne')).toBe(false);
      await decideSlices(t.db, EV, [null], 'validated', 'admin-1');
      expect(await t.door('ICM', 'saint-etienne')).toBe(true);
    });
  });
});
