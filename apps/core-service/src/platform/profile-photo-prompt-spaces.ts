import type { Campus } from '../users/miconnect-profile';
import { isInReviewCohort } from '../review-cohort';

/**
 * WHO IS OFFERED THE PROFILE-PHOTO PROMPT - TEMPORARY (owner, 2026-11-10): for now only the accounts
 * whose space is ICM at Saint-Etienne. The set is the runtime variable `PROFILE_PHOTO_PROMPT_SPACES`,
 * read here and handed to the client as a boolean in the `help-seen` answer, so widening it is an
 * environment change and not a release. Delete this module, its variable and its manifest row the
 * day the prompt opens to everyone (docs/wiki/frontend/guided-help.md).
 *
 * THE VOCABULARY IS THE SPACES' OWN: a space is a `formation x campus` pair, the formation spelled
 * as `users.cursus` and `spaces.formation` spell it and the campus as the cursus entry does (a
 * lower-case slug, from the grid). The variable is a comma-separated list of `FORMATION:campus`,
 * for example `ICM:saint-etienne`. An account is in a space by the same rule `readerSpaces`
 * (social-service) states: one of its cursus entries is the pair (formation and campus);
 * a review-cohort account has no space.
 *
 * UNSET OR EMPTY IS NOBODY. A VALUE THAT DOES NOT PARSE IS NOBODY TOO, AND LOUDLY: a typo must never
 * widen the prompt, so the parse reports the entry it refused and the boot logs it as an error.
 */

/** The shape of a slug (a formation or a campus): letters, digits and dashes. */
const SLUG_SHAPE = /^[A-Za-z][A-Za-z0-9-]*$/;

/** The environment variable holding the eligible spaces. */
export const PROFILE_PHOTO_PROMPT_SPACES_ENV = 'PROFILE_PHOTO_PROMPT_SPACES';

/** One eligible space. */
export interface PromptSpace {
  formation: string;
  campus: Campus;
}

/** What the variable resolved to: the spaces, and the entries that were refused. */
export interface PromptSpaces {
  spaces: PromptSpace[];
  /** Empty when the value parsed whole. A non-empty list means `spaces` is empty: nobody. */
  invalid: string[];
}

/** Parses the variable. Any refused entry voids the whole value: a half-read list is a guess. */
export function parsePromptSpaces(raw: string | undefined): PromptSpaces {
  const entries = (raw ?? '')
    .split(',')
    .map((e) => e.trim())
    .filter((e) => e.length > 0);
  const spaces: PromptSpace[] = [];
  const invalid: string[] = [];
  for (const entry of entries) {
    const parts = entry.split(':');
    // Only the SHAPE is judged: the variable is operator configuration, and a couple the grid does not
    // hold simply matches nobody (`isPromptEligible` compares against the stored cursus couples).
    const [formation, campus] = parts;
    if (parts.length === 2 && SLUG_SHAPE.test(formation) && SLUG_SHAPE.test(campus)) {
      spaces.push({ formation, campus });
    } else {
      invalid.push(entry);
    }
  }
  return invalid.length > 0 ? { spaces: [], invalid } : { spaces, invalid };
}

/** The profile facts eligibility reads, as `users` stores them. */
export interface PromptProfile {
  id: string;
  campus?: string | null;
  cursus?: unknown;
}

/** Whether the account is in one of `spaces`. No campus, no cursus or a review account: no. */
export function isPromptEligible(
  profile: PromptProfile | null,
  spaces: readonly PromptSpace[]
): boolean {
  if (!profile || spaces.length === 0 || isInReviewCohort(profile.id)) return false;
  if (!Array.isArray(profile.cursus)) return false;
  // The couples of the cursus (D6 amended): each entry names its formation and its campus.
  const couples = new Set(
    (profile.cursus as unknown[]).map((e) => {
      const entry =
        e && typeof e === 'object' ? (e as { formation?: unknown; campus?: unknown }) : {};
      return `${String(entry.formation)}|${String(entry.campus)}`;
    })
  );
  return spaces.some((s) => couples.has(`${s.formation}|${s.campus}`));
}
