/**
 * THE STABLE `code` OF EVERY REFUSAL A USER CAN ACT ON, one name each (core-service half; the
 * delivery service keeps its own table in `chat-delivery-service/src/utils/refusal-codes.ts`).
 *
 * A server exception's `message` is dev-facing and never shown: the client words a refusal from its
 * `code` through Paraglide (`frontend/src/lib/utils/refusalCodes.ts`, the mirror of both tables -
 * its test fails when one drifts). A code is a CONTRACT: renaming one strands every client that
 * knows it. Codes are additive - the old `message` text stays beside the code, so a client that
 * predates it reads what it always read.
 *
 * `MAINTENANCE`, `ACCOUNT_SUSPENDED`, `ACCOUNT_ERASURE_PENDING` and `ACCOUNT_ERASURE_BLOCKED` are coded in
 * `auth.controller.ts`, and `USER_ID_INVALID` in `users/user-id.ts`; the sign-in flow words them
 * (`frontend/src/lib/stores/auth.ts`), so they are not repeated here.
 */
import { REVIEW_COHORT_BOUNDARY } from '../review-cohort';

export const RefusalCode = {
  /** 400 - a block aimed at oneself. */
  BLOCK_SELF: 'BLOCK_SELF',
  /** 404 - the person to block does not exist. */
  BLOCK_TARGET_NOT_FOUND: 'BLOCK_TARGET_NOT_FOUND',
  /** 422 - the block list is full (`max` carries the cap). */
  BLOCK_LIMIT_REACHED: 'BLOCK_LIMIT_REACHED',
  /** 404 - an unblock of somebody who was not blocked. */
  NOT_BLOCKED: 'NOT_BLOCKED',
  /** 403 - an administrator may not remove their own administrator right. */
  ADMIN_SELF_DEMOTE: 'ADMIN_SELF_DEMOTE',
  /** 403 - an administrator may not change their own administrator right, granting included. */
  ADMIN_SELF_CHANGE: 'ADMIN_SELF_CHANGE',
  /** 403 - an administrator may not suspend their own account (another administrator must). */
  SUSPENSION_SELF: 'SUSPENSION_SELF',
  /** 403 - a platform administrator's account is not suspended: the flag is removed first. */
  SUSPENSION_OF_ADMIN: 'SUSPENSION_OF_ADMIN',
  /** 403 - another platform administrator's sessions are not ended from the people panel (the flag goes first). */
  SESSIONS_END_OF_ADMIN: 'SESSIONS_END_OF_ADMIN',
  /** 409 - the open sockets of an account that is not suspended are not closed from the person page. */
  ACCOUNT_NOT_SUSPENDED: 'ACCOUNT_NOT_SUSPENDED',
  /** 403 - the administrator right is not granted to a suspended account (lift the suspension first). */
  ADMIN_OF_SUSPENDED: 'ADMIN_OF_SUSPENDED',
  /** 400 - a people search with no filter at all. */
  USER_SEARCH_FILTER_REQUIRED: 'USER_SEARCH_FILTER_REQUIRED',
  /** 400 - a people search longer than the cap (`max` carries it). */
  USER_SEARCH_TOO_LONG: 'USER_SEARCH_TOO_LONG',
  /**
   * 401 - a refresh whose session the owner's revocation of its device ended; `userId` and
   * `deviceId` name that device. The same name the delivery service gives a device-creating call
   * from such a device, so the client has ONE name for the fact.
   */
  DEVICE_REVOKED_BY_OWNER: 'DEVICE_REVOKED_BY_OWNER',
  /**
   * 403 - an act across the review cohort's boundary (`review-cohort.ts`, which names the value and
   * throws it as `ReviewCohortBoundaryException`, a `refusalBody`-shaped body). Neutral, like a block.
   */
  REVIEW_COHORT_BOUNDARY: REVIEW_COHORT_BOUNDARY,
  /**
   * 410 - the personal notepad routes (`/users/me/notes*`) once the caller holds no notepad: it was
   * moved into "Mes notes" (`users/notepad.ts`), or there never was one, and no new one is written.
   */
  NOTEPAD_MOVED: 'NOTEPAD_MOVED',
  /**
   * 409 - `POST /users/me/notes/moved` naming a notepad the server no longer holds as it is: an
   * older build saved it since it was read. Nothing was deleted; the mover reads it again.
   */
  NOTEPAD_CHANGED: 'NOTEPAD_CHANGED',
  /**
   * 429 - `POST /users/mail-senders` naming a new sender past the account's daily cap of distinct
   * school senders (`mail-sender-volume.ts`). Never shown: the client holds it for the page and
   * draws the initials (`mailSenderFaces.svelte.ts`).
   */
  MAIL_SENDERS_DAILY_CAP: 'MAIL_SENDERS_DAILY_CAP',
} as const;

/** A stable refusal code of this service. */
export type RefusalCodeName = (typeof RefusalCode)[keyof typeof RefusalCode];

/**
 * The body of a coded refusal: `{ code, message, ...extra }`, which Nest serialises as the response
 * body itself. `message` stays the dev-facing text a pre-code client already read.
 */
export function refusalBody(
  code: RefusalCodeName,
  message: string,
  extra: Record<string, unknown> = {}
): { code: RefusalCodeName; message: string } & Record<string, unknown> {
  return { code, message, ...extra };
}
