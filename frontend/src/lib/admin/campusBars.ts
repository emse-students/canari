/**
 * The bars of "accounts per campus" on `/admin/usage`: one per campus the server counted, named in
 * words (the profile's campus label, Paraglide fr and en), plus a "no campus" bar. A slug this build
 * does not know yet (a campus added in the platform settings) shows as itself rather than vanishing.
 */
import { m } from '$lib/paraglide/messages';
import { CAMPUSES, campusLabel, type Campus } from '$lib/profile/miconnectProfile';
import { Log } from '$lib/utils/Log';
import type { Bar } from '$lib/components/admin/BarChart.svelte';

/** Whether `slug` is a campus this build can name (the shared {@link CAMPUSES} list). */
function isKnownCampus(slug: string): slug is Campus {
  return (CAMPUSES as readonly string[]).includes(slug);
}

/**
 * Shapes the server's per-campus rows (already ordered, most accounts first) into chart bars. Pure
 * and called once per fetch (never from a `$derived`): an unknown slug is logged here, once.
 */
export function campusBars(rows: { campus: string | null; accounts: number }[]): Bar[] {
  Log.d(`admin.usage.campusBars ${rows.length} row(s)`);
  return rows.map((row) => {
    let label: string;
    if (row.campus === null) label = m.admin_usage_accounts_campus_none();
    else if (isKnownCampus(row.campus)) label = campusLabel(row.campus);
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
