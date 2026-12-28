/**
 * MIGRATION 053 AGAINST A REAL POSTGRESQL (HELD): every cursus entry carries its own campus. An entry
 * without a `campus` key takes the account's `users.campus`; the order, every other key, entries that
 * already carry a campus (even `null`), entries that are not objects, accounts with no campus and
 * cursus values that are not lists are all kept; a second run is a no-op.
 *
 * GATED ON `CORE_IT_DATABASE_URL`, like `media-max-mb-migration.integration.spec.ts`.
 *
 *   CORE_IT_DATABASE_URL=postgres://user:pass@localhost:5432/auth_db bun run test -- cursus-entry-campus-migration
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';

const URL = process.env.CORE_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(
  join(__dirname, '..', 'migrations', '053_cursus_entry_campus.sql'),
  'utf8'
);

maybe('migration 053 (cursus entry campus) against PostgreSQL', () => {
  const schema = `cursus_campus_it_${Date.now()}`;
  let ds: DataSource;

  const cursusOf = async (id: string): Promise<unknown> =>
    (await ds.query(`SELECT cursus FROM users WHERE id = $1`, [id]))[0].cursus;
  const snapshot = async (): Promise<unknown> =>
    ds.query(`SELECT id, campus, cursus FROM users ORDER BY id`);

  beforeAll(async () => {
    const admin = new DataSource({ type: 'postgres', url: URL });
    await admin.initialize();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.destroy();
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    await ds.query(
      `CREATE TABLE users (id varchar(255) PRIMARY KEY, campus varchar(32) NULL, cursus jsonb NULL)`
    );
    await ds.query(
      `INSERT INTO users (id, campus, cursus) VALUES
         ('mixed', 'gardanne',
          '[{"formation":"ICM","promo":2022},{"formation":"ISMIN","promo":2020,"campus":"saint-etienne"},{"formation":"FISA","extra":{"k":1}}]'),
         ('nullcampus', 'gardanne', '[{"formation":"ICM","campus":null}]'),
         ('nonobject', 'gardanne', '["ICM", 3, null, {"formation":"PDIS"}]'),
         ('nohome', NULL, '[{"formation":"ICM"}]'),
         ('empty', 'gardanne', '[]'),
         ('notalist', 'gardanne', '{"formation":"ICM"}'),
         ('nullcursus', 'gardanne', NULL)`
    );
  }, 60_000);

  afterAll(async () => {
    await ds?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds?.destroy();
  }, 60_000);

  it('fills a missing campus, keeps order, other keys and an entry that has one', async () => {
    await ds.query(MIGRATION);
    expect(await cursusOf('mixed')).toEqual([
      { formation: 'ICM', promo: 2022, campus: 'gardanne' },
      { formation: 'ISMIN', promo: 2020, campus: 'saint-etienne' },
      { formation: 'FISA', extra: { k: 1 }, campus: 'gardanne' },
    ]);
  });

  it('leaves `campus: null`, non-object entries, no-home accounts and non-list cursus untouched', async () => {
    expect(await cursusOf('nullcampus')).toEqual([{ formation: 'ICM', campus: null }]);
    expect(await cursusOf('nonobject')).toEqual([
      'ICM',
      3,
      null,
      { formation: 'PDIS', campus: 'gardanne' },
    ]);
    expect(await cursusOf('nohome')).toEqual([{ formation: 'ICM' }]);
    expect(await cursusOf('empty')).toEqual([]);
    expect(await cursusOf('notalist')).toEqual({ formation: 'ICM' });
    expect(await cursusOf('nullcursus')).toBeNull();
    expect(await ds.query(`SELECT campus FROM users WHERE id = 'mixed'`)).toEqual([
      { campus: 'gardanne' },
    ]);
  });

  it('a second run is a no-op', async () => {
    const before = await snapshot();
    await ds.query(MIGRATION);
    expect(await snapshot()).toEqual(before);
  });
});
