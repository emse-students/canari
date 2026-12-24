/**
 * THE CAMPUS AND FORMATION GRID against a REAL PostgreSQL (WP-D1b, owner decisions of 2026-12-24):
 * migration 246 (the tables, the ten seeded pairs, the foreign keys that replace the CHECKs),
 * migration 247 (HELD: the four non-existent couples removed with their exact rules) and
 * `GridService` (attach, detach with "Autoriser et nettoyer", the outside-grid counters).
 *
 * THE RULE UNDER TEST: removing a couple deletes the audience rules and read grants that name EXACTLY
 * that couple, clears its governor, and KEEPS a rule with a NULL side - it still reaches other couples.
 * Migration 247 and the service are run on the SAME fixtures and must leave the same rows.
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
import { GRID_ERROR, GridService } from './grid.service';

jest.unmock('./grid');

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const sql = (file: string) => readFileSync(join(__dirname, '..', 'migrations', file), 'utf8');
const M246 = sql('246_campus_formation_grid.sql');
const M247 = sql('247_remove_nonexistent_couples.sql');

const A1 = '00000000-0000-4000-8000-0000000000a1';
const A2 = '00000000-0000-4000-8000-0000000000a2';
const A3 = '00000000-0000-4000-8000-0000000000a3';
const BDE = '00000000-0000-4000-8000-0000000000b1';

/** The tables a grid change touches, in the shape 071, 078, 129 and 147 left them. */
const PRE_246 = `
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
    ('lost', 'saint-etienne', '[{"formation":"ISMIN","promo":2023,"campus":"saint-etienne"}]'),
    ('mars', 'saint-etienne', '[{"formation":"ICM","promo":2023,"campus":"mars"}]'),
    ('staff', 'saint-etienne', '[]');
`;

