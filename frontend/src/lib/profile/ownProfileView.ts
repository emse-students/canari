/**
 * WHAT THE OWN PROFILE ADDS TO THE SHARED VIEW (`ProfileView`), and what it leaves to a row.
 *
 * The own profile draws the very view of someone else's; the pencils it adds link to the existing
 * section editors (`/profile/me/<section>`). The fields the shared view does not draw - the
 * birthday and its audience, the followers, the subscriptions, the app's settings - stay one row
 * each below it (`ownHubRows`), so nothing the owner could reach before is lost.
 */
import type { HubRow } from '$lib/components/navigation/breadcrumb';
import { Log } from '$lib/utils/Log';
import { profileSectionHref, type ProfileSection } from '$lib/profile/profileSections';

/** The sections whose field is drawn by the shared view, each with its editor route. */
export const OWN_PROFILE_EDIT_HREFS: Partial<Record<ProfileSection, string>> = {
  bio: profileSectionHref('bio'),
  associations: profileSectionHref('associations'),
  career: profileSectionHref('career'),
  info: profileSectionHref('info'),
};

/** Hub rows the shared view already draws as a card: dropped from the row list. */
const DRAWN_BY_VIEW: ReadonlySet<string> = new Set([
  'bio',
  'associations',
  'career',
  'sponsorship',
  'info',
]);

/** The hub rows that remain once the shared view carries the fields it draws. */
export function ownHubRows(rows: HubRow[]): HubRow[] {
  const kept = rows.filter((r) => !DRAWN_BY_VIEW.has(r.key));
  Log.d('ownProfileView', `${kept.length} owner-only row(s) kept of ${rows.length}`);
  return kept;
}
