/**
 * THE AVATAR DAILY COUNT AGAINST A REAL POSTGRESQL: migration 052 as it ships (applied twice), the
 * service's additive upsert across two "processes", and the operator read
 * `tools/read-only-sql/avatar-unsigned-streak.sql` against rows it must judge.
 *
 * GATED ON `CORE_IT_DATABASE_URL` (skipped without one), in a throwaway schema dropped at the end:
 *
 *   CORE_IT_DATABASE_URL=postgres://user:pass@localhost:5432/auth_db bun run test -- avatar-access-daily.integration
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AvatarAccessTally } from './avatar-access-tally';
import { AvatarAccessDailyService } from './avatar-access-daily.service';
import { applyMigrationsShaping } from '../testing/migrations.it-fixture';

const URL = process.env.CORE_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const READ_SQL = readFileSync(
  join(__dirname, '..', '..', '..', '..', 'tools', 'read-only-sql', 'avatar-unsigned-streak.sql'),
  'utf8'
);

maybe('avatar_access_daily against PostgreSQL', () => {
  const schema = `avatar_daily_it_${Date.now()}`;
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
    await applyMigrationsShaping(ds, 'avatar_access_daily', 1, 2);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  }, 60_000);

  afterAll(async () => {
    await ds?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await ds?.destroy();
    jest.restoreAllMocks();
  }, 60_000);

  beforeEach(() => ds.query('DELETE FROM avatar_access_daily'));

  it('two processes flushing the same class ADD, they never overwrite', async () => {
    for (const n of [4, 6]) {
      const tally = new AvatarAccessTally();
      tally.record({ day: '2026-12-20', access: 'unsigned', via: 'nginx', origin: 'web' }, n);
      await new AvatarAccessDailyService(ds, tally).flush();
    }
    const rows = await ds.query(`SELECT count::int AS n FROM avatar_access_daily`);
    expect(rows).toEqual([{ n: 10 }]);
  });

  /** Seeds `total` requests with `nginx` unsigned and `direct` unsigned on the day `ago` days back. */
  async function seed(ago: number, total: number, nginx = 0, direct = 0) {
    const day = `(now() AT TIME ZONE 'UTC')::date - ${ago}`;
    await ds.query(
      `INSERT INTO avatar_access_daily (day, access, count) VALUES (${day}, 'signed', $1)`,
      [total - nginx - direct]
    );
    if (nginx)
      await ds.query(
        `INSERT INTO avatar_access_daily VALUES (${day}, 'unsigned', 'nginx', 'native', $1)`,
        [nginx]
      );
    if (direct)
      await ds.query(
        `INSERT INTO avatar_access_daily VALUES (${day}, 'unsigned', 'direct', 'none', $1)`,
        [direct]
      );
  }

  const read = async () =>
    (await ds.query(READ_SQL)) as { verdict: string; streak_days: string; gate_open: boolean }[];

  it('the streak counts completed days under 1 % and opens the gate at seven', async () => {
    for (let ago = 1; ago <= 7; ago++) await seed(ago, 1000, 9);
    const rows = await read();
    expect(rows).toHaveLength(14);
    expect(Number(rows[0].streak_days)).toBe(7);
    expect(rows[0].gate_open).toBe(true);
  });

  it('a day at 1 % breaks the streak, a day without data too, and via=direct is flagged', async () => {
    await seed(1, 1000, 9);
    await seed(2, 1000, 9);
    await seed(3, 1000, 10); // exactly 1 % is not under 1 %
    await seed(4, 1000, 0);
    await seed(5, 1000, 0, 1); // a direct caller
    let rows = await read();
    expect(Number(rows[0].streak_days)).toBe(2);
    expect(rows[0].gate_open).toBe(false);
    expect(rows.map((r) => r.verdict).slice(1, 6)).toEqual(['ok', 'ok', 'OVER 1%', 'ok', 'DIRECT']);
    await ds.query('DELETE FROM avatar_access_daily');
    await seed(1, 1000, 0);
    await seed(3, 1000, 0);
    rows = await read();
    expect(Number(rows[0].streak_days)).toBe(1); // day 2 has no data
    expect(rows.find((r) => r.verdict === 'NO DATA')).toBeDefined();
  });
});