/** What the two ways of removing the four couples must leave identical. */
const SNAPSHOT = `
  SELECT 'rule' AS kind, "associationId"::text AS a, coalesce(formation, '*') AS f, coalesce(campus, '*') AS c
    FROM association_audiences
  UNION ALL SELECT 'grant', user_id, coalesce(formation, '*'), campus FROM read_grants
  UNION ALL SELECT 'space', coalesce("bdeAssociationId"::text, '-'), formation, campus FROM spaces
  UNION ALL SELECT 'couple', '-', formation, campus FROM formation_campuses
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

  /** A fresh schema holding the pre-246 tables, with 246 applied; returns a client set on it. */
  async function fresh(apply246 = true): Promise<{ client: Client; schema: string }> {
    const schema = `grid_it_${Math.random().toString(36).slice(2, 10)}`;
    schemas.push(schema);
    await admin.query(`CREATE SCHEMA ${schema}`);
    const client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`SET search_path TO ${schema}`);
    await client.query(PRE_246);
    if (apply246) await client.query(M246);
    return { client, schema };
  }

  async function service(schema: string): Promise<{ svc: GridService; ds: DataSource }> {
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
    return { svc: new GridService(ds, redis), ds };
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

  it('246 seeds the ten pairs and the foreign keys refuse a pair that is not a couple', async () => {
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

  it('246 is idempotent: a second run changes nothing', async () => {
    const { client } = await fresh();
    await client.query(M246);
    expect(await rows(client, `SELECT count(*)::int AS n FROM formation_campuses`)).toEqual([
      { n: 10 },
    ]);
    await client.end();
  });

  it('247 removes the four couples, deletes EXACT rules and grants, KEEPS wildcard rules, clears the governor', async () => {
    const { client } = await fresh();
    await client.query(FIXTURE);
    await client.query(M247);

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
    // Journaled: four detached couples, the deletions, the cleared governor, the revoked grant.
    const journal = await rows(
      client,
      `SELECT action, count(*)::int AS n FROM grid_journal WHERE source = 'migration-247' GROUP BY 1 ORDER BY 1`
    );
    expect(journal).toEqual([
      { action: 'couple_detached', n: 4 },
      { action: 'governor_cleared', n: 1 },
      { action: 'grant_revoked', n: 2 },
      { action: 'rule_deleted', n: 4 },
    ]);
    expect(
      await rows(client, `SELECT from_id::text AS f, to_id, source FROM dependency_journal`)
    ).toEqual([{ f: BDE, to_id: null, source: 'grid' }]);
    // A second run finds no couple: nothing more is written.
    await client.query(M247);
    expect(await rows(client, `SELECT count(*)::int AS n FROM grid_journal`)).toEqual([{ n: 11 }]);
    await client.end();
  });

  it('247 RAISES and writes nothing when a poster map is attached to a removed space', async () => {
    const { client } = await fresh();
    await client.query(FIXTURE);
    await client.query(
      `INSERT INTO poster_projects ("spaceId") SELECT id FROM spaces WHERE formation = 'FISA' AND campus = 'gardanne'`
    );
    await expect(client.query(M247)).rejects.toThrow(/poster map is attached/);
    await client.query('ROLLBACK');
    expect(await rows(client, `SELECT count(*)::int AS n FROM formation_campuses`)).toEqual([
      { n: 10 },
    ]);
    expect(await rows(client, `SELECT count(*)::int AS n FROM association_audiences`)).toEqual([
      { n: 9 },
    ]);
    await client.end();
  });

  it('the service removes a couple exactly as 247 does: the same rows are left on the same fixtures', async () => {
    const viaMigration = await fresh();
    await viaMigration.client.query(FIXTURE);
    await viaMigration.client.query(M247);
    const expected = await rows(viaMigration.client, SNAPSHOT);
    await viaMigration.client.end();

    const viaService = await fresh();
    await viaService.client.query(FIXTURE);
    const { svc, ds } = await service(viaService.schema);
    for (const [formation, campus] of FOUR) await svc.detach(formation, campus, 'admin-1');
    expect(await rows(viaService.client, SNAPSHOT)).toEqual(expected);
    // The service names its actor in the journal.
    expect(
      await rows(viaService.client, `SELECT DISTINCT actor, source FROM grid_journal ORDER BY 1`)
    ).toEqual([{ actor: 'admin-1', source: 'admin' }]);
    await ds.destroy();
    await viaService.client.end();
  });

  it('impact counts what a removal would touch, a wildcard rule as KEPT, and refuses an unattached couple', async () => {
    const { client, schema } = await fresh();
    await client.query(FIXTURE);
    const { svc, ds } = await service(schema);
    expect(await svc.impact('ISMIN', 'saint-etienne')).toEqual({
      rules: 2,
      // (NULL, saint-etienne), (ISMIN, NULL), (NULL, NULL): they stay.
      rulesKept: 3,
      grants: 1,
      governor: BDE,
      users: 1,
      posterMaps: 0,
    });
    await expect(svc.impact('ISMIN', 'mars')).rejects.toMatchObject({
      response: { code: GRID_ERROR.COUPLE_NOT_ATTACHED },
    });
    await ds.destroy();
    await client.end();
  });

  it('a poster map refuses the detach with its typed code, and nothing is deleted', async () => {
    const { client, schema } = await fresh();
    await client.query(FIXTURE);
    await client.query(
      `INSERT INTO poster_projects ("spaceId") SELECT id FROM spaces WHERE formation = 'ISMIN' AND campus = 'saint-etienne'`
    );
    const { svc, ds } = await service(schema);
    await expect(svc.detach('ISMIN', 'saint-etienne', 'admin-1')).rejects.toMatchObject({
      response: { code: GRID_ERROR.COUPLE_HAS_POSTER_MAP },
    });
    expect(await rows(client, `SELECT count(*)::int AS n FROM association_audiences`)).toEqual([
      { n: 9 },
    ]);
    await ds.destroy();
    await client.end();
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

  it('counts the profiles outside the grid and the students left with no space', async () => {
    const { client, schema } = await fresh();
    await client.query(FIXTURE);
    await client.query(M247);
    const { svc, ds } = await service(schema);
    const overview = await svc.overview();
    // `lost` (ISMIN at saint-etienne, no longer a couple) and `mars` (an unknown campus) are outside the
    // grid; `s2` holds ISMIN at gardanne (a couple) AND ICM at saint-etienne (a couple): inside.
    expect(overview.outsideGrid).toBe(2);
    // Both of them have NO attached entry at all: a student with no space.
    expect(overview.withoutSpace).toBe(2);
    expect(overview.grid.formations.find((f) => f.slug === 'ICM')?.campuses).toEqual([
      'saint-etienne',
    ]);
    await ds.destroy();
    await client.end();
  });
});
