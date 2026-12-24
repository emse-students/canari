import { m } from '$lib/paraglide/messages';
import { SocialApiError } from './api';

/**
 * The typed refusals of an audience write or of a creation (social-service
 * `spaces/audience-policy.ts`, `AUDIENCE_ERROR`). Classified at the THROW by `request()` as
 * `SocialApiError.code`; a screen reads the code and never the English sentence.
 */
export const AUDIENCE_REFUSAL = {
  CREATOR_CAMPUS_REQUIRED: 'AUDIENCE_CREATOR_CAMPUS_REQUIRED',
  EVERYONE_INSTITUTION_ONLY: 'AUDIENCE_EVERYONE_INSTITUTION_ONLY',
  ADMIN_OR_BDE_REQUIRED: 'AUDIENCE_ADMIN_OR_BDE_REQUIRED',
  INSTITUTION_ADMIN_ONLY: 'AUDIENCE_INSTITUTION_ADMIN_ONLY',
  OUTSIDE_BDE_CAMPUS: 'AUDIENCE_OUTSIDE_BDE_CAMPUS',
  RULE_BEYOND_BDE_SPACES: 'AUDIENCE_RULE_BEYOND_BDE_SPACES',
  ONE_CAMPUS_ONLY: 'AUDIENCE_ONE_CAMPUS_ONLY',
  DEFAULT_CAMPUS_UNDECIDED: 'AUDIENCE_DEFAULT_CAMPUS_UNDECIDED',
  /** Same normalised name AND same audience as another active entity (association-name-space.ts). */
  NAME_TAKEN_IN_SPACE: 'ASSOCIATION_NAME_TAKEN_IN_SPACE',
} as const;

export type AudienceRefusalCode = (typeof AUDIENCE_REFUSAL)[keyof typeof AUDIENCE_REFUSAL];

const KNOWN: ReadonlySet<string> = new Set(Object.values(AUDIENCE_REFUSAL));

/** The audience refusal an error carries, or `null` for anything else (never a guess from prose). */
export function audienceRefusalCode(err: unknown): AudienceRefusalCode | null {
  if (err instanceof SocialApiError && err.code !== null && KNOWN.has(err.code)) {
    return err.code as AudienceRefusalCode;
  }
  return null;
}

/** The sentence for an audience refusal code, in the reader's language. */
export function audienceRefusalText(code: AudienceRefusalCode): string {
  switch (code) {
    case AUDIENCE_REFUSAL.CREATOR_CAMPUS_REQUIRED:
      return m.audience_err_creator_campus_required();
    case AUDIENCE_REFUSAL.EVERYONE_INSTITUTION_ONLY:
      return m.audience_err_everyone_institution_only();
    case AUDIENCE_REFUSAL.ADMIN_OR_BDE_REQUIRED:
      return m.audience_err_admin_or_bde_required();
    case AUDIENCE_REFUSAL.INSTITUTION_ADMIN_ONLY:
      return m.audience_err_institution_admin_only();
    case AUDIENCE_REFUSAL.OUTSIDE_BDE_CAMPUS:
      return m.audience_err_outside_bde_campus();
    case AUDIENCE_REFUSAL.RULE_BEYOND_BDE_SPACES:
      return m.audience_err_rule_beyond_bde_spaces();
    case AUDIENCE_REFUSAL.ONE_CAMPUS_ONLY:
      return m.audience_err_one_campus_only();
    case AUDIENCE_REFUSAL.DEFAULT_CAMPUS_UNDECIDED:
      return m.audience_err_default_campus_undecided();
    case AUDIENCE_REFUSAL.NAME_TAKEN_IN_SPACE:
      return m.audience_err_name_taken();
  }
}

/** The sentence for an error when it is an audience refusal, else `null` (the caller's own fallback). */
export function audienceRefusalMessage(err: unknown): string | null {
  const code = audienceRefusalCode(err);
  return code === null ? null : audienceRefusalText(code);
}
