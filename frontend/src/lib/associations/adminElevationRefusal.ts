import { m } from '$lib/paraglide/messages';
import { SocialApiError } from '$lib/associations/api';

/** The typed codes of a platform admin's refusal inside an association it is no member of. */
export const ADMIN_ELEVATION_REFUSAL = {
  /** Seat yourself with the right first (owner, 2026-12-24). */
  ELEVATION_REQUIRED: 'PLATFORM_ADMIN_ELEVATION_REQUIRED',
  /** The entity's kind excludes the flag: no seat can carry it, so no "add yourself" hint. */
  FLAG_NOT_APPLICABLE: 'PLATFORM_ADMIN_FLAG_NOT_APPLICABLE',
} as const;

/**
 * The sentence for a refused write of a platform admin, read from the typed code the server
 * classified at the throw, never from its message. `null` for any other refusal, so the caller
 * keeps its own generic error.
 */
export function adminElevationMessage(err: unknown): string | null {
  if (!(err instanceof SocialApiError)) return null;
  switch (err.code) {
    case ADMIN_ELEVATION_REFUSAL.ELEVATION_REQUIRED:
      return m.asso_admin_elevation_required();
    case ADMIN_ELEVATION_REFUSAL.FLAG_NOT_APPLICABLE:
      return m.asso_admin_flag_not_applicable();
    default:
      return null;
  }
}
