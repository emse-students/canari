import { REVIEW_COHORT_BOUNDARY } from '../review-cohort';

/**
 * THE STABLE `code` OF EVERY REFUSAL A USER CAN ACT ON, one name each.
 *
 * A server exception's `message` is dev-facing English: a client never shows it and never branches
 * on it. What a client keys on is the `code` below, and it words the refusal itself through
 * Paraglide (`frontend/src/lib/utils/refusalCodes.ts`, the mirror of this table - its test fails
 * when the two drift). A code is a CONTRACT: renaming one strands every client that already knows
 * it, so a rename is a new code plus the old one kept for as long as `minClientVersion` admits a
 * client that reads it.
 *
 * Model: `DEVICE_REVOKED`. Codes are additive - the old `message` text is kept verbatim, so a
 * client that predates a code still reads the status and the prose it always read.
 */
export const RefusalCode = {
  /**
   * 403 - the device id is banned. At registration it is answered ONLY for an id its own install
   * retired (`reason: 'retired'`), whose cure is a fresh id; the commit gate answers it for any
   * banned id, since no cure applies to a commit.
   */
  DEVICE_REVOKED: 'DEVICE_REVOKED',
  /**
   * 403 - the device's OWNER revoked it (or the ban predates the recorded reason, read the same way).
   * No cure on this device: it signs out and returns to a fresh install. A distinct code rather than
   * a field of `DEVICE_REVOKED`, so a client that predates it does NOT read it as "enrol again".
   */
  DEVICE_REVOKED_BY_OWNER: 'DEVICE_REVOKED_BY_OWNER',
  /** 400 - the account already holds its maximum of live devices. */
  DEVICE_LIMIT_REACHED: 'DEVICE_LIMIT_REACHED',
  /** 400 - a key package that does not parse or names another device. Never retryable. */
  KEY_PACKAGE_IDENTITY_INVALID: 'KEY_PACKAGE_IDENTITY_INVALID',
  /** 403 - a key-distribution group is joined and managed only through its community. */
  KEY_DISTRIBUTION_GROUP: 'KEY_DISTRIBUTION_GROUP',
  /** 403 - a block stands between two people. Neutral: never who blocked whom. */
  USER_BLOCKED: 'USER_BLOCKED',
  /**
   * 403 - an act across the review cohort's boundary (`review-cohort.ts`, which names the value and
   * throws it as `ReviewCohortBoundaryException`, a `refusalBody`-shaped body). Neutral, like a block.
   */
  REVIEW_COHORT_BOUNDARY: REVIEW_COHORT_BOUNDARY,
  /** 403 - the caller is not a member of the conversation it addressed. */
  NOT_A_MEMBER: 'NOT_A_MEMBER',
  /** 403 - the caller may not change this group's roster. */
  MEMBERSHIP_NOT_ALLOWED: 'MEMBERSHIP_NOT_ALLOWED',
  /** 404 - an invitation link that never existed, expired or was revoked. */
  INVITE_INVALID: 'INVITE_INVALID',
  /** 400 - an invitation can only be minted for a group chat, not a 1-to-1. */
  INVITE_NOT_A_GROUP: 'INVITE_NOT_A_GROUP',
  /** 400 - the joiner has no usable device to receive the Welcome on. */
  NO_ACTIVE_DEVICE: 'NO_ACTIVE_DEVICE',
  /** 403 - the current PIN typed for a PIN change does not match. */
  PIN_INCORRECT: 'PIN_INCORRECT',
  /** 400 - a PIN change for an account that never registered one. */
  PIN_NOT_SET: 'PIN_NOT_SET',
  /** 403 - calls are closed on this estate (`platform_config.calls_mode = off`, the kill switch). */
  CALLS_DISABLED: 'CALLS_DISABLED',
  /** 403 - this estate allows audio calls only (`calls_mode = audio`) and the ring asked for video. */
  CALLS_VIDEO_DISABLED: 'CALLS_VIDEO_DISABLED',
  /** 403 - group calls are closed on this estate (no longer raised: the switch was removed 2026-12-27, kept for old clients). */
  GROUP_CALLS_DISABLED: 'GROUP_CALLS_DISABLED',
  /**
   * A group call asked of by a client that did not declare it speaks the mesh
   * (`groupCallVersion`): an old build, which would join as a 1:1 call and break the others' legs.
   */
  GROUP_CALL_CLIENT_TOO_OLD: 'GROUP_CALL_CLIENT_TOO_OLD',
  /**
   * 503 or 502 - the relay `call_relay` names cannot carry this group call: a `cloudflare` relay on
   * a server without the Realtime app's pair (503, `reason: 'unconfigured'`), or Cloudflare refused
   * or did not answer the proxied request (502, `reason: 'upstream'`). Never answered by carrying
   * the call on the mesh instead (WP-GC3).
   */
  GROUP_CALL_RELAY_UNAVAILABLE: 'GROUP_CALL_RELAY_UNAVAILABLE',
  /**
   * 409 - every seat of a relayed group call is taken (`RELAY_SEATS`), told by the Cloudflare
   * proxy when a session claims one: the HTTP twin of call-service's `Refused { room-full }`.
   */
  GROUP_CALL_ROOM_FULL: 'GROUP_CALL_ROOM_FULL',
  /** 429 - a per-user rate limit (`UserThrottlerGuard`); `retryAfterMs` says how long to wait. */
  RATE_LIMITED: 'RATE_LIMITED',
  /**
   * 409 - a commit that writes a seat was refused whole because an eviction in the group overtook
   * the seat claim it was checked against (`utils/seat-eviction.ts`). Nothing advanced; rebuild the
   * commit and submit it again now.
   */
  SEAT_CLAIM_OVERTAKEN: 'SEAT_CLAIM_OVERTAKEN',
  /**
   * 403 - a Welcome addressed to a person the conversation's roster does not name (`POST mls/welcome`).
   * Terminal for that Welcome: re-sending it changes nothing, and the Add that could make its target
   * a member is a new commit with a Welcome of its own.
   */
  WELCOME_TARGET_NOT_MEMBER: 'WELCOME_TARGET_NOT_MEMBER',
  /**
   * 409 - `POST mls/groups/:groupId/members` named a person no accepted commit admitted: absent from
   * the roster, or still awaiting a member's admission. The route enrols nobody (the accepted commit
   * is the one writer of a new person); a Decline or a departure came before the Add, or no Add
   * landed. Terminal for that call: the person needs a new Add, and the Welcome is withheld.
   */
  MEMBER_NOT_ADMITTED: 'MEMBER_NOT_ADMITTED',
  /**
   * 404 - a Welcome addressed to a device no key package names: never registered, or deleted since
   * (an owner's revocation purges it) (`POST mls/welcome`). Terminal for that Welcome: the device
   * is gone, and re-sending the same bytes cannot make it exist.
   */
  WELCOME_TARGET_UNKNOWN: 'WELCOME_TARGET_UNKNOWN',
  /**
   * 403 - "Mes notes" (`dm_groups.kind = 'self'`, migration 056) is one account's conversation with
   * itself: no other person is admitted into it, and no call is placed in it. Terminal: there is
   * nobody to add and nobody to ring.
   */
  SELF_CONVERSATION: 'SELF_CONVERSATION',
  /**
   * 409 - `POST mls/groups` with `kind: 'self'` while the account already holds a live notes
   * conversation (the unique partial index of migration 056). Nothing was written; the body names the
   * live one (`groupId`, never null) and `otherHolders`, how many OTHER devices of the account hold it.
   * The client decides from those facts: open it when it holds that group itself, wait for the
   * own-device Welcome when another device holds it, else create again with `replaceUnheld`.
   */
  SELF_CONVERSATION_EXISTS: 'SELF_CONVERSATION_EXISTS',
  /**
   * 409 - `POST mls/groups` for a 1:1 the caller ALREADY created with the same peer and that is still
   * live (`utils/direct-pair.ts`). Nothing was written; the body names the live group (`groupId`) so
   * the client opens it instead of minting a second conversation with the same person.
   */
  DIRECT_CONVERSATION_EXISTS: 'DIRECT_CONVERSATION_EXISTS',
  /**
   * 403 - a device whose build does not state the "Mes notes" capability
   * (`key_package."selfConversationVersion"`) would enter a self group: an Admit, a Welcome, an
   * external join or a welcome request. `deviceIds` names them. Such a build reads the group as an
   * ordinary one it may delete (`utils/self-conversation.ts`).
   */
  SELF_CONVERSATION_DEVICE_UNAWARE: 'SELF_CONVERSATION_DEVICE_UNAWARE',
  /**
   * 403 - `DELETE mls/groups/:id` of a self group by a request that does not say it knows the kind
   * (`?kind=self`): every build before "Mes notes". Nothing was deleted.
   */
  SELF_CONVERSATION_KIND_UNSTATED: 'SELF_CONVERSATION_KIND_UNSTATED',
  /**
   * 409 - a device's demotion of its own `active` seat (`POST mls/invitations/status`, `pending`,
   * with the `seatStamp` its ask was answered with) found the seat WRITTEN since that answer: a join
   * reported, a re-admission. Nothing was demoted - the seat may be a healthy join the demotion would
   * have handed to a member's re-Add. Terminal for that stamp; the device's next ask reads the seat
   * again.
   */
  SEAT_CHANGED: 'SEAT_CHANGED',
  /**
   * 409 - a device purge (a device delete, a visitor's device retirement, a PIN reset) met a seat
   * admitted into one of the device's groups while it ran, and that group's seat lock was held:
   * the purge does not wait for it (`MessagingService.purgeDeviceRows` says why), so it rolled back
   * whole. Nothing was done; the same call again is the cure.
   */
  DEVICE_PURGE_CONTENDED: 'DEVICE_PURGE_CONTENDED',
  /**
   * 400 - `POST mls/groups` stated a `name` for a group or a self conversation (sealed names,
   * slice C): the server knows no group's name, the members carry it in their own frames. Nothing
   * was written. Only a DM keeps its canonical `self::peer` key there. No build above the floor
   * (`1.8.6`) sends one, so a refusal is a bug of ours or a forged call.
   */
  GROUP_NAME_REFUSED: 'GROUP_NAME_REFUSED',
  /**
   * 403 - an EXTERNAL commit into a group conversation by a user whose seat the stored base holds no
   * leaf of: an entry no member made, refused by the commit gate when `admission_gate_mode` is
   * `refuse` (slice 5 of the admission fix-forward). Nothing advanced and nothing was written. An
   * honest client reads it as "ask a member" (`no_leaf_of_user`) and never builds the commit again.
   */
  EXTERNAL_ENTRY_NOT_ADMITTED: 'EXTERNAL_ENTRY_NOT_ADMITTED',
  /**
   * 503 - the commit gate could not read the stored base it judges an external commit on (a failed
   * read inside the advance's transaction, which aborts it). Nothing advanced or was written; the
   * same commit submitted again is the cure.
   */
  ADMISSION_UNREADABLE: 'ADMISSION_UNREADABLE',
} as const;

/** A stable refusal code of this service. */
export type RefusalCodeName = (typeof RefusalCode)[keyof typeof RefusalCode];

/**
 * The body of a coded refusal: `{ code, message, ...extra }`, which Nest serialises as the response
 * body itself. `message` stays the dev-facing English a pre-code client already read.
 */
export function refusalBody(
  code: RefusalCodeName,
  message: string,
  extra: Record<string, unknown> = {}
): { code: RefusalCodeName; message: string } & Record<string, unknown> {
  return { code, message, ...extra };
}
