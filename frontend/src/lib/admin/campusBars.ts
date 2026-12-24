/**
 * The bars of "accounts per campus" on `/admin/usage`: one per campus the server counted, named in
 * words (the profile's campus label, Paraglide fr and en), plus a "no campus" bar. A slug this build
 * does not know yet (a campus added in the platform settings) shows as itself rather than vanishing.
 */
import { m } from '$lib/paraglide/messages';
import { campusLabel } from '$lib/profile/miconnectProfile';
import { Log } from '$lib/utils/Log';
import type { Bar } from '$lib/components/admin/BarChart.svelte';

/** Shapes the server's per-campus rows (already ordered, most accounts first) into chart bars. */
export function campusBars(rows: { campus: string | null; accounts: number }[]): Bar[] {
  Log.d(`admin.usage.campusBars ${rows.length} row(s)`);
  return rows.map((row) => {
    let label: string;
    if (row.campus === null) label = m.admin_usage_accounts_campus_none();
    else if (row.campus === 'gardanne' || row.campus === 'saint-etienne')
      label = campusLabel(row.campus);
    else {
      Log.w(`admin.usage.campusBars unknown campus slug "${row.campus}" shown as is`);
      label = row.campus;
    }
    return {
      key: row.campus ?? 'none',
      label,
      value: row.accounts,
      valueLabel: String(row.accounts),
    };
  });
}
