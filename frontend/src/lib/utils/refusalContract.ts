// THE CONTRACT'S CODE NAMES ALONE, with no Paraglide import: `refusalCodes.ts` words them through the
// message catalogue (thousands of generated modules) and `apiJson.ts` only needs to know whether a
// code is the contract's, so everything the early chunks read (`swallowed.ts` ->
// `apiRefusalError.ts` -> `apiJson.ts`) lives here. `swallowed.importClosure.test.ts` keeps it so.

/**
 * The code of an act across the review cohort's boundary (the store reviewers' accounts and the
 * members never meet): worded neutrally, like a block, and typed like one where a flow answers it
 * (`ReviewCohortBoundaryError`, `describeCallFailure`).
 */
export const REVIEW_COHORT_BOUNDARY_CODE = 'REVIEW_COHORT_BOUNDARY';

/**
 * The code BOTH services give a refusal caused by the owner's revocation of the calling device: the
 * delivery service on a device-creating call, core-service on a refresh whose session the revocation
 * ended. ONE name for the fact, read from here by every client reader.
 */
export const DEVICE_REVOKED_BY_OWNER = 'DEVICE_REVOKED_BY_OWNER';

/** The device and account an owner's revocation names (`userId`, `deviceId` of the refusal body). */
export interface RevokedDeviceIdentity {
  userId: string;
  deviceId: string;
}

/**
 * The revoked device a refresh refusal names, or `null` when the body is not that refusal or does
 * not name both - read as an ordinary dead session then, never as a revocation of THIS device.
 *
 * @param body The parsed refusal body (`unknown`: anything an answer can carry).
 */
export function revokedDeviceOfRefusal(body: unknown): RevokedDeviceIdentity | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (b.code !== DEVICE_REVOKED_BY_OWNER) return null;
  if (typeof b.userId !== 'string' || !b.userId) return null;
  if (typeof b.deviceId !== 'string' || !b.deviceId) return null;
  return { userId: b.userId, deviceId: b.deviceId };
}

/**
 * Codes a server registry carries that are NEVER shown to a member as a sentence, because a typed
 * flow answers them: a revoked id is re-enrolled under a fresh one, a full device list is a typed
 * `DeviceLimitReachedError`, a key package the client minted wrong is a bug of ours, a
 * key-distribution group is never joined by a screen, and a rate-limited commit pauses a sweep. Declared so the drift test can tell "not
 * worded on purpose" from "forgotten".
 */
export const TYPED_ELSEWHERE_CODES: readonly string[] = [
  // The daily cap of mail sender lookups: held for the page by `mailSenderFaces.svelte.ts`, whose
  // faces keep their initials - never shown to anyone.
  'MAIL_SENDERS_DAILY_CAP',
  // The notepad's retirement into "Mes notes": read by its mover as answers (`notepadMigration.ts`),
  // never shown to anyone.
  'NOTEPAD_MOVED',
  'NOTEPAD_CHANGED',
  'DEVICE_REVOKED',
  // An owner's revocation is a typed `DeviceRevokedByOwnerError` (delivery service) or
  // `SessionEndedByDeviceRevocationError` (a refused refresh), answered by signing out and wiping.
  DEVICE_REVOKED_BY_OWNER,
  'DEVICE_LIMIT_REACHED',
  'KEY_PACKAGE_IDENTITY_INVALID',
  'KEY_DISTRIBUTION_GROUP',
  // A commit refused by the per-user rate limit is a typed `CommitRefusedError('rate_limited')`
  // carrying the wait, and the recovery sweeps pause on it; no screen words it.
  'RATE_LIMITED',
  // A key-group commit whose seat claim an unrelated eviction overtook is a typed
  // `CommitRefusedError('seat_claim_overtaken')`, and the committer retries it at once.
  'SEAT_CLAIM_OVERTAKEN',
  // A Welcome whose target the roster does not name is a typed `WelcomeTargetNotMemberError`, and
  // the settlement that sent it stops owing it; no screen words it.
  'WELCOME_TARGET_NOT_MEMBER',
  // A member-add call naming a person no accepted commit admitted is a typed
  // `MemberNotAdmittedError`: the invite withholds the Welcome and reports the person not added.
  'MEMBER_NOT_ADMITTED',
  // A Welcome to a device no key package names (revoked, or never registered) is terminal for that
  // Welcome; the sender's own commit answer already said the device was not admitted.
  'WELCOME_TARGET_UNKNOWN',
  // "Mes notes" admits nobody else and places no call; no screen offers either act, so a refusal is
  // a bug of ours and is logged, never worded.
  'SELF_CONVERSATION',
  // A notes conversation created while one is already live is a typed
  // `SelfConversationExistsError` carrying the live group's id: this device waits for its Welcome.
  'SELF_CONVERSATION_EXISTS',
  // A 1:1 created while the caller's live one with that peer exists is a typed
  // `DirectConversationExistsError` carrying that group's id: the creation re-reads the server's
  // groups and opens it instead of minting a second one.
  'DIRECT_CONVERSATION_EXISTS',
  // Server guards for builds that predate "Mes notes" (a device that does not state the capability,
  // a delete that does not state the kind). This build states both, so a refusal is a bug of ours
  // and is logged, never worded.
  'SELF_CONVERSATION_DEVICE_UNAWARE',
  'SELF_CONVERSATION_KIND_UNSTATED',
  // A device's demotion of its own seat at a stamp the seat has since left (a join reported in
  // between) - read by `answeredBySeat` (`recovery.ts`), which asks again on its cadence; never worded.
  'SEAT_CHANGED',
  // A device purge that met a concurrent seat change rolled back whole, nothing done: the device
  // panel keeps the row listed for the user's retry, a PIN reset reads the 4xx as a refusal and
  // rolls its stage back, the visitor-end outbox retries; no screen words it.
  'DEVICE_PURGE_CONTENDED',
  // A group creation stating a name (sealed names, slice C): this build never sends one
  // (`createRemoteGroup(null, true)`), so a refusal is a bug of ours and is logged, never worded.
  'GROUP_NAME_REFUSED',
  // An external commit refused by the commit gate for an entry no member made is a typed outcome of
  // the join (`no_leaf_of_user`, BaseMlsService.externalJoin), answered by asking a member; no screen
  // words it.
  'EXTERNAL_ENTRY_NOT_ADMITTED',
  // The commit gate's 503 when it could not read the base it judges an external commit on: a typed
  // outcome of the join (`refused`, `admission_unreadable`), not retried by the join itself: `requestReAdd`
  // (recovery.ts), re-invoked by the sync watchdog about once a minute per group, is the retry; no screen words it.
  'ADMISSION_UNREADABLE',
];

