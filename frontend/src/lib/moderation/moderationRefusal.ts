import { m } from '$lib/paraglide/messages';
import { refusalCode } from '$lib/utils/apiRefusal';
import { Log } from '$lib/utils/Log';

/**
 * The typed codes social-service puts on a refused MODERATION act (hide, unhide, unmask, delete a
 * post or a comment, cut a live, review a report) - the copy of the constants of
 * `apps/social-service/src/spaces/bde-moderation.ts`, pinned to them by `moderationRefusal.test.ts`.
 *
 * `MODERATION_RESERVED_TO_PLATFORM_ADMIN` is the owner's rule of 2026-11-03: no BDE moderates what
 * is published in an institution's or another BDE's name - only its own moderators (owner,
 * 2026-11-15, decision 4) and the platform admin do.
 */
export const MODERATION_REFUSAL_CODES = {
  MODERATION_RESERVED_TO_PLATFORM_ADMIN: 'MODERATION_RESERVED_TO_PLATFORM_ADMIN',
  MODERATION_OUT_OF_SCOPE: 'MODERATION_OUT_OF_SCOPE',
  MODERATION_OUTSIDE_OWN_INSTITUTION: 'MODERATION_OUTSIDE_OWN_INSTITUTION',
  MODERATOR_REQUIRED: 'MODERATOR_REQUIRED',
} as const;

/**
 * The typed codes core-service puts on a refused bio ERASURE (`apps/core-service/src/users/bio-erasure.errors.ts`),
 * pinned to them by `moderationRefusal.test.ts`. The scope refusals it forwards from social-service are
 * the four above. `BIO_ERASURE_TAKES_NO_TEXT` is never worded: the client sends a reason and no text.
 */
export const BIO_ERASURE_REFUSAL_CODES = {
  BIO_ERASURE_SCOPE_UNAVAILABLE: 'BIO_ERASURE_SCOPE_UNAVAILABLE',
} as const;

const WORDING: Readonly<Record<string, () => string>> = {
  [MODERATION_REFUSAL_CODES.MODERATION_RESERVED_TO_PLATFORM_ADMIN]:
    m.moderation_refusal_reserved_to_platform_admin,
  [MODERATION_REFUSAL_CODES.MODERATION_OUT_OF_SCOPE]: m.moderation_refusal_out_of_scope,
  [MODERATION_REFUSAL_CODES.MODERATION_OUTSIDE_OWN_INSTITUTION]:
    m.moderation_refusal_outside_own_institution,
  [MODERATION_REFUSAL_CODES.MODERATOR_REQUIRED]: m.moderation_refusal_moderator_required,
  [BIO_ERASURE_REFUSAL_CODES.BIO_ERASURE_SCOPE_UNAVAILABLE]:
    m.moderation_refusal_bio_scope_unavailable,
};

/**
 * The sentence for a refused moderation act, read from the refusal's CODE (never its English
 * message), or `null` when the error carries none of these codes - the caller then keeps its own
 * generic line rather than inventing a reason.
 *
 * @param error What the moderation call threw.
 */
export function describeModerationRefusal(error: unknown): string | null {
  const code = refusalCode(error);
  if (!code || !Object.hasOwn(WORDING, code)) return null;
  Log.d(`moderation refusal code=${code}`);
  return WORDING[code]();
}
