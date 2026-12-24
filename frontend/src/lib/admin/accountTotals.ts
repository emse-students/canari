/**
 * THE ACCOUNT TOTALS the usage observatory draws (owner, 2026-12-06): how many accounts exist and
 * how many were created each month, computed by core-service (it owns the account table) in ONE
 * implementation. Aggregates only: the answer holds counts and month labels, never an account.
 */
import { apiFetch } from '$lib/utils/apiFetch';
import { coreUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';

export interface AccountTotals {
  total: number;
  /** Oldest first, `YYYY-MM`. A month with no creation is a measured zero. */
  monthly: { month: string; created: number }[];
  /**
   * Accounts per campus slug, `campus: null` being "no campus". A person counts once per campus they
   * belong to, so the rows may add up to more than `total`.
   */
  byCampus: { campus: string | null; accounts: number }[];
}

/** Whether an answer has the documented shape; anything else is "not measured", never a guess. */
export function isAccountTotals(value: unknown): value is AccountTotals {
  const v = value as Partial<AccountTotals> | null;
  return (
    typeof v?.total === 'number' &&
    Array.isArray(v.monthly) &&
    v.monthly.every((r) => typeof r?.month === 'string' && typeof r?.created === 'number') &&
    Array.isArray(v.byCampus) &&
    v.byCampus.every(
      (r) =>
        (r?.campus === null || typeof r?.campus === 'string') && typeof r?.accounts === 'number'
    )
  );
}

/**
 * Reads the totals. `null` means NOT MEASURED (the service did not answer, or answered something
 * else): the page says so and never draws a zero. The failure is logged.
 */
export async function fetchAccountTotals(): Promise<AccountTotals | null> {
  Log.d('admin.usage.accountTotals fetch');
  try {
    const res = await apiFetch(`${coreUrl()}/api/users/admin/account-totals`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body: unknown = await res.json();
    if (!isAccountTotals(body)) throw new Error('unexpected shape');
    return body;
  } catch (e) {
    Log.w('admin.usage.accountTotals failed - the page says "not measured"', e);
    return null;
  }
}
