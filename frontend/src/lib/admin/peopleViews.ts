/**
 * THE VIEWS OF `/admin/people` (S6, owner decision 2 of 2026-12-06): the directory, and the two
 * queues that used to be pages of their own. ONE parser reads the `?view=` of the URL, ONE builder
 * writes it, and the old routes build their redirect with the same function, so a deep link, the
 * push notice `admin_profile_correction` and the native `admin-alumni-duplicates` link all land on
 * the same address.
 */
import { Log } from '$lib/utils/Log';

export type PeopleView = 'directory' | 'corrections' | 'duplicates';

const VIEWS: readonly PeopleView[] = ['directory', 'corrections', 'duplicates'];

/** The `?view=` value of a view; the directory is the bare address. */
const QUERY_VALUE: Record<Exclude<PeopleView, 'directory'>, string> = {
  corrections: 'corrections',
  duplicates: 'duplicates',
};

/** An unknown or missing value is the directory: a typed URL never lands on an empty screen. */
export function parsePeopleView(value: string | null | undefined): PeopleView {
  const found = VIEWS.find((v) => v === value);
  if (value && !found) Log.d(`admin.people unknown view="${value.slice(0, 20)}" -> directory`);
  return found ?? 'directory';
}

/**
 * The query string of a view's address (`''` for the directory), to append to the resolved
 * `/admin/people`. `search` is the query of the address being left (an old route's), kept
 * whole except for its own `view`, so nothing a link carried is lost by the move.
 */
export function peopleViewQuery(view: PeopleView, search = ''): string {
  const params = new URLSearchParams(search);
  params.delete('view');
  if (view !== 'directory') params.set('view', QUERY_VALUE[view]);
  const query = params.toString();
  return query ? `?${query}` : '';
}

/** The tabs of one person's page (S7), chosen by `?tab=`; the profile is the bare address. */
export type PersonTab = 'profile' | 'rights' | 'corrections' | 'alumni' | 'moderation';

const TABS: readonly PersonTab[] = ['profile', 'rights', 'corrections', 'alumni', 'moderation'];

/** An unknown or missing value is the profile tab. */
export function parsePersonTab(value: string | null | undefined): PersonTab {
  const found = TABS.find((t) => t === value);
  if (value && !found) Log.d(`admin.person unknown tab="${value.slice(0, 20)}" -> profile`);
  return found ?? 'profile';
}

/** The query string of a tab (`''` for the profile), to append to the person's resolved address. */
export function personTabQuery(tab: PersonTab): string {
  return tab === 'profile' ? '' : `?tab=${tab}`;
}
