/**
 * THE MONTH BUCKETS ARE PARIS MONTHS, against a real PostgreSQL (observatory, 2026-12-17): a signup at
 * 00:30 Paris on the 1st is the new month's, though its UTC clock still reads the old month, and the
 * lower bound of the window is Paris midnight too. GATED ON `CORE_IT_DATABASE_URL`, like the other
 * integration files; its own `users` table in a throwaway schema.
 *
 *   CORE_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- admin-account-totals.integration
 */
import { DataSource } from 'typeorm';
import { readAccountTotals } from './admin-account-totals';

const URL = process.env.CORE_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe('the account totals are bucketed by Paris month, against PostgreSQL', () => {
  const schema = `acct_totals_it_${Math.random().toString(36).slice(2, 10)}`;
  let ds: DataSource;
  const NOW = new Date('2026-12-17T10:00:00Z');

  /** A signup at this UTC instant, written the way TypeORM writes it (UTC wall clock, no zone). */
  const signup = (id: string, utc: string) =>
    ds.query(`INSERT INTO users (id, "createdAt") VALUES ($1, $2::timestamp)`, [id, utc]);

  beforeAll(async () => {
    const admin = new DataSource({ type: 'postgres', url: URL });
    await admin.initialize();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.destroy();
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      extra: { options: `-c search_path=${schema},public` },
    });
    await ds.initialize();
    await ds.query(
      `CREATE TABLE users (id varchar NOT NULL, "createdAt" timestamp NOT NULL, campus varchar(32))`
    );
    // 00:30 Paris on 1 December (winter, UTC+1) is 23:30 UTC on 30 November.
    await signup('dec-first', '2026-11-30 23:30:00');
    // 23:30 Paris on 30 November is 22:30 UTC the same day: November.
    await signup('nov-last', '2026-11-30 22:30:00');
    // 00:30 Paris on 1 July (summer, UTC+2) is 22:30 UTC on 30 June.
    await signup('jul-first', '2026-06-30 22:30:00');
    // The lower bound: 00:30 Paris on 1 January 2026 is 23:30 UTC on 31 December 2025, the FIRST month's.
    await signup('jan-first', '2025-12-31 23:30:00');
    // Just before it: 23:30 Paris on 31 December 2025 is 22:30 UTC, outside the window.
    await signup('before', '2025-12-31 22:30:00');
    await ds.query(`UPDATE users SET campus = 'gardanne' WHERE id IN ('dec-first', 'nov-last')`);
    await ds.query(`UPDATE users SET campus = 'saint-etienne' WHERE id = 'jul-first'`);
    await ds.query(`UPDATE users SET campus = '' WHERE id = 'before'`);
  }, 60_000);

  afterAll(async () => {
    await ds?.query(`DROP SCHEMA ${schema} CASCADE`);
    await ds?.destroy();
  });

  it('counts a signup at 00:30 Paris on the 1st in the new month', async () => {
    const answer = await readAccountTotals((sql, params) => ds.query(sql, params), NOW);
    const created = (month: string) => answer.monthly.find((m) => m.month === month)?.created;
    expect(created('2026-12')).toBe(1);
    expect(created('2026-11')).toBe(1);
    expect(created('2026-07')).toBe(1);
    expect(created('2026-06')).toBe(0);
  });

  it('starts the window at Paris midnight of the first month, bucket and bound alike', async () => {
    const answer = await readAccountTotals((sql, params) => ds.query(sql, params), NOW);
    expect(answer.monthly[0].month).toBe('2026-01');
    expect(answer.monthly[0].created).toBe(1);
    expect(answer.total).toBe(5);
  });

  it('counts an account once per campus even when its membership has two rows on that campus', async () => {
    // The membership relation is one row per (account, campus): a second row of the same pair (the
    // shape a per-cursus campus fragment would yield) must not count twice. `users.id` has no key here.
    await ds.query(
      `INSERT INTO users (id, "createdAt", campus) VALUES ('jul-first', '2026-06-30 22:30:00', 'saint-etienne')`
    );
    try {
      const answer = await readAccountTotals((sql, params) => ds.query(sql, params), NOW);
      expect(answer.byCampus.find((r) => r.campus === 'saint-etienne')?.accounts).toBe(1);
    } finally {
      await ds.query(
        `DELETE FROM users WHERE ctid IN (SELECT ctid FROM users WHERE id = 'jul-first' LIMIT 1)`
      );
    }
  });

  it('counts accounts per campus, an empty or missing campus being the "no campus" bucket', async () => {
    const answer = await readAccountTotals((sql, params) => ds.query(sql, params), NOW);
    expect(answer.byCampus).toEqual([
      { campus: 'gardanne', accounts: 2 },
      { campus: null, accounts: 2 },
      { campus: 'saint-etienne', accounts: 1 },
    ]);
  });
});
