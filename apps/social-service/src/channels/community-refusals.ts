/**
 * THE STABLE `code` OF THE REFUSALS EVERY COMMUNITY AND SALON ROUTE SHARES (social-service half of
 * the refusal contract; the delivery and core services keep their own tables).
 *
 * These five answers used to be bare English sentences repeated at ~120 throw sites, so the client
 * could only word them by status (`403` read as "missing permission" whatever the cause) or show
 * the prose. A code is a TYPE, the `message` beside it stays for logs and for clients that predate
 * the code, and the client words each one through Paraglide
 * (`frontend/src/lib/utils/chat/communityErrors.ts`, whose test fails when a code here is not worded).
 * Codes are additive and never renamed: renaming one strands every client that knows it.
 */

/** 404 - the community (workspace) does not exist, or was deleted. */
export const WORKSPACE_NOT_FOUND = 'WORKSPACE_NOT_FOUND';
/** 404 - the salon does not exist, or was deleted. */
export const CHANNEL_NOT_FOUND = 'CHANNEL_NOT_FOUND';
/** 404 - the message does not exist in that salon, or was deleted. */
export const CHANNEL_MESSAGE_NOT_FOUND = 'CHANNEL_MESSAGE_NOT_FOUND';
/** 404 - the role does not exist in that community, or was deleted. */
export const ROLE_NOT_FOUND = 'ROLE_NOT_FOUND';
/** 403 or 404 - the caller holds no seat in the community. */
export const NOT_A_COMMUNITY_MEMBER = 'NOT_A_COMMUNITY_MEMBER';
/** 403 - the caller is in the community but not on this salon's access list. */
export const CHANNEL_ACCESS_DENIED = 'CHANNEL_ACCESS_DENIED';
/** 403 - the caller's roles do not grant the permission the act needs. */
export const COMMUNITY_PERMISSION_MISSING = 'COMMUNITY_PERMISSION_MISSING';

/** Every code of this module, in one list, for the drift test against the client's wording. */
export const COMMUNITY_REFUSAL_CODES: readonly string[] = [
  WORKSPACE_NOT_FOUND,
  CHANNEL_NOT_FOUND,
  CHANNEL_MESSAGE_NOT_FOUND,
  ROLE_NOT_FOUND,
  NOT_A_COMMUNITY_MEMBER,
  CHANNEL_ACCESS_DENIED,
  COMMUNITY_PERMISSION_MISSING,
];

/**
 * The body of a coded refusal: `{ code, message }`, which Nest serialises as the response body
 * itself. `message` stays the dev-facing text a pre-code client already read.
 */
export function communityRefusal(code: string, message: string): { code: string; message: string } {
  return { code, message };
}
