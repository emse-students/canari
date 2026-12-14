/**
 * MIGRATION 049 AGAINST A REAL POSTGRESQL: the upload ceiling lands on a row that already exists
 * (production's and dev's) at 200, accepts exactly the bounds `MEDIA_MAX_MB` declares, and replays
 * as a no-op.
 *
 * GATED ON `CORE_IT_DATABASE_URL`, like `retention-migration.integration.spec.ts`.
 *
 *   CORE_IT_DATABASE_URL=postgres://user:pass@localhost:5432/auth_db bun run test -- media-max-mb-migration
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { MEDIA_MAX_MB } from './entities/platform-config.entity';

const URL = process.env.CORE_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(
  join(__dirname, '..', 'migrations', '049_platform_config_media_max_mb.sql'),
  'utf8'
);

maybe('migration 049 (platform_config.media_max_mb) against PostgreSQL', () => {
  const schema = `media_max_mb_it_${Date.now()}`;
  let ds: DataSource;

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
    await ds.query(`CREATE TABLE platform_config (id int PRIMARY KEY)`);
    await ds.query(`INSERT INTO platform_config (id) VALUES (1)`);
    await ds.query(MIGRATION);
    await ds.query(MIGRATION);
  }, 60_000);

  afterAll(async () => {
    await ds?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds?.destroy();
  }, 60_000);

  it('gives the existing row the default ceiling', async () => {
    const [row] = await ds.query(`SELECT media_max_mb FROM platform_config WHERE id = 1`);
    expect(row.media_max_mb).toBe(MEDIA_MAX_MB.default);
  });

  it('accepts the bounds and refuses beyond, by its CHECK', async () => {
    for (const ok of [MEDIA_MAX_MB.min, MEDIA_MAX_MB.max]) {
      await ds.query(`UPDATE platform_config SET media_max_mb = $1 WHERE id = 1`, [ok]);
    }
    for (const bad of [MEDIA_MAX_MB.min - 1, MEDIA_MAX_MB.max + 1]) {
      await expect(
        ds.query(`UPDATE platform_config SET media_max_mb = $1 WHERE id = 1`, [bad])
      ).rejects.toThrow(/CHK_platform_config_media_max_mb/);
    }
  });
});
