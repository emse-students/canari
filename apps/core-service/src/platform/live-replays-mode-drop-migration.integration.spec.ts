/// <reference types="jest" />

/**
 * MIGRATION 055 AGAINST A REAL POSTGRESQL: `platform_config.live_replays_mode` and its CHECK are
 * dropped, every other column and the row survive, and a second run is a no-op.
 *
 * GATED ON `CORE_IT_DATABASE_URL`, like `media-max-mb-migration.integration.spec.ts`.
 *
 *   CORE_IT_DATABASE_URL=postgres://user:pass@localhost:5432/auth_db bun run test -- live-replays-mode-drop
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';

const URL = process.env.CORE_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(
  join(__dirname, '..', 'migrations', '055_drop_platform_config_live_replays_mode.sql'),
  'utf8'
);

maybe('migration 055 drops platform_config.live_replays_mode, against PostgreSQL', () => {
  const schema = `live_replays_drop_it_${Date.now()}`;
  let ds: DataSource;

  const columns = async (): Promise<string[]> =>
    (
      (await ds.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'platform_config' ORDER BY column_name`,
        [schema]
      )) as { column_name: string }[]
    ).map((r) => r.column_name);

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
      `CREATE TABLE platform_config (id int PRIMARY KEY, mail_mode varchar(16) NOT NULL DEFAULT 'off',
         live_replays_mode varchar(16) NOT NULL DEFAULT 'off',
         CONSTRAINT "CHK_platform_config_live_replays_mode" CHECK (live_replays_mode IN ('off', 'on')))`
    );
    await ds.query(
      `INSERT INTO platform_config (id, mail_mode, live_replays_mode) VALUES (1, 'on', 'on')`
    );
  }, 60_000);

  afterAll(async () => {
    await ds?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds?.destroy();
  }, 60_000);

  it('drops the column and its CHECK, keeps the rest and the row, and replays as a no-op', async () => {
    expect(await columns()).toContain('live_replays_mode');

    await ds.query(MIGRATION);
    // Applied TWICE: a replay of a file whose successor failed must do nothing.
    await ds.query(MIGRATION);

    expect(await columns()).toEqual(['id', 'mail_mode']);
    const rows = (await ds.query(`SELECT id, mail_mode FROM platform_config`)) as {
      id: number;
      mail_mode: string;
    }[];
    expect(rows).toEqual([{ id: 1, mail_mode: 'on' }]);
    const checks = (await ds.query(
      `SELECT conname FROM pg_constraint WHERE conrelid = 'platform_config'::regclass AND contype = 'c'`
    )) as unknown[];
    expect(checks).toEqual([]);
  });
});
