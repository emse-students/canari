/**
 * THE ACCOUNT TOTALS OF THE ADMIN OBSERVATORY (`/admin/usage`, owner 2026-12-06): how many accounts
 * exist and how many were created each month. ONE implementation, here, because core-service owns
 * the account table; the usage service never counts accounts.
 *
 * AGGREGATES ONLY (charter principle 3, register C31): the answer holds numbers and month labels and
 * nothing else, so a row's identity cannot reach the wire whatever the query returns - the answer
 * is BUILT from named fields, never spread from a row.
 */

import { Logger } from '@nestjs/common';

/** How many calendar months the growth series covers, the current one included. */
export const GROWTH_MONTHS = 12;

/** The answer of `GET /api/users/admin/account-totals`. */
export interface AccountTotals {
  /** Every account, administrators and never-active ones included. */
  total: number;
  /** One entry per calendar month, oldest first, `YYYY-MM`; a month without creations is a true 0. */
  monthly: { month: string; created: number }[];
  /**
   * Accounts per campus: one row per campus slug that has at least one account, most accounts first,
   * plus the `campus: null` row (accounts with no campus). A person is counted once per campus they
   * belong to, so the sum can exceed `total` once one person may hold several campuses.
   */
  byCampus: { campus: string | null; accounts: number }[];
}

/** Runs one SQL statement; the service passes `userRepository.query`. */
export type RunQuery = (sql: string, params?: unknown[]) => Promise<unknown[]>;

/** The zone the school's calendar months follow (the usage and storage observatories use it too). */
export const MONTH_ZONE = 'Europe/Paris';

/**
 * THE CONVENTION: `users."createdAt"` is `timestamp without time zone` holding UTC wall-clock time
 * (the containers run in UTC and TypeORM writes `now()` / a JS `Date` as UTC), so it is first read AS
 * UTC (`AT TIME ZONE 'UTC'`, as `UsersService` does for the journals) and only then moved to Paris.
 * Skipping the first step would read the UTC wall clock as if it were Paris time.
 */
const CREATED_IN_PARIS = `("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE '${MONTH_ZONE}'`;

/**
 * THE ONE PLACE the campus of an account is read for the observatory: a relation of one row per
 * (account, campus) membership, `campus` being NULL for an account with none. Today an account has
 * the single `users.campus` column; when a person may hold several campuses (per-cursus campuses),
 * repoint ONLY this fragment (e.g. a lateral unnest over the cursus entries, DISTINCT per account)
 * and the count follows, a person being counted once per campus.
 */
export const CAMPUS_MEMBERSHIP_SQL = `SELECT id, campus FROM users`;

/** The `YYYY-MM` of `now` in Paris: the month the school is living in, whatever the server's clock zone. */
function parisYearMonth(now: Date): [number, number] {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: MONTH_ZONE,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const num = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return [num('year'), num('month')];
}

/** The `YYYY-MM` labels of the {@link GROWTH_MONTHS} Paris months ending with `now`'s, oldest first. */
export function growthMonths(now: Date): string[] {
  const out: string[] = [];
  const [year, month] = parisYearMonth(now);
  for (let back = GROWTH_MONTHS - 1; back >= 0; back--) {
    const d = new Date(Date.UTC(year, month - 1 - back, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

/** Reads the totals. Three statements, all aggregates: a count, a count by month, a count by campus. */
export async function readAccountTotals(run: RunQuery, now = new Date()): Promise<AccountTotals> {
  const months = growthMonths(now);
  const [totalRow] = (await run(`SELECT COUNT(*)::int AS total FROM users`)) as {
    total: number | string;
  }[];
  const grouped = (await run(
    `SELECT to_char(date_trunc('month', ${CREATED_IN_PARIS}), 'YYYY-MM') AS month, COUNT(*)::int AS created
       FROM users
      WHERE ("createdAt" AT TIME ZONE 'UTC') >= ($1::timestamp AT TIME ZONE '${MONTH_ZONE}')
      GROUP BY 1`,
    [`${months[0]}-01`]
  )) as { month: string; created: number | string }[];
  const campusRows = (await run(
    `SELECT NULLIF(campus, '') AS campus, COUNT(DISTINCT id)::int AS accounts
       FROM (${CAMPUS_MEMBERSHIP_SQL}) membership
      GROUP BY 1
      ORDER BY accounts DESC, campus ASC NULLS LAST`
  )) as { campus: string | null; accounts: number | string }[];
  Logger.debug(`account totals: ${campusRows.length} campus bucket(s)`, 'AdminAccountTotals');
  const byMonth = new Map(grouped.map((r) => [r.month, Number(r.created)]));
  return {
    total: Number(totalRow?.total ?? 0),
    monthly: months.map((month) => ({ month, created: byMonth.get(month) ?? 0 })),
    byCampus: campusRows.map((r) => ({
      campus: typeof r.campus === 'string' && r.campus !== '' ? r.campus : null,
      accounts: Number(r.accounts),
    })),
  };
}
