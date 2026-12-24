import { m } from '$lib/paraglide/messages';
import { REVIEW_COHORT_BOUNDARY_CODE, type WordedRefusalCode } from './refusalContract';

// The code names, the typed-elsewhere list and the contract predicate live in `refusalContract.ts`
// (no catalogue import); re-exported so every reader keeps its import path.
export {
  DEVICE_REVOKED_BY_OWNER,
  REVIEW_COHORT_BOUNDARY_CODE,
  TYPED_ELSEWHERE_CODES,
  WORDED_REFUSAL_CODES,
  revokedDeviceOfRefusal,
  type RevokedDeviceIdentity,
} from './refusalContract';

/**
 * THE SENTENCE OF EVERY STABLE SERVER REFUSAL CODE A MEMBER CAN ACT ON.
 *
 * The mirror of `apps/chat-delivery-service/src/utils/refusal-codes.ts` and
 * `apps/core-service/src/common/refusal-codes.ts`: the server names a refusal with a `code`, the
 * client words it here through Paraglide, and nothing ever shows the server's own English
 * `message` or branches on it. `refusalCodes.test.ts` fails when a server registry gains a code
 * that is neither worded here nor declared in {@link TYPED_ELSEWHERE_CODES}.
 *
 * Read the code with `refusalCode(error)` (`apiRefusal.ts`) and word it with
 * {@link describeRefusalCode}; a code this table does not know answers `null`, which leaves the
 * caller's own generic line in place rather than inventing a reason.
 */

/**
 * Social-service's community and salon refusals (`NOT_A_COMMUNITY_MEMBER`, `CHANNEL_ACCESS_DENIED`...,
 * `apps/social-service/src/channels/community-refusals.ts`) are worded by `describeCommunityRefusal`, not
 * here. They are `{ code, message }` bodies with no `statusCode`, so `refusalOrigin` reads them as the
 * edge's: fine for a refusal that is only WORDED, never for one that decides a destructive step.
 */
const REFUSAL_WORDING: Readonly<Record<WordedRefusalCode, () => string>> = {
  NOT_A_MEMBER: m.refusal_not_a_member,
  MEMBERSHIP_NOT_ALLOWED: m.refusal_membership_not_allowed,
  USER_BLOCKED: m.refusal_user_blocked,
  [REVIEW_COHORT_BOUNDARY_CODE]: m.refusal_review_cohort_boundary,
  INVITE_INVALID: m.invite_not_found,
  INVITE_NOT_A_GROUP: m.refusal_invite_not_a_group,
  NO_ACTIVE_DEVICE: m.refusal_no_active_device,
  PIN_INCORRECT: m.auth_pin_change_current_incorrect,
  PIN_NOT_SET: m.refusal_pin_not_set,
  BLOCK_SELF: m.refusal_block_self,
  BLOCK_TARGET_NOT_FOUND: m.refusal_block_target_not_found,
  BLOCK_LIMIT_REACHED: m.refusal_block_limit_reached,
  NOT_BLOCKED: m.refusal_not_blocked,
  ADMIN_SELF_DEMOTE: m.refusal_admin_self_demote,
  ADMIN_SELF_CHANGE: m.refusal_admin_self_change,
  SUSPENSION_SELF: m.refusal_suspension_self,
  SUSPENSION_OF_ADMIN: m.refusal_suspension_of_admin,
  SESSIONS_END_OF_ADMIN: m.refusal_sessions_end_of_admin,
  ACCOUNT_NOT_SUSPENDED: m.refusal_account_not_suspended,
  ADMIN_OF_SUSPENDED: m.refusal_admin_of_suspended,
  USER_SEARCH_FILTER_REQUIRED: m.refusal_user_search_filter_required,
  USER_SEARCH_TOO_LONG: m.refusal_user_search_too_long,
  CALLS_DISABLED: m.call_calls_disabled,
  CALLS_VIDEO_DISABLED: m.call_video_disabled,
  GROUP_CALLS_DISABLED: m.call_group_calls_disabled,
  GROUP_CALL_CLIENT_TOO_OLD: m.call_group_client_too_old,
  GROUP_CALL_RELAY_UNAVAILABLE: m.call_group_relay_unavailable,
  GROUP_CALL_ROOM_FULL: m.call_room_full,
};

/**
 * The localized sentence for a refusal code, or `null` when the code is absent or unknown.
 *
 * @param code What `refusalCode(error)` read off the refusal.
 */
export function describeRefusalCode(code: string | null | undefined): string | null {
  if (!code || !Object.hasOwn(REFUSAL_WORDING, code)) return null;
  return REFUSAL_WORDING[code as WordedRefusalCode]();
}
