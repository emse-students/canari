/**
 * The community refusals the UI has to name precisely, keyed by the stable `code` social-service
 * throws alongside them.
 *
 * A code is a TYPE; the sentence beside it is prose the backend may reword at any moment, and a
 * distinction carried in prose is one exactly one call site will ever make. These live in one place
 * because the same refusal reaches the user from three different screens - leaving a community from
 * the sidebar, removing a member from the admin modal, and opening an invite link - and each of
 * them used to print the raw API body instead.
 */

import { m } from '$lib/paraglide/messages';

const COMMUNITY_REFUSALS: Record<string, () => string> = {
  /** Leaving, being kicked or being demoted would leave the community with members and no admin. */
  WORKSPACE_WOULD_HAVE_NO_ADMIN: () => m.chat_community_no_admin_left_error(),
  /**
   * A departure (leaving, a removal, an access change) that could not be completed this time: the
   * person is still a member and the same action may simply be retried.
   */
  DEPARTURE_SUPERSEDED: () => m.chat_community_departure_retry_error(),
  /** An invite link outliving its community: everyone who belonged to it is gone. */
  WORKSPACE_HAS_NO_MEMBERS: () => m.chat_community_gone_error(),
  /**
   * The invitee exists and has never opened Canari on any device, so no key could reach them.
   *
   * Deliberately a DIFFERENT sentence from the one below. Until 2026-08-19 the server could not
   * tell these apart at all: its device lookup answered "has devices" on a transport failure, so a
   * key service that was down let the invitation through and told the inviter it had worked.
   */
  USER_HAS_NO_DEVICE: () => m.chat_invite_user_has_no_device_error(),
  /** The key service could not be asked. About us, not about them, and worth retrying. */
  KEY_DISTRIBUTION_UNAVAILABLE: () => m.chat_key_distribution_unavailable_error(),
  /**
   * Someone the action would take access from (a kick, a salon removal, a salon made or created
   * private) holds a permission the actor does not: removals reach only so far.
   */
  REMOVAL_EXCEEDS_ACTOR: () => m.chat_community_removal_exceeds_actor_error(),
  /** A role assignment, permission edit or new role reaching past the actor's own permissions. */
  ROLE_CHANGE_EXCEEDS_ACTOR: () => m.chat_community_role_change_exceeds_actor_error(),
  /** A role name that is too long or holds a control character. */
  ROLE_LABEL_INVALID: () => m.chat_role_name_invalid_error(),
  /** A role rename by someone who is not an administrator (their screen was stale). */
  ROLE_RENAME_REQUIRES_ADMIN: () => m.chat_role_name_forbidden_error(),
  /** An invitation naming a role its sender may not grant. */
  INVITE_ROLE_NOT_GRANTABLE: () => m.chat_invite_role_not_grantable_error(),
  /** A salon access edit computed from a row another edit changed since: nothing saved, retryable. */
  CHANNEL_ACCESS_CHANGED: () => m.chat_channel_access_changed_error(),
  /**
   * A salon access edit that would grant someone who left or was removed from the community while it
   * was in flight: nothing saved, and the same list would be refused again.
   */
  CHANNEL_GRANTEE_NOT_MEMBER: () => m.chat_channel_grantee_not_member_error(),
  /** A community name that is empty, longer than 80 characters, or holds a control character. */
  COMMUNITY_NAME_INVALID: () => m.chat_community_name_invalid_error(),
  /** A name from which no address can be made (no letter and no digit in it). */
  COMMUNITY_SLUG_INVALID: () => m.chat_community_slug_invalid_error(),
  /** More communities created in the last hour than one account may. */
  COMMUNITY_CREATION_RATE: () => m.chat_community_creation_rate_error(),
  /** The account already holds as many communities as one account may. */
  COMMUNITY_OWNED_LIMIT: () => m.chat_community_owned_limit_error(),
  /** A role change computed from a member another edit changed or removed since: nothing saved. */
  MEMBER_CHANGED_MEANWHILE: () => m.chat_community_member_changed_error(),
  /**
   * THE ANSWERS EVERY COMMUNITY AND SALON ROUTE SHARES (`community-refusals.ts`): they were bare
   * English sentences, so a 403 could only be worded by status and a 404 not at all.
   */
  WORKSPACE_NOT_FOUND: () => m.chat_community_workspace_not_found_error(),
  CHANNEL_NOT_FOUND: () => m.chat_community_channel_not_found_error(),
  CHANNEL_MESSAGE_NOT_FOUND: () => m.chat_community_message_not_found_error(),
  ROLE_NOT_FOUND: () => m.chat_community_role_not_found_error(),
  NOT_A_COMMUNITY_MEMBER: () => m.chat_community_not_a_member_error(),
  CHANNEL_ACCESS_DENIED: () => m.chat_community_channel_access_denied_error(),
  TARGET_NOT_A_COMMUNITY_MEMBER: () => m.chat_community_target_not_a_member_error(),
  COMMUNITY_MEMBER_NOT_FOUND: () => m.chat_community_member_not_found_error(),
  WORKSPACE_INVITE_INVALID: () => m.chat_community_invite_invalid_error(),
  COMMUNITY_PERMISSION_MISSING: () => m.chat_community_permission_missing_error(),
};

/** The sentence naming a permission, keyed by the real permission key social-service names. */
const PERMISSION_LABELS: Record<string, () => string> = {
  'channel.manage': () => m.chat_permission_manage_channel_label(),
  'channel.moderate': () => m.chat_permission_moderate_label(),
  'member.invite': () => m.chat_permission_invite_label(),
  'member.kick': () => m.chat_permission_kick_label(),
  'role.manage': () => m.chat_permission_manage_roles_label(),
  'workspace.manage': () => m.chat_permission_manage_workspace_label(),
};

/**
 * The permission keys a `COMMUNITY_PERMISSION_MISSING` body names (`permissions`), read from the raw
 * response body a `ChannelApiError` carries as its message. A body that is not JSON, or names none,
 * answers an empty list - the sentence then stays generic.
 */
export function permissionsOfRefusalBody(raw: string): string[] {
  try {
    const body = JSON.parse(raw) as { permissions?: unknown };
    return Array.isArray(body.permissions)
      ? body.permissions.filter((p): p is string => typeof p === 'string')
      : [];
  } catch {
    return [];
  }
}

/** Every code this table words, read by the drift test against social-service's `community-refusals.ts`. */
export const WORDED_COMMUNITY_REFUSAL_CODES: readonly string[] = Object.keys(COMMUNITY_REFUSALS);

/**
 * The localized sentence for a coded refusal, or null when the code is unknown - in which case the
 * caller keeps whatever generic handling it already had, rather than inventing a wrong reason.
 */
export function describeCommunityRefusal(
  code: string | null | undefined,
  permissions: readonly string[] = []
): string | null {
  if (!code) return null;
  if (code === 'COMMUNITY_PERMISSION_MISSING') {
    const labels = permissions.map((p) => PERMISSION_LABELS[p]?.()).filter((l): l is string => !!l);
    if (labels.length > 0) {
      return m.chat_community_permission_missing_named_error({ permission: labels.join(' / ') });
    }
  }
  const describe = COMMUNITY_REFUSALS[code];
  return describe ? describe() : null;
}