/**
 * Every code a screen words, in the order of its wording table (`REFUSAL_WORDING`, `refusalCodes.ts`),
 * whose type is keyed by this tuple so a code worded without being named here (or the reverse) does
 * not compile.
 */
export const WORDED_REFUSAL_CODES = [
  'NOT_A_MEMBER',
  'MEMBERSHIP_NOT_ALLOWED',
  'USER_BLOCKED',
  REVIEW_COHORT_BOUNDARY_CODE,
  'INVITE_INVALID',
  'INVITE_NOT_A_GROUP',
  'NO_ACTIVE_DEVICE',
  'PIN_INCORRECT',
  'PIN_NOT_SET',
  'BLOCK_SELF',
  'BLOCK_TARGET_NOT_FOUND',
  'BLOCK_LIMIT_REACHED',
  'NOT_BLOCKED',
  'ADMIN_SELF_DEMOTE',
  'ADMIN_SELF_CHANGE',
  'SUSPENSION_SELF',
  'SUSPENSION_OF_ADMIN',
  'SESSIONS_END_OF_ADMIN',
  'ACCOUNT_NOT_SUSPENDED',
  'ADMIN_OF_SUSPENDED',
  'USER_SEARCH_FILTER_REQUIRED',
  'USER_SEARCH_TOO_LONG',
  'CALLS_DISABLED',
  'CALLS_VIDEO_DISABLED',
  'GROUP_CALLS_DISABLED',
  'GROUP_CALL_CLIENT_TOO_OLD',
  'GROUP_CALL_RELAY_UNAVAILABLE',
  'GROUP_CALL_ROOM_FULL',
] as const;

/** A code {@link WORDED_REFUSAL_CODES} names. */
export type WordedRefusalCode = (typeof WORDED_REFUSAL_CODES)[number];

/** Every code of the shared contract: worded here, or answered by a typed flow. */
const CONTRACT_REFUSAL_CODES: ReadonlySet<string> = new Set([
  ...WORDED_REFUSAL_CODES,
  ...TYPED_ELSEWHERE_CODES,
]);

/**
 * Whether `code` is a refusal code of the shared server contract (worded or typed elsewhere). The
 * drift test keeps this set equal to the server registries, so a body carrying one of these was
 * written by our own services (`refusalBody`), never by an edge, a CDN or a portal - which is what
 * `refusalOrigin` (`apiJson.ts`) needs to believe a coded refusal that lacks Nest's envelope.
 *
 * @param code Any value read off a refusal body.
 */
export function isContractRefusalCode(code: unknown): boolean {
  return typeof code === 'string' && CONTRACT_REFUSAL_CODES.has(code);
}
