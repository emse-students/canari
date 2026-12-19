/**
 * Migration 218 against a REAL PostgreSQL: a month of the agenda belongs to several spaces, the
 * schema (not the service) keeps "a space is in at most one project per month", every row of 190 is
 * migrated 1:1, the rerun changes nothing, and the documented rollback rebuilds the shape 190 holds.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files (CI's
 * `test-social-integration` sets it and fails on a skipped test):
 *
 *   SOCIAL_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- calendar-month-project-spaces.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const migration = (name: string) => readFileSync(join(__dirname, '..', 'migrations', name), 'utf8');
const M190 = migration('190_calendar_month_projects.sql');
const M218 = migration('218_calendar_month_project_spaces.sql');
const M235 = migration('235_calendar_month_projects_drop_spaceid.sql');

/** The rollback block of a migration (218 by default): the lines between its two markers, un-commented. */
function rollbackSql(source: string = M218): string {
  const lines = source.split('\n');
  const from = lines.findIndex((l) => l.includes('-- DOWN BEGIN'));
  const to = lines.findIndex((l) => l.includes('-- DOWN END'));
  expect(from).toBeGreaterThan(0);
  expect(to).toBeGreaterThan(from);
  return lines
    .slice(from + 1, to)
    .map((l) => l.replace(/^--\s{3}-- ?/, ''))
    .join('\n');
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SPACES = [id(1), id(2), id(3), id(4)];
const SETTINGS = JSON.stringify({ bgOpacity: 100 });
const SHA = 'a'.repeat(64);
const REF = (m: string) =>
  JSON.stringify({ mediaId: m, key: 'k', iv: 'i', mimeType: 'application/pdf', size: 1 });

maybe('migration 218 against PostgreSQL (a month belongs to several spaces)', () => {
  const schema = `cal_it_${Math.random().toString(36).slice(2, 10)}`;
  let client: Client;

  const rows = async (sql: string, params: unknown[] = []) =>
    (await client.query(sql, params)).rows as Array<Record<string, unknown>>;

  beforeAll(async () => {
    client = new Client({ connectionString: URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}, public`);
    await client.query(`CREATE TABLE spaces (id uuid PRIMARY KEY)`);
    await client.query(`INSERT INTO spaces (id) SELECT unnest($1::uuid[])`, [SPACES]);
    await client.query(M190);
    // What 190 held: one project per (space, month), one of them published.
    await client.query(
      `INSERT INTO calendar_month_projects (id, "spaceId", month, settings) VALUES
        ($1, $2, '2026-11', $5::jsonb), ($3, $4, '2026-11', $5::jsonb), ($6, $2, '2026-12', $5::jsonb)`,
      [id(11), SPACES[0], id(12), SPACES[1], SETTINGS, id(13)]
    );
    await client.query(
      `INSERT INTO calendar_month_publications ("projectId", pdf, png, "settingsFingerprint", "eventsFingerprint")
        VALUES ($1, $2::jsonb, $3::jsonb, $4, $4)`,
      [id(11), REF('pdf-1'), REF('png-1'), SHA]
    );
  });

  afterAll(async () => {
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  });

  it('applies twice without error and migrates every project 1:1', async () => {
    await client.query(M218);
    await client.query(M218);
    expect(
      await rows(
        `SELECT "projectId", "spaceId", month FROM calendar_month_project_spaces ORDER BY "projectId"`
      )
    ).toEqual([
      { projectId: id(11), spaceId: SPACES[0], month: '2026-11' },
      { projectId: id(12), spaceId: SPACES[1], month: '2026-11' },
      { projectId: id(13), spaceId: SPACES[0], month: '2026-12' },
    ]);
    // Nothing was deleted or rewritten: the projects and the publication are as 190 left them.
    expect(await rows(`SELECT count(*)::int AS n FROM calendar_month_projects`)).toEqual([
      { n: 3 },
    ]);
    expect(await rows(`SELECT count(*)::int AS n FROM calendar_month_publications`)).toEqual([
      { n: 1 },
    ]);
  });

  it('lets one project link several spaces of its month', async () => {
    await client.query(
      `INSERT INTO calendar_month_project_spaces ("projectId", "spaceId", month) VALUES ($1, $2, '2026-12')`,
      [id(13), SPACES[2]]
    );
    expect(
      await rows(
        `SELECT count(*)::int AS n FROM calendar_month_project_spaces WHERE "projectId" = $1`,
        [id(13)]
      )
    ).toEqual([{ n: 2 }]);
  });

  it('refuses a space in two projects of the same month (the schema keeps the rule)', async () => {
    await client.query(
      `INSERT INTO calendar_month_projects (id, month, settings) VALUES ($1, '2026-12', $2::jsonb)`,
      [id(14), SETTINGS]
    );
    await expect(
      client.query(
        `INSERT INTO calendar_month_project_spaces ("projectId", "spaceId", month) VALUES ($1, $2, '2026-12')`,
        [id(14), SPACES[2]]
      )
    ).rejects.toMatchObject({ code: '23505' });
    await client.query(`DELETE FROM calendar_month_projects WHERE id = $1`, [id(14)]);
  });

  it('refuses a link whose month is not its project`s month', async () => {
    await expect(
      client.query(
        `INSERT INTO calendar_month_project_spaces ("projectId", "spaceId", month) VALUES ($1, $2, '2027-01')`,
        [id(13), SPACES[3]]
      )
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('keeps a project when one of its spaces is deleted, and deletes the link with the space', async () => {
    await client.query(`DELETE FROM spaces WHERE id = $1`, [SPACES[2]]);
    expect(
      await rows(`SELECT "spaceId" FROM calendar_month_project_spaces WHERE "projectId" = $1`, [
        id(13),
      ])
    ).toEqual([{ spaceId: SPACES[0] }]);
    expect(
      await rows(`SELECT id FROM calendar_month_projects WHERE id = $1`, [id(13)])
    ).toHaveLength(1);
    // The legacy column no longer cascades: deleting the space it names (SPACES[1]) keeps project 12
    // until the reconcile finds it linked to no space.
    await client.query(`DELETE FROM spaces WHERE id = $1`, [SPACES[1]]);
    expect(
      await rows(`SELECT id FROM calendar_month_projects WHERE id = $1`, [id(12)])
    ).toHaveLength(1);
    expect(
      await rows(`SELECT 1 FROM calendar_month_project_spaces WHERE "projectId" = $1`, [id(12)])
    ).toHaveLength(0);
    await client.query(`INSERT INTO spaces (id) VALUES ($1), ($2)`, [SPACES[1], SPACES[2]]);
  });

  it('deleting a project takes its links and its publication', async () => {
    await client.query(`DELETE FROM calendar_month_projects WHERE id = $1`, [id(11)]);
    expect(
      await rows(`SELECT 1 FROM calendar_month_project_spaces WHERE "projectId" = $1`, [id(11)])
    ).toHaveLength(0);
    expect(await rows(`SELECT 1 FROM calendar_month_publications`)).toHaveLength(0);
  });

  it('rolls back to the one-space-per-project shape of 190, copying a shared project', async () => {
    // A project shared by two spaces, published, and a project saved by the NEW code (no legacy space).
    await client.query(
      `INSERT INTO calendar_month_projects (id, month, settings) VALUES ($1, '2027-02', $2::jsonb)`,
      [id(21), SETTINGS]
    );
    await client.query(
      `INSERT INTO calendar_month_project_spaces ("projectId", "spaceId", month)
        VALUES ($1, $2, '2027-02'), ($1, $3, '2027-02')`,
      [id(21), SPACES[0], SPACES[3]]
    );
    await client.query(
      `INSERT INTO calendar_month_publications ("projectId", pdf, png, "settingsFingerprint", "eventsFingerprint")
        VALUES ($1, $2::jsonb, $3::jsonb, $4, $4)`,
      [id(21), REF('pdf-2'), REF('png-2'), SHA]
    );
    await client.query(rollbackSql());
    // Every project has exactly ONE space again, and a (space, month) is unique.
    const projects = await rows(
      `SELECT "spaceId", month FROM calendar_month_projects ORDER BY month, "spaceId"`
    );
    expect(projects.filter((p) => p.month === '2027-02').map((p) => p.spaceId)).toEqual([
      SPACES[0],
      SPACES[3],
    ]);
    expect(projects.every((p) => p.spaceId !== null)).toBe(true);
    // The copy carries the publication, citing the same media object.
    const published = await rows(
      `SELECT pub.pdf->>'mediaId' AS pdf FROM calendar_month_publications pub
         JOIN calendar_month_projects p ON p.id = pub."projectId" WHERE p.month = '2027-02'`
    );
    expect(published).toEqual([{ pdf: 'pdf-2' }, { pdf: 'pdf-2' }]);
    expect(await rows(`SELECT to_regclass('calendar_month_project_spaces')::text AS t`)).toEqual([
      { t: null },
    ]);
    await expect(
      client.query(
        `INSERT INTO calendar_month_projects ("spaceId", month, settings) VALUES ($1, '2027-02', $2::jsonb)`,
        [SPACES[0], SETTINGS]
      )
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('applies again after a rollback (the migration is re-runnable)', async () => {
    await client.query(M218);
    expect(await rows(`SELECT count(*)::int AS n FROM calendar_month_project_spaces`)).toEqual([
      { n: (await rows(`SELECT count(*)::int AS n FROM calendar_month_projects`))[0].n },
    ]);
  });

  const legacyColumn = () =>
    rows(
      `SELECT 1 FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'calendar_month_projects' AND column_name = 'spaceId'`,
      [schema]
    );

  it('235 drops the legacy column, is re-runnable, and a save naming no spaceId still works', async () => {
    expect(await legacyColumn()).toHaveLength(1);
    await client.query(M235);
    await client.query(M235);
    expect(await legacyColumn()).toHaveLength(0);
    // The service's own insert (it never names the column) and its link rows still work.
    await client.query(
      `INSERT INTO calendar_month_projects (id, month, settings) VALUES ($1, '2027-03', $2::jsonb)`,
      [id(31), SETTINGS]
    );
    await client.query(
      `INSERT INTO calendar_month_project_spaces ("projectId", "spaceId", month) VALUES ($1, $2, '2027-03')`,
      [id(31), SPACES[2]]
    );
  });

  it('235 rolls back to a nullable column refilled with the lowest linked space', async () => {
    await client.query(rollbackSql(M235));
    expect(
      await rows(`SELECT "spaceId" FROM calendar_month_projects WHERE id = $1`, [id(31)])
    ).toEqual([{ spaceId: SPACES[2] }]);
    expect(
      await rows(
        `SELECT count(*)::int AS n FROM calendar_month_projects p
          WHERE "spaceId" IS NULL
            AND EXISTS (SELECT 1 FROM calendar_month_project_spaces l WHERE l."projectId" = p.id)`
      )
    ).toEqual([{ n: 0 }]);
    // Dropping again after the rollback leaves the column gone, and the rollback restores it again.
    await client.query(M235);
    expect(await legacyColumn()).toHaveLength(0);
    await client.query(rollbackSql(M235));
    expect(await legacyColumn()).toHaveLength(1);
  });

  it('chains the rollbacks: 235 DOWN then 218 DOWN rebuilds the shape of 190', async () => {
    await client.query(rollbackSql(M235));
    await client.query(rollbackSql(M218));
    expect(await rows(`SELECT to_regclass('calendar_month_project_spaces')::text AS t`)).toEqual([
      { t: null },
    ]);
    expect(
      await rows(`SELECT count(*)::int AS n FROM calendar_month_projects WHERE "spaceId" IS NULL`)
    ).toEqual([{ n: 0 }]);
    expect(
      await rows(
        `SELECT is_nullable FROM information_schema.columns
          WHERE table_schema = $1 AND table_name = 'calendar_month_projects' AND column_name = 'spaceId'`,
        [schema]
      )
    ).toEqual([{ is_nullable: 'NO' }]);
    // The unique key (spaceId, month) and the cascade foreign key are back.
    await expect(
      client.query(
        `INSERT INTO calendar_month_projects ("spaceId", month, settings) VALUES ($1, '2027-03', $2::jsonb)`,
        [SPACES[2], SETTINGS]
      )
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      client.query(
        `INSERT INTO calendar_month_projects ("spaceId", month, settings) VALUES ($1, '2027-04', $2::jsonb)`,
        [id(99), SETTINGS]
      )
    ).rejects.toMatchObject({ code: '23503' });
  });
});
