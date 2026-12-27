/**
 * THE ALUMNI LINK REMINDER (D44, docs/wiki/miconnect-alumni-link.md "Rules in force").
 *
 * For promo P (the entry year of a cursus), an account with no Alumni link is reminded from
 * 1 September P+1; MiConnect itself blocks from 1 February P+2 (its own stage, not Canari's). Canari
 * draws the skippable half as a banner, from two facts the server serves on the reader's own
 * profile: the cursus, and `alumniLinked` - the `alumni_linked` claim of the last sign-in.
 */
import type { CursusEntry } from './miconnectProfile';
import { Log } from '$lib/utils/Log';

/**
 * The formations the Alumni link is OFFERED to (owner, 2026-12-06): ICM and ISMIN only. It gates
 * the prompt, never the link itself (MiConnect's sources page stays open to anyone who goes there).
 */
const ALUMNI_PROMPT_FORMATIONS: readonly string[] = ['ICM', 'ISMIN'];

/** The page of MiConnect's user settings where a source (the Alumni one) is linked. */
const MICONNECT_SOURCES_SETTINGS_PATH = '/if/user/#/settings;page-sources';

/**
 * The first day the reminder is due for an entry year: 1 September of the following year, LOCAL
 * midnight - the school's calendar, not UTC.
 */
function alumniReminderStart(promo: number): Date {
  return new Date(promo + 1, 8, 1);
}

/**
 * Whether the banner is owed to this reader on `now`.
 *
 * - `alumniLinked` must be an explicit `false`: `true` is done, and `null`/absent is UNKNOWN (a
 *   MiConnect that does not emit the claim yet, a profile cached before it) - never a reason to nag;
 * - only the cursus whose formation is ICM or ISMIN count (owner, 2026-12-06): a person with
 *   several cursus is eligible when ANY of them is one, and the EARLIEST promo among the eligible
 *   ones decides; a person with no eligible cursus (staff, a post only, FISA, PDIS, Autre) is
 *   never reminded.
 *
 * `now` is a parameter, never read here: the rule is tested on fixed dates.
 */
export function alumniLinkReminderDue(
  profile: { cursus?: CursusEntry[]; alumniLinked?: boolean | null },
  now: Date
): boolean {
  if (profile.alumniLinked !== false) return false;
  const promos = (profile.cursus ?? [])
    .filter((c) => ALUMNI_PROMPT_FORMATIONS.includes(c.formation))
    .map((c) => c.promo)
    .filter((p) => Number.isInteger(p));
  if (promos.length === 0) {
    Log.d('alumniLink', 'no ICM or ISMIN cursus, no reminder');
    return false;
  }
  return now.getTime() >= alumniReminderStart(Math.min(...promos)).getTime();
}

/** MiConnect's sources settings page under `base` (the configured MiConnect URL), or null. */
export function miconnectSourcesSettingsUrl(base: string): string | null {
  const root = base.trim().replace(/\/+$/, '');
  return root ? `${root}${MICONNECT_SOURCES_SETTINGS_PATH}` : null;
}
