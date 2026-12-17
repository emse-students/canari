/**
 * THE ACCOUNT TOTALS OF THE ADMIN OBSERVATORY (`/admin/usage`, owner 2026-12-06): how many accounts
 * exist and how many were created each month. ONE implementation, here, because core-service owns
 * the account table; the usage service never counts accounts.
 *
 * AGGREGATES ONLY (charter principle 3, register C31): the answer holds numbers and month labels and
 * nothing else, so a row's identity cannot reach the wire whatever the query returns - the answer
 * is BUILT from named fields, never spread from a row.
 */

/** How many calendar months the growth series covers, the current one included. */
export const GROWTH_MONTHS = 12;

/** The answer of `GET /api/users/admin/account-totals`. */
export interface AccountTotals {
  /** Every account, administrators and never-active ones included. */
  total: number;
  /** One entry per calendar month, oldest first, `YYYY-MM`; a month without creations is a true 0. */
  monthly: { month: string; created: number }[];
}

/** Runs one SQL statement; the service passes `userRepository.query`. */
export type RunQuery = (sql: string, params?: unknown[]) => Promise<unknown[]>;

/** The `YYYY-MM` labels of the {@link GROWTH_MONTHS} months ending with `now`'s (UTC), oldest first. */
export function growthMonths(now: Date): string[] {
  const out: string[] = [];
  for (let back = GROWTH_MONTHS - 1; back >= 0; back--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

/** Reads the totals. Two statements, both aggregates: a count, and a count grouped by month. */
export async function readAccountTotals(run: RunQuery, now = new Date()): Promise<AccountTotals> {
  const months = growthMonths(now);
  const [totalRow] = (await run(`SELECT COUNT(*)::int AS total FROM users`)) as {
    total: number | string;
  }[];
  const grouped = (await run(
    `SELECT to_char(date_trunc('month', "createdAt"), 'YYYY-MM') AS month, COUNT(*)::int AS created
       FROM users
      WHERE "createdAt" >= $1::timestamp
      GROUP BY 1`,
    [`${months[0]}-01`]
  )) as { month: string; created: number | string }[];
  const byMonth = new Map(grouped.map((r) => [r.month, Number(r.created)]));
  return {
    total: Number(totalRow?.total ?? 0),
    monthly: months.map((month) => ({ month, created: byMonth.get(month) ?? 0 })),
  };
}
