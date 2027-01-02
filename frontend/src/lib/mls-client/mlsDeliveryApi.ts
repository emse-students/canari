import type { SkippedDevice } from './skippedKeyPackage';
import type { InlineWelcome } from './commitSubmission';
import {
  assertOkMlsDeliveryResponse,
  deliveryKeepalivePost,
  type DeliveryRefusal,
} from './mlsDeliveryHttp';
import {
  fetchJsonUnderProgressDeadline,
  StalledRequestError,
  type ProgressDeadlineResult,
} from './progressDeadline';
import { ackMessagesWithRetry } from './ackRetry';
import { ADDRESSED_HISTORY_CAPABILITY, DELIVERY, type FrameDelivery } from './frameDelivery';
import type {
  DeviceMembershipRow,
  DismissedGroupsRead,
  EndedGroupsRead,
  DistributionSeat,
  GroupMeta,
  InvitationReportOutcome,
  UserGroupRow,
} from './IMlsService';
import { parseSeat } from '$lib/utils/chat/noHolderFacts';
import type { DatedKeyPackage } from './keyPackages';
import type {
  DeviceKeyPackageAnswer,
  DeviceSignatureKeys,
  UserDeviceEntry,
} from './deviceKeyPackage';
import { toBase64, fromBase64 } from '$lib/utils/hex';
import { boundedReads, createTrackedFetch } from '$lib/utils/trackedFetchCore';
import type { RoutedInit } from '$lib/utils/fetchRouting';
import { sanitizeForLog } from '$lib/utils/logSanitize';
import { routineFailure, swallowed } from '$lib/utils/swallowed';
import { readJsonBody } from '$lib/utils/readJsonBody';
import {
  isTransportFailure,
  TransportFailureError,
  transportFailureEvidence,
} from '$lib/utils/transportFailure';
import {
  guardFetchAcrossSuspension,
  isSuspendedFailure,
  markDeadlineIfSuspended,
  suspensionStamp,
} from '$lib/utils/suspensionEpoch';
import type { MlsServiceEnvironment } from './mlsServiceEnvironment';
import { ApiRefusalError, responseOrigin, type ResponseOrigin } from '$lib/utils/apiRefusal';
import { refusingSuspension } from '$lib/utils/suspensionRefusal';
import { noteServerTime } from '$lib/utils/chat/serverClock';
import {
  assertAnsweredByApi,
  isAwaitingAdmissionBody,
  NotFromApiError,
  UnexpectedApiShapeError,
  readApiJson,
  refusalOrigin,
} from '$lib/utils/apiJson';
import { refusalFromResponse } from '$lib/utils/apiRefusalError';
import { readServerInstant, type ServerInstant } from './serverInstant';
import { canonicalIdentity } from './leafIdentity';
import { packWhenOverBudget } from '$lib/utils/jsonLeafBudget';
import { RefusedRenewedToken, renewingOn401, resendAfter401 } from '$lib/utils/renewOn401';
import {
  RefreshFailedError,
  SessionEndedByDeviceRevocationError,
  SessionExpiredError,
} from '$lib/stores/auth';
import { DEVICE_REVOKED_BY_OWNER, REVIEW_COHORT_BOUNDARY_CODE } from '$lib/utils/refusalCodes';
import { isUnavailableStatus } from '$lib/utils/unavailableAnswer';
import { redactRequestText } from '$lib/utils/requestPath';
import { readBaseStoreAnswer, type BaseStoreAnswer } from './baseStoreAnswer';

/**
 * What the server did with a member's Decline of a person who holds no leaf
 * (`POST mls/groups/:groupId/join-requests/:userId/decline`):
 *
 * - `withdrawn`: the seat was an invitation-link ask still awaiting a member; it is gone, the ask
 *   with it.
 * - `already-admitted`: a member's Add came first - the person is in, and nothing was touched (the
 *   generic removal used to delete that admitted person's seat and leave their leaf with none).
 *   Answered for a seat that is not an ask only when the Decline carried no tree epoch.
 * - `not-awaiting`: the seat never awaited a member and the server holds no trace of an Add of
 *   theirs, and the Decline carried no tree epoch. Nothing was touched.
 * - `removed`: the seat was NOT an invitation-link ask - a person whose leaves are all gone while
 *   their seat stands - and the group was still at the tree epoch the Decline carried: the seat is
 *   removed as a removal removes it.
 * - `epoch-moved`: the same kind of seat, but a commit landed since the tree epoch the Decline
 *   carried, so its reading no longer proves the person holds no leaf. Nothing was touched.
 * - `gone`: no seat - answered or expired before.
 */
const JOIN_DECLINE_OUTCOMES = [
  'withdrawn',
  'already-admitted',
  'not-awaiting',
  'removed',
  'epoch-moved',
  'gone',
] as const;
export type JoinDeclineOutcome = (typeof JOIN_DECLINE_OUTCOMES)[number];

/**
 * A device still to be Added into a group this device is a member of
 * (`GET mls/invitations/pending/:userId/:deviceId`).
 */
export type PendingInvitationRow = {
  id: string;
  userId: string;
  deviceId: string;
  groupId: string;
  status: string;
  /**
   * The person's seat is an invitation link's ask no member has answered: the one row a member is
   * asked about ("X asks to join"). Absent from a server older than the field.
   */
  awaitingAdmission?: boolean;
  /**
   * The ask's IDENTITY, the id of the seat its link wrote, set while `awaitingAdmission` is: a
   * member's screen settles an ask by it, so a read made before a settlement never raises the settled
   * ask again (`joinRequests.svelte.ts`). A new ask of the same person is a new identity.
   */
  askId?: string | null;
};

/** One user of a group's roster (`GET mls/groups/:groupId/user-members`). */
export type GroupUserMemberRow = {
  userId: string;
  /** As {@link PendingInvitationRow.awaitingAdmission}, for the roster read. */
  awaitingAdmission?: boolean;
  /**
   * What the user's devices are in the group (`SeatDeviceState` of the delivery service): `none` is a
   * seat nobody can receive on (the panel mutes it), `joining` an Add whose Welcome is not opened yet
   * (labelled, not muted). Absent from a server older than the field: unknown, nobody is muted.
   */
  deviceState?: 'active' | 'joining' | 'none';
  /** As {@link PendingInvitationRow.askId}. */
  askId?: string | null;
};

/**
 * A group's roster as a member's invitation reads it (`GET .../user-members?withSeatGeneration=1`):
 * the rows, and the group's seat generation the server read BEFORE them - the number the invitation's
 * Add carries (`invitationSeatGeneration`), which the commit gate orders every Decline and removal
 * against. `null` from a server older than the parameter (it answers the bare rows): that server's
 * gate reads no such number, so nothing is lost by not sending one.
 */
export interface GroupRosterAtGeneration {
  members: GroupUserMemberRow[];
  seatGeneration: number | null;
}

export type MlsDeliveryFetch = typeof fetch;

/**
 * What the add-lock acquire answered (`apps/chat-delivery-service/src/utils/add-lock.ts`): taken,
 * with the token its release names; or refused, with how long the holder's lock has left. Either
 * field is absent from a server that predates it, and `retryAfterMs` also when nothing answered.
 * `answered` tells a refusal the server GAVE (the lock is held) from one that is only the lack of an
 * answer (a transport error, a non-2xx): only the first means another device is adding.
 */
export type AddLockAnswer =
  | { acquired: true; token: string | undefined }
  | { acquired: false; retryAfterMs: number | undefined; answered: boolean };

/**
 * The longest wait a refused acquire may state: the server's `ADD_LOCK_TTL_SEC` (30 s) plus 1 s.
 * A key can never have more left than its TTL, so a larger value is a defect upstream - and handed to
 * `setTimeout` unbounded, anything above 2^31-1 ms fires at once instead of late.
 */
export const ADD_LOCK_WAIT_BOUND_MS = 31_000;

/**
 * Bounds a server-stated add-lock wait to 0..{@link ADD_LOCK_WAIT_BOUND_MS}. Not a number (absent,
 * NaN, infinite) is "no stated end" (`undefined`), never a guess.
 */
export function boundAddLockWait(stated: number | undefined): number | undefined {
  if (stated === undefined || !Number.isFinite(stated)) return undefined;
  return Math.min(Math.max(stated, 0), ADD_LOCK_WAIT_BOUND_MS);
}

/**
 * How long one pending page may stay COMPLETELY SILENT before it is abandoned.
 *
 * Not a budget for the page: {@link fetchJsonUnderProgressDeadline} re-arms it on the response head
 * and on every body chunk, so a slow transfer never trips it and the number does not have to cover
 * "the biggest page on the slowest link" - a product nobody can bound. What it has to exceed is the
 * longest stretch the design permits with nothing on the wire, and there is exactly one: the server
 * assembling a page, which it bounds at `PENDING_PAGE_MAX_BYTES` (1 MB) reading
 * `PENDING_FETCH_CHUNK_ROWS` (50) rows at a time. Ten seconds of total silence against that is
 * already pathological, which is the point - it is a hang-guard and nothing else decides how big a
 * page may be.
 */
const PENDING_PAGE_STALL_MS = 10_000;

/**
 * How many times in a row a pending page whose response head never came is asked again at the SAME
 * size. A silent head is a link problem, not a size one, so it never halves; the count is what makes
 * the retry end.
 */
const HEAD_SILENT_RETRIES = 2;

/** The pull's query parameter for the keyset form, and the value of a first page's (server: `pull-cursor.ts`). */
const PULL_CURSOR_PARAM = 'cursor';
const PULL_CURSOR_START = 'start';
/** Response headers of a page: the token to resume after it, and the end-of-queue marker. */
const PULL_CURSOR_HEADER = 'X-Pull-Cursor';
const PULL_END_HEADER = 'X-Pull-End';

/**
 * The largest number of groups `POST /api/mls/history/batch` will accept in one request.
 *
 * This MIRRORS `HISTORY_BATCH_MAX_GROUPS` in chat-delivery-service's `messaging.service.ts`, whose
 * spec pins the value and names this constant: a client must not learn a limit by being refused,
 * and this one is not negotiated anywhere on the wire. Lowering the server's cap without lowering
 * this one puts every catch-up back to one request per conversation.
 */
export const HISTORY_BATCH_MAX_GROUPS = 50;

/**
 * The largest number of groups `POST /api/mls/group-rosters` answers in one request.
 *
 * MIRRORS `GROUP_ROSTERS_MAX_GROUPS` in chat-delivery-service's `members.controller.ts`, for the
 * reason {@link HISTORY_BATCH_MAX_GROUPS} gives: a client must not learn a limit by being refused.
 */
export const GROUP_ROSTERS_MAX_GROUPS = 200;

/**
 * MIRRORS `GROUP_ROWS_MAX_GROUPS` in chat-delivery-service's `groups.controller.ts`: the most group
 * rows one `POST /api/mls/group-rows` may ask for. A request over it is refused whole.
 */
export const GROUP_ROWS_MAX_GROUPS = 100;

/**
 * The most leaf identities this client puts in one `POST /api/mls/groups/:groupId/revoked-leaves`.
 * Chat-delivery-service accepts 1000 (`REVOKED_LEAVES_MAX_IDENTITIES` in `members.controller.ts`), but
 * the edge WAF refuses a JSON body of more than 1000 leaf values (`jsonLeafBudget.ts`), and the body
 * is these identities plus its wrapper - so the client chunks lower, below both, and never learns a
 * limit by being refused.
 */
export const REVOKED_LEAVES_MAX_IDENTITIES = 500;

/** What one {@link MlsDeliveryApi.fetchGroupRosters} read answered. */
export interface GroupRosterBatch {
  /** Roster user ids by group, for every group the server answered. */
  rosters: Map<string, string[]>;
  /** Groups the server refused because the caller is not in them (the single read's 403). */
  refused: Set<string>;
  /**
   * The `userId:deviceId` of every REVOKED device of an answered group's roster, by group - the
   * allowlist `removeStrayLeaves` collects revoked leaves from. Absent for a group with none, and
   * empty against a server that predates the field: nothing known revoked is nothing removed.
   */
  revoked: Map<string, string[]>;
  /**
   * The people of an answered group's roster whose seat still AWAITS a member's admission, by group:
   * a leaf of theirs is one no accepted commit admitted (the commit that admits a person lifts the
   * flag in the transaction that accepts it), so `removeStrayLeaves` reads them as off the roster.
   * Absent for a group with none, and empty against a server that predates the field.
   */
  awaiting: Map<string, string[]>;
  /**
   * The people of an answered group who LEFT BY THEMSELVES since this account joined it, by group
   * ({@link GroupDeparture}) - what the "X left" line is drawn from when the signed notice was lost.
   * Absent for a group with none, and empty against a server that predates the field.
   */
  departed: Map<string, GroupDeparture[]>;
}

/** One self-leave the delivery service recorded (`GroupDeparture`, RM-8). */
export interface GroupDeparture {
  userId: string;
  /** The message id of the leaver's `memberLeft` notice: the row id the line is drawn under. */
  noticeId: string;
  /** When the server recorded it (ms since the epoch). */
  leftAt: number;
}

/**
 * What sending one application frame produced: the sealed ciphertext, and the server's receive time
 * for it - the `serverTimestamp` the sender's own copy is stored with, since a sender never receives
 * its frame back. `null` when the server's answer carried none (a server predating the field).
 */
export interface SentFrame extends AuthoredFrame {
  receivedAt: number | null;
}

/**
 * One application frame as the platform engine sealed it: the ciphertext, and the encoded author
 * proof mls-core appended inside it (`$lib/crypto/messageAuthorship`) - which the sender keeps on its
 * own copy, so its history bundles carry the same proof its peers received.
 */
export interface AuthoredFrame {
  sealed: Uint8Array;
  authorProof: Uint8Array;
}

/**
 * One window, in SERVER milliseconds, during which a person was not a member of a group;
 * `until: null` means still out. Mirrors `ExclusionWindow` in chat-delivery-service's
 * `utils/group-membership.ts`.
 */
export interface ExclusionWindow {
  from: number;
  until: number | null;
}

/**
 * What `GET /api/mls/groups/:groupId/exclusions` answered: the windows of every CURRENT member that
 * has one, keyed by LOWER-CASED user id. A member absent from the map has no window.
 */
export type GroupExclusions = ReadonlyMap<string, readonly ExclusionWindow[]>;

/**
 * What a revocation check came to: the server's `revoked` / `not-revoked`, or `not-asked` when the
 * session had already ended, so no request left and nothing was learned either way. A caller that
 * logs a DISAGREEMENT with a frame must not log it for `not-asked`.
 */
export type RevocationVerdict = 'revoked' | 'not-revoked' | 'not-asked';

/** The answer did not have the shape the exclusions route promises - typed, so no caller reads a message. */
export class MalformedExclusionsError extends Error {
  constructor(detail: string) {
    super(`malformed exclusions answer: ${detail}`);
    this.name = 'MalformedExclusionsError';
  }
}

/**
 * The delivery service refused to ADDRESS a history answer on a conversation to the named devices:
 * not every live session of theirs declared that it refuses an addressed frame that is not a
 * solicited history answer (`400 { error: 'addressed_unsupported' }`, step A rule 6). Typed so the
 * answerer answers nobody - an older device is served by an older peer, never by a broadcast here.
 */
export class AddressedUnsupportedError extends Error {
  constructor(
    readonly groupId: string,
    readonly devices: readonly string[]
  ) {
    super(
      `the addressed device(s) cannot receive an addressed answer in ${groupId.slice(0, 8)}: ${devices.join(',')}`
    );
    this.name = 'AddressedUnsupportedError';
  }
}

/**
 * Whether the device a Welcome was just delivered to can be ADDRESSED a history answer, as the
 * delivery service read it when it answered `POST /api/mls/welcome`: `addressable`, `offline` (no
 * presence key) or `undeclared` (online, with a live session that did not declare
 * `addressed-history-1`). The two refusals are the ones `addressed_unsupported` would name at the
 * send - read once, by the server's own script, so the inviter's join push does not make a request
 * the server would refuse (docs/wiki/protocols/history-answer-addressing.md, rule 3).
 */
export type WelcomeAddressability = 'addressable' | 'offline' | 'undeclared';

/**
 * Reads `addressability` out of a Welcome's answer. `null` when the answer carries none - a delivery
 * service that predates the field, or one that could not read it (said at error on the server) - or
 * an unknown value, which a caller must treat as "not said", never as a verdict. An unknown value is
 * a contract this client does not know, said at error HERE, where it is met.
 */
function parseWelcomeAddressability(raw: unknown, where: string): WelcomeAddressability | null {
  if (raw === null || typeof raw !== 'object') {
    console.error(
      `[DELIVERY] ${where}: the Welcome's answer is not an object - addressability not said`
    );
    return null;
  }
  const value = (raw as { addressability?: unknown }).addressability;
  if (value === undefined) return null;
  if (value === 'addressable' || value === 'offline' || value === 'undeclared') return value;
  console.error(
    `[DELIVERY] ${where}: the Welcome's answer carries an unknown addressability ${JSON.stringify(value).slice(0, 40)} - read as not said`
  );
  return null;
}

/**
 * Parses the body of `GET /api/mls/groups/:groupId/exclusions`.
 *
 * Strict on purpose: a window that cannot be read is a window that would not be withheld, so a
 * malformed answer throws rather than being read as "nobody was ever out".
 */
export function parseGroupExclusions(raw: unknown): GroupExclusions {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MalformedExclusionsError('not an object');
  }
  const out = new Map<string, ExclusionWindow[]>();
  for (const [userId, windows] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(windows)) throw new MalformedExclusionsError(`windows of ${userId}`);
    out.set(
      userId.toLowerCase(),
      windows.map((w) => {
        const from = (w as { from?: unknown })?.from;
        const until = (w as { until?: unknown })?.until;
        if (typeof from !== 'number' || !Number.isFinite(from)) {
          throw new MalformedExclusionsError(`window start of ${userId}`);
        }
        if (until !== null && (typeof until !== 'number' || !Number.isFinite(until))) {
          throw new MalformedExclusionsError(`window end of ${userId}`);
        }
        return { from, until };
      })
    );
  }
  return out;
}

/**
 * The delivery service refused this device id because ITS OWN INSTALL RETIRED IT (`DEVICE_REVOKED`
 * with `reason: 'retired'`): an identity rotation abandoned the id, and a later holder of it - a
 * reinstall that restored the old id - may only go on as a new device. Typed rather than
 * message-matched, because the only cure is structural - enrol under a fresh device id
 * ({@link BaseMlsService.rotateDeviceIdentity}), never a retry of the same call.
 */
export class DeviceRevokedError extends Error {
  constructor(readonly deviceId: string) {
    super(`Device ${deviceId} is revoked server-side`);
    this.name = 'DeviceRevokedError';
  }
}

/**
 * The delivery service refused this device id because ITS OWNER REVOKED IT
 * (`DEVICE_REVOKED_BY_OWNER`) - or because the refusal did not say it was retired, which is read the
 * same way (see {@link classifyRevokedDeviceRefusal}). There is no cure ON this device: it must never
 * enrol again under any id; it signs out and returns to a fresh install (`wipeRevokedDevice`).
 */
export class DeviceRevokedByOwnerError extends Error {
  constructor(readonly deviceId: string) {
    super(`Device ${deviceId} was revoked by its owner`);
    this.name = 'DeviceRevokedByOwnerError';
  }
}

/**
 * Types a device-creating call's 403 by WHO banned the id, from the body's `code` and `reason` -
 * never from its prose. `null` when the response is not such a refusal.
 *
 * ONLY AN EXPLICIT `reason: 'retired'` IS A LICENCE TO RE-ENROL. `DEVICE_REVOKED` without it (no
 * reason, or one this client does not know) is read as the owner's revocation, the reading that wipes
 * this device rather than letting a possibly-disowned one back in - and it is said at `error`,
 * because it costs the user a sign-out (`docs/wiki/legacy-compatibility.md`).
 */
async function classifyRevokedDeviceRefusal(
  response: Response,
  deviceId: string
): Promise<DeviceRevokedError | DeviceRevokedByOwnerError | null> {
  if (response.status !== 403) return null;
  const body = await readJsonBody<{ code?: unknown; reason?: unknown }>(
    response.clone(),
    '[deviceBinding]'
  );
  if (body?.code === DEVICE_REVOKED_BY_OWNER) return new DeviceRevokedByOwnerError(deviceId);
  if (body?.code !== 'DEVICE_REVOKED') return null;
  if (body.reason === 'retired') return new DeviceRevokedError(deviceId);
  console.error(
    `[MLS] the server refused device ${sanitizeForLog(deviceId)} as revoked without reason 'retired' (reason=${sanitizeForLog(String(body.reason))}) - read as revoked by its owner: no re-enrolment, the device signs out and is wiped`
  );
  return new DeviceRevokedByOwnerError(deviceId);
}

/**
 * The account already spends every device slot the server allows, so this device cannot enrol.
 *
 * TERMINAL, AND THAT IS THE WHOLE REASON IT IS A TYPE. Every other failure of a KeyPackage
 * publication is worth retrying on the next connection; this one is not - no reconnection, no backoff
 * and no amount of waiting changes an account's device count. The only cure is a human deleting a
 * device, so a client that retries silently leaves a device holding a session, no KeyPackage, and a
 * sidebar of conversations that can never become ready (`[MEMBERSHIP_ACTIVE] reason=no_key_package`
 * on the server, for every group).
 *
 * Typed rather than message-matched, like {@link DeviceRevokedError}: the discriminator is the
 * `DEVICE_LIMIT_REACHED` code the server puts in the body, never the sentence beside it.
 */
export class DeviceLimitReachedError extends Error {
  constructor(readonly max: number | null) {
    super(
      max === null
        ? 'The account has no free device slot'
        : `The account already uses all ${max} device slots`
    );
    this.name = 'DeviceLimitReachedError';
  }
}

/**
 * The delivery service refused a read of a group's member list because this caller is not in it.
 *
 * `GET /api/mls/groups/:id/members` is members-only by design (audit S5: the device list leaks
 * social graph and device topology), so for the ONE case where the honest answer is "you are not a
 * member" the call is CERTAIN to be refused. That makes the 403 an ANSWER, not a failure - and the
 * distinction has to survive the throw, because the caller that asks this question retires a
 * conversation on "no" and must keep operating on "could not tell".
 *
 * Typed rather than message-matched, for the same reason as {@link DeviceRevokedError}: a
 * distinction carried in prose is one exactly one call site will make.
 */
export class NotAGroupMemberError extends Error {
  /**
   * The code this answer keeps across the MLS worker port, where the class does not (`typedRefusalOf`):
   * a caller on the page matches it with `isNotAGroupMember`, whichever side the client runs on.
   */
  readonly portCode = 'not-a-group-member' as const;

  constructor(readonly groupId: string) {
    super(`Caller is not a member of group ${groupId}`);
    this.name = 'NotAGroupMemberError';
  }
}

/**
 * The delivery service ANSWERED 409 `awaiting_admission`: this account holds a seat in `groupId`
 * that an invitation link wrote and no member has admitted yet - a pending member who WAITS, never
 * {@link NotAGroupMemberError}'s "not a member", on which a caller retires the conversation.
 *
 * Every membership-gated read refuses such a seat this way (`callerSeatStanding` on the server,
 * review of #2358). Typed at the throw so a caller reads `instanceof` rather than a status beside a
 * body field; an {@link ApiRefusalError} still, so a reader of the status alone keeps working.
 */
export class AwaitingAdmissionError extends ApiRefusalError {
  constructor(readonly groupId: string) {
    super(
      409,
      'awaiting_admission',
      `group ${groupId}: this account's seat awaits a member's admission (409 awaiting_admission)`
    );
    this.name = 'AwaitingAdmissionError';
  }
}

/**
 * {@link AwaitingAdmissionError} when `res` is the server's 409 `awaiting_admission`, else null. The
 * body is read from a CLONE, so a caller that classifies the response further is not starved; a 409
 * with any other body (another conflict) is not this answer.
 */
async function awaitingAdmissionFrom(
  res: Response,
  groupId: string
): Promise<AwaitingAdmissionError | null> {
  if (res.status !== 409) return null;
  try {
    const body: unknown = await res.clone().json();
    if (isAwaitingAdmissionBody(res.status, body)) return new AwaitingAdmissionError(groupId);
  } catch {
    // Not JSON: an edge page, not the delivery service's answer - the caller's own branch reads it.
    console.debug(
      `[AWAITING_ADMISSION] group ${groupId}: a 409 whose body is not JSON - not this answer`
    );
  }
  return null;
}

/**
 * The delivery service could not be ASKED: `fetch` itself rejected (no route, DNS, a reset
 * connection - on Tauri `plugin-http` rejects with the reqwest sentence, `error sending request
 * for url ...`, as a bare string). A status code is an answer; this is the absence of one, so
 * nothing was decided and the frame most probably never arrived.
 *
 * CLASSIFIED AT THE THROW so a caller reads `instanceof` and never the sentence - the sentence is
 * what reached the log as "unclassified" on the Mi 9T (2026-10-06). The raw rejection is kept in
 * `cause` for the log. A cancelled request (`AbortError`) is NOT this: somebody chose it.
 *
 * A {@link TransportFailureError}, so the one predicate (`isTransportFailure`) reads it without a
 * second `instanceof` beside it at every consumer.
 */
export class DeliveryUnreachableError extends TransportFailureError {
  constructor(cause: unknown) {
    super(cause, `[DELIVERY] the delivery service could not be reached: ${String(cause)}`);
    this.name = 'DeliveryUnreachableError';
  }
}

/**
 * How long one request of this device's key package round may stay unanswered before it is
 * reported as failed: {@link DeliveryDeadlineError}.
 *
 * A DEADLINE THAT TURNS A HANG INTO A TYPED ERROR, AND NOTHING ELSE. Nothing is retried, healed or
 * assumed when it fires: the round fails, tells its caller, and the join that was waiting for the
 * round refuses with a type. Without it, one request that never answers held the round - and every
 * external join queued behind it - for as long as the transport chose to hang. Generous on purpose
 * (a 50-package batch on a poor mobile link is slow, not dead): it bounds a hang, it does not time
 * a transfer.
 */
export const KEY_PACKAGE_REQUEST_DEADLINE_MS = 60_000;

/**
 * How long a WHOLE key package round (mint, checkpoint, native `invoke`, re-enrolment, every
 * request) may run before its caller stops waiting for it: {@link raceDeadline}.
 *
 * The per-request deadline bounds only HTTP. A native `invoke` cannot be aborted and a mint under
 * the MLS lock can hang, and either kept `keyPackageRoundsActive` above zero for ever: every join
 * parked and its group's flight never cleared. This bounds what the caller AWAITS, not the work:
 * see `generateKeyPackage` for what an abandoned round may still do. Above the per-request
 * deadline and above a slow PIN-unlock checkpoint (22 s measured), so it fires on a hang, never on
 * a slow round.
 */
export const KEY_PACKAGE_ROUND_DEADLINE_MS = 180_000;

/**
 * Stops WAITING for `work` after `ms`: rejects with {@link DeliveryDeadlineError} and leaves the
 * work running - it cannot be cancelled (a native `invoke`), only abandoned. No retry, no heal:
 * the caller learns the round failed, typed, and the late outcome of `work` goes to `onLate`.
 */
export function raceDeadline<T>(
  operation: string,
  work: Promise<T>,
  ms: number,
  onLate: (outcome: { ok: true } | { ok: false; error: unknown }) => void
): Promise<T> {
  const stamp = suspensionStamp();
  return new Promise<T>((resolve, reject) => {
    let abandoned = false;
    const timer = setTimeout(() => {
      abandoned = true;
      console.error(
        `[DELIVERY] ${operation} abandoned after ${ms} ms - the work may still finish in the background`
      );
      const deadline = new DeliveryDeadlineError(operation, ms);
      // A round the app's suspension cut is not a deadline of the server (`suspensionEpoch.ts`).
      markDeadlineIfSuspended(stamp, deadline);
      reject(deadline);
    }, ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        if (abandoned) onLate({ ok: true });
        else resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        if (abandoned) onLate({ ok: false, error });
        else reject(error);
      }
    );
  });
}

/**
 * The pending pull STOPPED on a page the server (or the edge in front of it) answered with a non-2xx
 * status. Typed, so a caller can never read the end of the pull as a drained mailbox: the pages
 * already handed to `onPage` stay handed on, and the rest of the backlog is still queued. Not a
 * transport failure (somebody answered) and never classified by its message.
 */
export class PendingPullIncompleteError extends Error {
  constructor(
    readonly status: number,
    readonly origin: 'gateway' | 'edge'
  ) {
    super(
      `[PENDING] the pull stopped on a ${status} from the ${origin} - the mailbox is NOT drained`
    );
    this.name = 'PendingPullIncompleteError';
  }
}

/**
 * The pending pull STOPPED because a page of ONE row did not arrive: the page-halving ladder ran out.
 * One row is the smallest question that can be asked, so this is not a page asked for too big - and
 * the mailbox is NOT drained. Typed for the same reason as {@link PendingPullIncompleteError}: the
 * caller must never read the end of the pull as an empty queue, and must never tell this end from
 * another by its message. `reason` is what the last attempt threw.
 */
export class PendingPageNeverArrivedError extends Error {
  constructor(readonly reason: unknown) {
    super(
      `[PENDING] a page of one row did not arrive (${String(reason)}) - the mailbox is NOT drained`
    );
    this.name = 'PendingPageNeverArrivedError';
  }
}

/**
 * The resend after a 401 (the page asked again with the renewed token) did not arrive. Wraps what
 * the resend threw so the pull's halving ladder can tell it from a failed RENEWAL, which is thrown as
 * itself and never halved: only a page that did not arrive is a page asked for too big.
 */
class PendingResendDidNotArrive extends Error {
  constructor(readonly reason: unknown) {
    super(`[PENDING] the resend after a 401 did not arrive: ${String(reason)}`);
    this.name = 'PendingResendDidNotArrive';
  }
}

/**
 * The device's one-time prekey count could not be read, so the round mints no one-time package:
 * - `transport`: no answer - DNS, no route, a reset socket, or a body lost on its way;
 * - `status`: the service answered a non-2xx, kept in {@link status} - a 401 whose token renewal
 *   failed included (the guard answered, the request did nothing);
 * - `malformed`: a 2xx whose body is not JSON, or has no numeric `count`.
 * A deadline is the separate {@link DeliveryDeadlineError}.
 *
 * TYPED AT THE THROW, never read back from its message. Reading any of them as `0` was a heal -
 * fifty new bundles against a count nobody gave.
 */
export class PrekeyCountUnreadableError extends Error {
  constructor(
    readonly reason: 'transport' | 'status' | 'malformed',
    readonly status: number | null = null,
    cause?: unknown
  ) {
    super(
      `prekey count unreadable (${
        reason === 'status'
          ? `the service answered ${status}`
          : reason === 'transport'
            ? `no answer: ${cause instanceof Error ? transportFailureEvidence(cause) : typeof cause}`
            : 'an answer without a readable count'
      })`,
      { cause }
    );
    this.name = 'PrekeyCountUnreadableError';
  }
}

/**
 * A request of the key package round was ABANDONED because it exceeded its deadline. Not
 * {@link DeliveryUnreachableError} (the service WAS asked, it never answered) and not a status
 * code: nothing is established about the device, so the caller must not act on it.
 */
export class DeliveryDeadlineError extends Error {
  constructor(
    readonly operation: string,
    readonly deadlineMs: number
  ) {
    super(`[DELIVERY] ${operation} stayed unanswered for ${deadlineMs} ms`);
    this.name = 'DeliveryDeadlineError';
  }
}

/**
 * The delivery service refused an application frame because THIS DEVICE holds no leaf in the group.
 *
 * A membership row that is not `active` means the device is not in the ratchet tree, so whatever it
 * encrypts is undecryptable by construction for every member - the server used to accept such
 * frames and fan them out, which on production 2026-09-02 turned six messages into thirty rows of
 * ciphertext nobody could ever open (DM `7da231f8`).
 *
 * **TERMINAL FOR THE SEND, AND NOT LIFTED BY ANY RETRY**: only a Welcome or an external commit makes
 * this device a member, so re-posting the same frame is the shape that spins for ever. The recovery
 * is the one the ladder already owns, and the frame belongs back in the outbox until it runs.
 *
 * Typed rather than message-matched, for the reason every refusal here is: a distinction carried in
 * prose is one exactly one call site will make.
 */
export class SenderNotActiveError extends Error {
  constructor(
    readonly groupId: string,
    readonly status: string | null
  ) {
    super(
      `This device holds no leaf in group ${groupId}${status ? ` (membership ${status})` : ''}`
    );
    this.name = 'SenderNotActiveError';
  }
}

/**
 * Whom a staged commit removes, as its submission declares it: a whole person (`userId` alone, every
 * leaf of theirs) or one device of theirs.
 */
export type CommitRemoval = { userId: string; deviceId?: string };

/**
 * The delivery service ANSWERED 403 to `GET /groups/:id/exclusions`: this account is not on the
 * group's roster, while this device holds the group locally (it is asking because it is about to
 * answer or send in it).
 *
 * AN ANSWER ABOUT THE ROSTER, NOT ABOUT THIS DEVICE - and deliberately NOT a
 * {@link SenderNotActiveError}. The route refuses on `dm_group_members` alone, the send on this
 * device's membership row: a device `active` but roster-less sends freely. Classified as a send
 * refusal it ran the roster repair, which FORGETS THE TREE, on a device that was not broken (fourth
 * review of #1878) - a destructive repair is gated on proof, and only the send's own refusal is that
 * proof. Typed so its readers act on the answer (the outbox quotes by id only and lets the send
 * decide; an answerer sends nothing) rather than retry a blip, which parked replies for good.
 */
export class ExclusionsRefusedError extends ApiRefusalError {
  constructor(readonly groupId: string) {
    super(
      403,
      'not_on_roster',
      `The server refused the exclusion windows of group ${groupId}: this account is not on its roster`
    );
    this.name = 'ExclusionsRefusedError';
  }
}

/**
 * The delivery service refused an application frame with a 403 that is NOT `sender_not_active`:
 * the AUTHENTICATED caller is not allowed to send what this request claims (the gateway's
 * `AUTHZ FAIL caller != requester`, a token whose `sub` is not the frame's sender).
 *
 * **A STATUS CODE IS AN ANSWER, and this one is not lifted by asking again.** The outbox used to
 * treat it as a blip and re-post the same entries every minute (23 attempts on one bench phone,
 * 2026-10-10). It is an {@link ApiRefusalError} so the outbox reads the status from the TYPE, as it
 * already does for the 413; the dedicated class names WHICH endpoint refused.
 */
export class SendForbiddenError extends ApiRefusalError {
  constructor(readonly groupId: string) {
    super(403, null, `Message send refused with 403 for group ${groupId}`);
    this.name = 'SendForbiddenError';
  }
}

/**
 * The delivery service - or a proxy in front of it - ANSWERED an application frame with a 5xx.
 *
 * Typed at the throw so the outbox counts it by TYPE, never by the sentence: N of them in a row park
 * a text as failed (`MAX_CONSECUTIVE_SERVER_ERRORS` in `outbox.ts`, user 2026-10-18), while a
 * transport failure ({@link DeliveryUnreachableError}: nobody answered) never counts. A 5xx IS an
 * answer, whoever wrote it; `origin` says who, for the log line that has to tell a broken gateway
 * from a relay in front of it.
 */
export class SendServerError extends ApiRefusalError {
  constructor(
    readonly groupId: string,
    status: number,
    readonly origin: ResponseOrigin,
    /** The answer's `Retry-After`, in ms, or null when it sent none the client can read. */
    readonly retryAfterMs: number | null = null
  ) {
    super(status, null, `Message send answered ${status} (${origin}) for group ${groupId}`);
    this.name = 'SendServerError';
  }
}

/**
 * The delivery service - or the proxy in front of it - answered "NOT NOW": `502`, `503` or `504`
 * (`unavailableAnswer.ts`). A {@link SendServerError} still, so every reader of a 5xx keeps reading
 * it as one, but its own TYPE, because the outbox's policy for it is the opposite of a 5xx's: it is
 * held for the server to serve again and never counted toward a failure (R05, 2026-11-09). A deploy
 * rotating a container answers exactly these for its few seconds.
 */
export class SendUnavailableError extends SendServerError {
  constructor(
    groupId: string,
    status: number,
    origin: ResponseOrigin,
    retryAfterMs: number | null = null
  ) {
    super(groupId, status, origin, retryAfterMs);
    this.name = 'SendUnavailableError';
  }
}

/**
 * A `Retry-After` header in ms: delta-seconds, or an HTTP date read against `now`. `null` when
 * absent or unreadable - never a default, the caller keeps its own schedule. A date in the past is 0.
 */
export function parseRetryAfterMs(header: string | null, now: number): number | null {
  if (header === null) return null;
  const value = header.trim();
  if (/^[0-9]+$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/**
 * A send was answered 403 by something IN FRONT of the gateway (the host's CrowdSec WAF 'Ban' page
 * is HTML): a verdict on the network path, none on the caller. NOT an {@link ApiRefusalError} on
 * purpose, so no reader mistakes it for an identity refusal and parks the entry; the outbox retries
 * it on the ladder and tells the user. Lifted by the ban expiring, never by signing in again.
 */
export class SendEdgeRefusedError extends Error {
  constructor(
    readonly groupId: string,
    readonly status: number
  ) {
    super(`Message send refused with ${status} by the edge (not the gateway) for group ${groupId}`);
    this.name = 'SendEdgeRefusedError';
  }
}

/**
 * The delivery service refused a frame because the GROUP is no longer a destination - tombstoned in
 * `dm_groups`, or gone from it altogether.
 *
 * **TERMINAL, AND FOR EVERYONE**: unlike {@link SenderNotActiveError}, which says this device is not
 * in a group that still exists, this says the group itself ended. No Welcome, no external commit and
 * no retry brings it back, and a frame queued for it could never be decrypted or acknowledged by
 * anybody.
 *
 * IT IS RAISED ON A RACE THE CLIENT CANNOT WIN ALONE. `flushOne` already refuses to send into a
 * group whose `deletedAt` it knows, but that fact is read over a round trip and the deletion can
 * land inside it - measured 2026-09-05, a delete's sweep running between a send's recipient
 * resolution and its enqueue, leaving two rows undeliverable for ever. The server is the only place
 * the liveness and the write are one transaction, so this refusal is the answer it owes.
 */
export class GroupDeletedError extends Error {
  constructor(readonly groupId: string) {
    super(`Group ${groupId} no longer exists on the server`);
    this.name = 'GroupDeletedError';
  }
}

/**
 * THE "MES NOTES" CAPABILITY THIS BUILD STATES on every `register-device` (server migration 056): a
 * device below it is never seated, admitted or Welcomed into a self group, because a build that does
 * not know the kind would read "Mes notes" as an ordinary group it may delete. Also the bar this
 * build holds its own other devices to before adding them to one (`createOwnedGroup`).
 * docs/wiki/legacy-compatibility.md
 */
export const SELF_CONVERSATION_VERSION = 1;

/**
 * THE DEVICE-COMPOSED PUSH TITLE CAPABILITY this build states on every `register-device` (server
 * migration 243, `key_package."composedTitlesVersion"`): 1 when the native push reader composes
 * `<community> - #<salon>` from the sealed copy of the names on the phone (Android and iOS native: the
 * Kotlin service, the notification extension and `canari_push.mm`), 0 otherwise. The server strips the names from a salon push only
 * for a device that STATED 1, never by guessing from a version string. Sent as 0 too, so an older
 * build reinstalled on the same id reads 0 again.
 * docs/wiki/protocols/sealed-names-slice-e2-cd.md
 */
const COMPOSED_TITLES_VERSION_NATIVE = 1;

/** The capability a build running on `deviceOs` states: see {@link COMPOSED_TITLES_VERSION_NATIVE}. Native builds only: a web caller passes 0 itself. */
export function composedTitlesVersionForNative(deviceOs: string): number {
  return deviceOs === 'android' || deviceOs === 'ios' ? COMPOSED_TITLES_VERSION_NATIVE : 0;
}

/**
 * The server refused to create "Mes notes" because this account already holds a live one (409
 * `SELF_CONVERSATION_EXISTS`, the unique partial index of server migration 056). Nothing was
 * written. It carries the two facts the caller decides on (`createSelfConversation`): `groupId`, the
 * live conversation (the server never answers without it), and `otherHolders`, how many OTHER
 * devices of the account hold it - none means no Welcome can ever come, and the device may ask the
 * server to replace it.
 */
export class SelfConversationExistsError extends Error {
  constructor(
    readonly groupId: string,
    readonly otherHolders: number
  ) {
    super(`A self conversation is already live (${groupId}, ${otherHolders} other holder(s))`);
    this.name = 'SelfConversationExistsError';
  }
}

/**
 * The server refused a 1:1 creation because the caller already created a LIVE one with the same
 * peer (409 `DIRECT_CONVERSATION_EXISTS`, `chat-delivery-service/src/utils/direct-pair.ts`). Nothing
 * was written. `groupId` is the live conversation: the caller opens it rather than minting a second.
 */
export class DirectConversationExistsError extends Error {
  constructor(readonly groupId: string) {
    super(`A direct conversation with this peer is already live (${groupId})`);
    this.name = 'DirectConversationExistsError';
  }
}

/**
 * The server answered a "Mes notes" creation with a group that is NOT a notes conversation: a
 * server older than migration 056 ignores `kind: 'self'` and writes an ordinary group, which seats
 * every device and is no "Mes notes" on any other device (legacy-compatibility.md, "Mes notes" - the
 * stores-before-deploy window, or a rollback). Classified at the throw from the answer's own `kind`,
 * never from a status or a message. `groupId` is the ordinary group that server wrote: the caller
 * deletes it as such (no `?kind=self`, which that server does not read) and refuses the creation.
 */
export class SelfConversationUnsupportedError extends Error {
  constructor(readonly groupId: string) {
    super(`The server wrote ${groupId} as an ordinary group - it does not know "Mes notes"`);
    this.name = 'SelfConversationUnsupportedError';
  }
}

/**
 * The server refused a membership mutation because a BLOCK stands between the two people.
 *
 * Typed rather than message-matched, like every other refusal here: the neutral wording the server
 * sends is meant for a human, and a client that read it to make a decision would break the day it is
 * translated. The discriminator is the `USER_BLOCKED` code the server puts in the body.
 *
 * A caller normally never sees this, because both creation paths ask `isBlockedWith` before they
 * build anything. It is the backstop for the case they cannot cover - a block set between the
 * pre-flight and the commit.
 */
export class UserBlockedError extends Error {
  constructor(readonly userId: string) {
    super(`A block stands between the caller and ${userId}`);
    this.name = 'UserBlockedError';
  }
}

/**
 * The server refused a membership mutation across the review cohort's boundary (the store
 * reviewers' accounts and the members never share a conversation): `REVIEW_COHORT_BOUNDARY`.
 * Typed like {@link UserBlockedError} and for the same reason - the flow stops on it, cleanly, and
 * nothing reads the server's sentence. Neutral: it never says the other account is a review account.
 */
export class ReviewCohortBoundaryError extends Error {
  constructor(readonly userId: string) {
    super(`${userId} cannot be added from this account`);
    this.name = 'ReviewCohortBoundaryError';
  }
}

/**
 * The member-add call named a person NO ACCEPTED COMMIT ADMITTED (`409 MEMBER_NOT_ADMITTED`, `POST
 * /api/mls/groups/:id/members`): the commit gate enrols the people an Add admits in the transaction
 * that accepts it, and refused this one - a member's Decline of their ask, or their departure, was
 * recorded after the Add was decided. Typed so the adder withholds the Welcome (the server would
 * refuse it anyway) and reports the person not added; the leaf the merged commit put in the tree has
 * no seat, and the stray sweep removes it. Terminal for this Add: the person needs a new one.
 */
export class MemberNotAdmittedError extends Error {
  constructor(
    readonly groupId: string,
    readonly userId: string
  ) {
    super(
      `${userId} was not admitted to ${groupId.slice(0, 8)}... by the accepted commit - a Decline ` +
        'or a departure came before the Add was decided'
    );
    this.name = 'MemberNotAdmittedError';
  }
}

/**
 * The server refused a Welcome because the conversation's roster does not name its target
 * (`403 WELCOME_TARGET_NOT_MEMBER`, `POST /api/mls/welcome`).
 *
 * TERMINAL FOR THAT WELCOME, and typed so a sender can stop on it: the server enrols the person an Add
 * admits in the same transaction that accepts the commit, so a target still off the roster departed
 * after the Add was built, is separated from the sender by a block, or was admitted by a commit the
 * server did not enrol them for (a committer without a seat, a server older than the enrolment). Sending the same bytes again changes none of these; an Add that would is a new
 * commit with a Welcome of its own. Until 2026-10-25 this was an untyped `Error`, and the settlement
 * of a lost-answer Add re-sent its refused Welcome at every connection, for ever.
 */
export class WelcomeTargetNotMemberError extends Error {
  constructor(
    readonly groupId: string,
    readonly targetUserId: string,
    readonly targetDeviceId: string
  ) {
    super(
      `the Welcome of ${groupId.slice(0, 8)}... to ${targetUserId}:${targetDeviceId} was refused - ` +
        'the roster does not name its target'
    );
    this.name = 'WelcomeTargetNotMemberError';
  }
}

/**
 * The server refused a Welcome because no device is registered under its target - no KeyPackage
 * row names it (`404 WELCOME_TARGET_UNKNOWN`, `POST /api/mls/welcome`): its owner revoked it, its
 * account is being erased, or it never registered.
 *
 * TERMINAL FOR THAT WELCOME like {@link WelcomeTargetNotMemberError}: a revoked id is denylisted and
 * never registers again. The sender is normally told before it sends - the commit's own answer names
 * the admit it refused (`refusedAdmits`, see {@link RefusedAdmit}) - so this is met only by a Welcome
 * whose commit answer did not say it: a resubmission answered `duplicate`, or a revocation landing
 * between the commit and the send. Until 2026-10-25 the server answered it with a 500.
 */
export class WelcomeTargetUnknownError extends Error {
  constructor(
    readonly groupId: string,
    readonly targetUserId: string,
    readonly targetDeviceId: string
  ) {
    super(
      `the Welcome of ${groupId.slice(0, 8)}... to ${targetUserId}:${targetDeviceId} was refused - ` +
        'no device is registered under its target'
    );
    this.name = 'WelcomeTargetUnknownError';
  }
}

/** Whether `e` is a Welcome refusal that sending the same bytes again can never change. */
export function isTerminalWelcomeRefusal(
  e: unknown
): e is WelcomeTargetNotMemberError | WelcomeTargetUnknownError {
  return e instanceof WelcomeTargetNotMemberError || e instanceof WelcomeTargetUnknownError;
}

/**
 * Why the commit gate did not record a device a commit declared admitting - mirrors
 * `AdmitRefusalReason` in the delivery service. A reason this build does not know is kept as the
 * string it is and acted on by nobody (see {@link admitRefusalMakesWelcomeUndeliverable}).
 */
export type AdmitRefusalReason =
  | 'committer'
  | 'unresolved_identity'
  | 'no_key_package'
  | 'already_active'
  | 'not_entitled'
  | 'departure_in_progress'
  | 'not_enrolled'
  | (string & {});

/**
 * One declared admit an ACCEPTED commit did not record (`refusedAdmits` of `POST /api/mls/commit`).
 * `not_entitled`, `departure_in_progress`, `already_active` and `not_enrolled` are NO LONGER answered
 * by a current server (each now refuses the whole commit); they stay typed for one in a rollback window.
 */
export interface RefusedAdmit {
  userId: string;
  deviceId: string;
  reason: AdmitRefusalReason;
}

/**
 * The refusals after which a Welcome to that device CANNOT be delivered, each with why - an
 * ALLOWLIST, because acting on one drops the Welcome. Read off the delivery service's own gates
 * (`resolveWelcomeTarget` and `lockWelcomeSeat`, which `POST /api/mls/welcome` holds every Welcome
 * to), never guessed:
 *
 * - `no_key_package`: the Welcome's target is resolved by that very row, so it is refused
 *   `WELCOME_TARGET_UNKNOWN`, and a revoked id never registers again.
 * - `unresolved_identity`: a placeholder id, which no KeyPackage row can carry (registration refuses
 *   one), so the same `WELCOME_TARGET_UNKNOWN`.
 * - `not_entitled` (an OLD server's answer: since 2026-12-22 a current one refuses the whole commit,
 *   `admit_refused`, so this holds only for a server in a rollback window): a key group's member gate answered that this person is not a member of its
 *   community or salon, and the Welcome's target is asked the same question - `403
 *   WELCOME_TARGET_NOT_MEMBER`.
 * - `departure_in_progress` (an old server's answer, as above): the person's departure from the key group is being written; the
 *   Welcome's seat claim is re-read under the seat lock and refused for it.
 *
 * WHAT BRINGS THE DEVICE BACK, for the two key-group reasons: never this Welcome, and never a
 * member's next Add either - the refused leaf is still in the tree, and an admission skips a device
 * that already holds one. A person granted access later (or whose departure is decided cancelled)
 * re-enters by the device's OWN external join, once its seat claim holds again; that commit removes
 * the stale leaf as it adds the new one. Until then the stray sweep may collect the seatless leaf.
 *
 * NOT `not_enrolled`: a re-invite the commit could not enrol is enrolled by the sender's own
 * `registerMember` before its Welcome, which then lands. NOT `already_active`, which a current
 * server no longer answers: an Add of a routed device refuses the whole commit (`admit_redundant`,
 * `CommitRefusedError.ts`). NOT `committer`: never a Welcome target. Any
 * reason added later leaves the Welcome to be sent and answered as before.
 */
const UNDELIVERABLE_WELCOME_BECAUSE: Readonly<Partial<Record<AdmitRefusalReason, string>>> = {
  no_key_package: 'no device is registered under it - revoked, or its account erased',
  unresolved_identity: 'its identity is an unresolved placeholder no device registers under',
  not_entitled: 'the key group refused the person as not entitled to it',
  departure_in_progress: 'the person is leaving the key group',
};

/**
 * Why a Welcome to a device refused for `reason` cannot be delivered, for the decision line - or
 * `null` when it can: any reason {@link UNDELIVERABLE_WELCOME_BECAUSE} does not name.
 */
export function whyWelcomeUndeliverable(reason: AdmitRefusalReason): string | null {
  return Object.hasOwn(UNDELIVERABLE_WELCOME_BECAUSE, reason)
    ? (UNDELIVERABLE_WELCOME_BECAUSE[reason] ?? null)
    : null;
}

/** Whether a Welcome to a device the gate refused for `reason` can never be delivered. */
export function admitRefusalMakesWelcomeUndeliverable(reason: AdmitRefusalReason): boolean {
  return whyWelcomeUndeliverable(reason) !== null;
}

/**
 * A group EXIT the server answered with a refusal - the answer being the point.
 *
 * `DELETE /api/mls/groups/:id` and `DELETE /api/mls/groups/:id/members/:user` are the two calls that
 * take this device out of a group, and both are replayed by
 * {@link $lib/utils/chat/pendingGroupExits.drainPendingGroupExits} after a link comes back. That
 * drain has exactly one decision to make - is the exit still owed - and only a STATUS answers it: a
 * 404 or a 403 says the group is gone or this user is already out, which is the end state the exit
 * was asking for, while a 500 says the server is there and unhappy and the call must be kept.
 *
 * Typed, and carrying `status` as a NUMBER, for the reason `NotAGroupMemberError` states: the drain
 * used to have `Delete failed: ${status}` and nothing else, and a distinction carried in prose is a
 * distinction exactly one call site will ever make - by parsing a sentence, which is how the next
 * message edit breaks it silently.
 */
export class GroupExitRefusedError extends Error {
  constructor(
    readonly groupId: string,
    readonly status: number,
    readonly operation: 'delete' | 'leave',
    /**
     * WHO ANSWERED (`refusalOrigin`: Nest's error envelope or a contract refusal code). `classifyExitFailure` forgets an owed
     * exit on a 403 only when the delivery service sent it; an edge's or a portal's page says
     * nothing about the group.
     */
    readonly origin: ResponseOrigin,
    /**
     * The refusal's contract `code` when the delivery service sent one (`KEY_DISTRIBUTION_GROUP`,
     * `NOT_A_MEMBER`, ...), else null. Never read off an edge's body. It changes no outcome - the
     * status and the origin decide that - and names the answer in the drain's log.
     */
    readonly code: string | null = null
  ) {
    super(
      `Group ${operation} refused for ${groupId}: ${status} (${origin}${code ? `, ${code}` : ''})`
    );
    this.name = 'GroupExitRefusedError';
  }
}

/**
 * The {@link GroupExitRefusedError} of a refused exit response: its status, WHO answered
 * (`refusalOrigin`) and, from the delivery service only, its contract code.
 */
async function groupExitRefusal(
  groupId: string,
  res: Response,
  operation: 'delete' | 'leave'
): Promise<GroupExitRefusedError> {
  const origin = await refusalOrigin(res);
  const code =
    origin === 'gateway' ? (await refusalFromResponse(res, `group ${operation}`)).code : null;
  return new GroupExitRefusedError(groupId, res.status, operation, origin, code);
}

/**
 * The delivery service answered 401 to a request sent again with a token `refresh()` had JUST
 * renewed - a failed request, NEVER a logout.
 *
 * Not a `SessionExpiredError`, deliberately: the refresh that minted the token is the proof the
 * session is alive, and the delivery guard also answers 401 for faults of its own (an internal
 * shared secret missing or an internal signature refused), which a logout would turn into a user
 * signed out - and, at login, their restore key cleared - for a server misconfiguration. An
 * `ApiRefusalError` with status 401, so the commit gate's reading of a 401 applies unchanged: a first
 * submission refused this way never reached the gate (cleared), a resubmission says nothing of the
 * earlier request (unknown).
 */
export class DeliveryRefusedRenewedTokenError extends ApiRefusalError {
  constructor(where: string, code: string | null) {
    super(
      401,
      code,
      `${where} refused a token renewed for it (401) - a failed request, not a logout`
    );
    this.name = 'DeliveryRefusedRenewedTokenError';
  }
}

/**
 * The delivery service answered 401 and the RENEWAL that followed failed - a refresh that answered
 * with no token (`RefreshFailedError`: its no-verdict subclass `TransientAnswerError` AND the app's
 * own 4xx) or one nobody answered (a transport failure), kept in `renewalFailure`.
 *
 * Typed HERE, where it is known that the server ANSWERED: the 401 came from the guard before any
 * handler, so the request did nothing. Rethrown as it came, a transport failure of the refresh read
 * as "no answer to the commit" - false - and the commit was resubmitted into the same 401 and kept as
 * unknown. An `ApiRefusalError` with status 401, so the commit gate's reading applies: a first
 * submission refused this way never reached the gate (cleared), a resubmission says nothing of the
 * earlier request (unknown). Not a logout either: no verdict on the session was given.
 */
export class DeliveryRenewalFailedError extends ApiRefusalError {
  constructor(
    where: string,
    /** What the renewal threw, as it came - for the log, and for a caller asking why. */
    readonly renewalFailure: unknown
  ) {
    super(
      401,
      null,
      `${where} answered 401 and the token renewal failed (${String(renewalFailure).slice(0, 120)}) - the request did nothing`
    );
    this.name = 'DeliveryRenewalFailedError';
  }
}

/**
 * What a renewal failure after a delivery 401 becomes. An ALLOWLIST of the failures that say only
 * "no new token now": a refresh that answered with no token (`RefreshFailedError`, the BASE - a
 * `TransientAnswerError` and the app's own 4xx alike) and a refresh nobody answered. The BASE on
 * purpose: the guard's 401 already proves the request did nothing, whatever made the renewal fail, and
 * an app 4xx on the refresh left unwrapped is no refusal `isDefinitiveCommitRefusal` reads - the
 * commit was resubmitted into the same refusal and its stage kept as unknown, blocking the group.
 * Every other failure is a verdict on the SESSION and passes as it came: a dead cookie, a sign-out
 * under way, a split identity.
 */
function deliveryRenewalFailed(error: unknown, where: string): unknown {
  return error instanceof RefreshFailedError || isTransportFailure(error)
    ? new DeliveryRenewalFailedError(where, error)
    : error;
}

/** The 401 rule's answer for a renewed token the delivery service refuses too. */
async function deliveryRefusedRenewed(
  answer: { status: number },
  where: string
): Promise<DeliveryRefusedRenewedTokenError> {
  const code = answer instanceof Response ? (await refusalFromResponse(answer, where)).code : null;
  return new DeliveryRefusedRenewedTokenError(where, code);
}

/**
 * The server's clock when it answered (ms), from the HTTP `Date` header, or `undefined` when the
 * header is absent or unreadable (a cross-origin read the service did not expose it to). To the
 * second, which is all a bound counted in hours needs.
 */
export function serverDateOf(res: Pick<Response, 'headers'>): number | undefined {
  const at = Date.parse(res.headers.get('date') ?? '');
  return Number.isFinite(at) && at > 0 ? at : undefined;
}

/**
 * Every field of {@link GroupMeta}, none of them optional: the mapper below must SAY each one - a
 * value or `undefined` - so a field added to `GroupMeta` does not compile until it is mapped.
 */
type EveryGroupMetaField = { [K in keyof Required<GroupMeta>]: GroupMeta[K] };

/**
 * THE ONE MAPPING OF A `GET /api/mls/groups/:id` ROW (`groups.controller.ts` `getGroup`: the
 * `dm_groups` row, `groupId`, `baseEpoch`) into a {@link GroupMeta}, for both readers of it
 * ({@link MlsDeliveryApi.getGroupMeta}, {@link MlsDeliveryApi.getGroupServerStatus}).
 *
 * There were two, and they drifted: the status reader dropped the epochs, so the call wait that
 * reads it (`callGroupCurrent.ts`) took every real server for one that sends no epoch, and its
 * `epoch-reached` proof never ran (backlog, 2026-12-04).
 *
 * THE EPOCHS ARE READ AS NUMBERS OR NOT AT ALL. A server too old to send them leaves both
 * `undefined`, the only honest reading: a missing `activeEpoch` coerced to 0 calls every published
 * base stale, a missing `baseEpoch` coerced to 0 calls an unpublished group stale. `baseEpoch: null`
 * is the server's own "no base published".
 *
 * @param row the parsed body, already known to be an object.
 * @param groupId the row's id, already read and checked by the caller.
 * @param serverNow the server's clock, given only from the API's own answer (a portal's `Date` is
 *   the portal's).
 */
function groupMetaOfRow(
  row: object,
  groupId: string,
  serverNow: number | undefined
): EveryGroupMetaField {
  const g = row as Record<string, unknown>;
  const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
  const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  return {
    groupId,
    name: str(g.name),
    isGroup: typeof g.isGroup === 'boolean' ? g.isGroup : undefined,
    deletedAt: strOrNull(g.deletedAt),
    serverNow,
    // THE DISCRIMINATOR A DESTRUCTIVE SWEEP NEEDS (`decideAbsentLocalGroupFate`), and what the
    // Welcome handler tells a seed carrier from a conversation by (channel-encryption section 20).
    distributionWorkspaceId: strOrNull(g.distributionWorkspaceId),
    distributionChannelId: strOrNull(g.distributionChannelId),
    // "Mes notes" (migration 056): the Welcome handler builds that row with no peer to resolve.
    kind: str(g.kind),
    activeEpoch: typeof g.activeEpoch === 'number' ? g.activeEpoch : undefined,
    baseEpoch:
      typeof g.baseEpoch === 'number' ? g.baseEpoch : g.baseEpoch === null ? null : undefined,
  };
}

export type MlsDeliveryApiOptions = {
  historyUrl: string;
  getToken: () => Promise<string>;
  /**
   * Renews the access token after a 401 (`refresh` from the auth store, single-flight). Given, every
   * request of this class through its injected `fetch` obeys the one 401 rule (`renewOn401.ts`):
   * renew, send the SAME request once more, and a 401 on the renewed token is a
   * {@link DeliveryRefusedRenewedTokenError} - never a logout. The production construction
   * (`productionDeliveryApi`, whose test pins that it passes this) does; a test that reads a single
   * response leaves it out and gets the 401 as the answer it is.
   */
  refreshToken?: () => Promise<string>;
  /** Defaults to `globalThis.fetch` (browser); Tauri passes `plugin-http` fetch. */
  fetchImpl?: MlsDeliveryFetch;
  /**
   * What the client asks of the document it runs in: it counts each request with the environment's
   * connectivity and tells it when the link answered or failed (`mlsServiceEnvironment.ts`). Given
   * explicitly, never read from a global: the page passes its stores, the worker its own.
   */
  environment: MlsServiceEnvironment;
};

/**
 * All HTTP traffic to chat-delivery (`/api/mls/*`) shared by Web (WASM) and Tauri (native MLS).
 * Platform services keep WebSocket + crypto; they delegate delivery REST here.
 */
/** The shape of a frame id the server accepts (`readSentMessageId`). */
const SENT_MESSAGE_ID = /^[A-Za-z0-9_-]{1,128}$/;

export class MlsDeliveryApi {
  readonly historyUrl: string;
  userId = 'unknown';
  deviceId = 'pending';

  private readonly getToken: () => Promise<string>;
  /** What this client asks of its document (reachability), handed at construction. */
  private readonly environment: MlsServiceEnvironment;
  /** `trackedFetch` counted by {@link environment}'s connectivity. */
  private readonly trackedFetch: ReturnType<typeof createTrackedFetch>;
  /** The injected `fetch` under the 401 rule - what every route uses. */
  private readonly f: MlsDeliveryFetch;
  /** The injected `fetch` as given, for the one route that applies the rule itself (the pending pull). */
  private readonly rawF: MlsDeliveryFetch;
  /** What the 401 rule needs beside the request, or `null` when no renewal was given. */
  private readonly renewal: {
    tokenNow: () => Promise<string>;
    renew: () => Promise<string>;
    refusedRenewed: typeof deliveryRefusedRenewed;
    renewalFailed: typeof deliveryRenewalFailed;
    refusedTokens: RefusedRenewedToken;
  } | null;
  /** Key-package 404 reasons this build did not know and has already warned about (once each). */
  private readonly unknownKeyPackageReasonsWarned = new Set<string>();
  /** Groups whose `GET .../revoked-leaves` answered `413` this session - said once each. */
  private readonly revokedLeavesTooLargeWarned = new Set<string>();

  constructor(opts: MlsDeliveryApiOptions) {
    this.historyUrl = opts.historyUrl;
    this.getToken = opts.getToken;
    this.environment = opts.environment;
    this.trackedFetch = createTrackedFetch(() => opts.environment.connectivity);
    // Every route through `this.f` and the pending pull's `rawF` classifies a transport failure cut by
    // the app's suspension at the throw (`suspensionEpoch.ts`): none of them passes `trackedFetch`.
    const transport = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
    // EVERY READ THROUGH `this.f` IS BOUNDED (`boundedReads`): several are joined by their callers
    // (`joinInFlight`), so one written to a socket the OS killed during a suspension would hang the
    // sweeps that wait on it. The pull is left out: `rawF` runs it under its own progress deadline.
    const f = guardFetchAcrossSuspension(
      boundedReads(transport, () => !opts.environment.connectivity.isOffline)
    );
    // A 401 on `/api/mls` is the auth guard's answer about the BEARER, given before any handler
    // runs (no handler there answers 401 today), so the request did nothing and the same bytes may go
    // again: a commit answered 401 used to end an Add with the group left at its old epoch (TOK-1).
    // Wrapped ONCE, here, for every route through `this.f`; the pending pull applies the rule itself,
    // outside its page-halving ladder. The renewal is raced against each caller's deadline signal,
    // which keeps a commit inside the MLS lock-hold budget (`COMMIT_LOCK_HOLD_BUDGET_MS`).
    // EVERY ANSWER PASSES THE SUSPENSION SEAM FIRST (`suspensionRefusal.ts`): a `403 ACCOUNT_SUSPENDED`
    // leaves as `AccountSuspendedError`, before any reader can take it for the 403 of a group the caller
    // is not in (`getCommits`, `fetchGroupInfo`, `getGroupMembers`, the exit calls).
    const guarded = refusingSuspension(f);
    this.rawF = refusingSuspension(guardFetchAcrossSuspension(transport));
    this.renewal = opts.refreshToken
      ? {
          tokenNow: this.getToken,
          renew: opts.refreshToken,
          refusedRenewed: deliveryRefusedRenewed,
          renewalFailed: deliveryRenewalFailed,
          refusedTokens: new RefusedRenewedToken(),
        }
      : null;
    this.f = this.renewal ? renewingOn401(guarded, this.renewal) : guarded;
  }

  /**
   * Runs one request - the call AND the reading of its body - under
   * {@link KEY_PACKAGE_REQUEST_DEADLINE_MS}, aborting it and throwing {@link DeliveryDeadlineError}
   * when the deadline passes. `AbortController` and not `AbortSignal.timeout`, which the oldest
   * WKWebView this ships to lacks (see `ackRetry.ts`).
   */
  private async underDeadline<T>(
    operation: string,
    run: (signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    const stamp = suspensionStamp();
    const abort = new AbortController();
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      abort.abort();
    }, KEY_PACKAGE_REQUEST_DEADLINE_MS);
    try {
      return await run(abort.signal);
    } catch (e) {
      if (expired) {
        console.warn(
          `[DELIVERY] ${operation} abandoned after ${KEY_PACKAGE_REQUEST_DEADLINE_MS} ms - a hang is reported as a failure, never healed`
        );
        const deadline = new DeliveryDeadlineError(operation, KEY_PACKAGE_REQUEST_DEADLINE_MS);
        // A request the app's suspension cut is not a deadline of the server (`suspensionEpoch.ts`).
        markDeadlineIfSuspended(stamp, deadline);
        throw deadline;
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The headers every `/api/mls/*` request carries: the bearer token, and WHICH DEVICE IS ASKING.
   *
   * `X-Canari-Device` is here rather than at a call site because the device id is known in exactly
   * one place and every route that reads it would otherwise need its own plumbing. It is
   * self-asserted, and nginx authenticates only the USER alongside it - so it is never proof of a
   * device, only a choice among the authenticated user's OWN devices. Some server decisions do read
   * it: the commit-time floor of `fetchCommitAcceptedAt` is read off the seat it names (a 400
   * without it), and the own-removal date off that device's row. Lying can therefore only pick
   * another of the user's own seats - never another account's - and a seat's floor is no wider than
   * that seat's admission. Nginx forwards it untouched: the `/api/mls/` block only SETS `X-User-Id`
   * and friends from the auth subrequest, and client headers it does not name pass through.
   *
   * `'pending'` travels like any other value. It is the client's own literal for an unresolved
   * identity, the server already knows it as one, and a log line reading `device=pending` names a
   * real condition - a request made before `resolveDeviceId` finished - which is exactly the kind of
   * thing this field exists to surface.
   */
  private async auth(extra: Record<string, string> = {}): Promise<Record<string, string>> {
    return this.headersFor(await this.getToken(), extra);
  }

  /** {@link auth}'s headers for a token already in hand. */
  private headersFor(token: string, extra: Record<string, string> = {}): Record<string, string> {
    return { Authorization: `Bearer ${token}`, 'X-Canari-Device': this.deviceId, ...extra };
  }

  private uint8ToB64(bytes: Uint8Array): string {
    return toBase64(bytes);
  }

  /**
   * Fire-and-forget POST to the delivery service, resolving with the JSON body the server sent, a
   * {@link DeliveryRefusal} when it refused the caller on membership, or `null` when it sent neither
   * (transport failure, any other non-2xx, non-JSON) - see `deliveryKeepalivePost`.
   */
  async deliveryPost(
    path: string,
    body: Record<string, unknown>
  ): Promise<Record<string, unknown> | DeliveryRefusal | null> {
    return deliveryKeepalivePost(
      this.historyUrl,
      path,
      body,
      await this.auth({ 'Content-Type': 'application/json' })
    );
  }

  /**
   * ACKs queue message ids with retry/backoff and sessionStorage persistence.
   *
   * @returns the ids still owed after the attempt (persisted for retry), empty when all landed
   */
  async ackMessages(messageIds: string[]): Promise<string[]> {
    return ackMessagesWithRetry(
      this.historyUrl,
      await this.auth({ 'Content-Type': 'application/json' }),
      { userId: this.userId, deviceId: this.deviceId, messageIds }
    );
  }

  /**
   * Raw JSON rows from `GET /api/mls/messages/:userId/:deviceId` (pending queue), page by page.
   *
   * The deadline is per PAGE and never spans the whole pull. A backlog is drained across as many
   * requests as it takes, so a budget covering all of them is a budget a device far enough behind
   * can never meet - and because nothing is ingested or ACKed until the pull returns, its queue then
   * only grows and it can never catch up (WP-PENDING-1, measured: 5 526 rows = 12 pages, aborted at
   * 10 s on every reconnect). Each page is therefore handed to `onPage` the moment it lands, so an
   * attempt that dies half-way still made progress the next one keeps.
   *
   * That per-page deadline measures SILENCE, not elapsed time ({@link PENDING_PAGE_STALL_MS}). The
   * deadline and the halving below are a detector and a response, not two answers to one question:
   * the deadline decides when to stop waiting, the ladder decides what to ask next, and neither can
   * do the other's job.
   *
   * RESUMING is by the server's keyset token (`X-Pull-Cursor`, sent back as `cursor`) and ENDS on its
   * own marker (`X-Pull-End`), so no row is listed twice or skipped whatever shares an instant or
   * changes between two pages. A page with rows and neither header is a server (or a proxy) that
   * does not speak the keyset form: the pull is INCOMPLETE, never paged by date (that form is gone).
   *
   * @throws {PendingPullIncompleteError} A page answered non-2xx: the pull is INCOMPLETE, never a
   *   drained mailbox (pages already handed to `onPage` stay handed on).
   * @throws {PendingPageNeverArrivedError} A page of one row did not arrive (the ladder ran out): the
   *   pull is INCOMPLETE in the same sense.
   */
  async pullPendingMessagesJson(opts?: {
    /** The longest SILENCE tolerated on one page. Defaults to {@link PENDING_PAGE_STALL_MS}. */
    stallTimeoutMs?: number;
    /** Receives each page as it lands; when set, pages are not accumulated in memory. */
    onPage?: (rows: unknown[]) => Promise<void> | void;
  }): Promise<unknown[]> {
    if (this.userId === 'unknown') return [];

    const stallTimeoutMs = opts?.stallTimeoutMs ?? PENDING_PAGE_STALL_MS;
    const all: unknown[] = [];
    let pageLimit = 500;
    /** Consecutive pages whose response head never came; see `halveOnUnarrived`. */
    let headSilentStreak = 0;
    /** THE RESUME POINT: the keyset token the server hands back in `X-Pull-Cursor`, `start` for the first page. */
    let cursor: string = PULL_CURSOR_START;

    while (true) {
      const url = new URL(`${this.historyUrl}/api/mls/messages/${this.userId}/${this.deviceId}`);
      url.searchParams.set('limit', String(pageLimit));
      url.searchParams.set(PULL_CURSOR_PARAM, cursor);
      // The same declaration the socket makes: the server hands an ADDRESSED row only to a session
      // that applies rule 5 (history-answer-addressing, rule 6), and withholds it from any other.
      url.searchParams.set('caps', ADDRESSED_HISTORY_CAPABILITY);

      // OUTSIDE the try below: a token that cannot be had is not a page asked for too big. It used to
      // be inside, so the offline cold start's refresh failure walked the whole ladder - eight
      // requests, 250 down to 1, none of which ever left the device (Mi 9T, 2026-10-15).
      const token = await this.getToken();
      // The RAW fetch: this route applies the 401 rule itself, below, so the renewal runs outside
      // the stall timer - a slow refresh is not a silent page, and must not halve one.
      const fetchPage = (
        bearer: string
      ): Promise<ProgressDeadlineResult<Array<{ id?: string; createdAt?: string }>>> =>
        fetchJsonUnderProgressDeadline<Array<{ id?: string; createdAt?: string }>>(
          this.rawF,
          url.toString(),
          // `no-store`: the paging answer rides in HEADERS, which a conditional request (304) does not
          // carry, and a browser merges a 304's headers into the entry it stored - so a cached page
          // would hand back an old `X-Pull-End`.
          { headers: this.headersFor(bearer), cache: 'no-store', keepOnPlugin: true } as RoutedInit,
          stallTimeoutMs
        );
      // THE LADDER, one step: what a page that did not ARRIVE changes about the next request. Shared by
      // the first ask and by the resend after a 401, so a stall on either is asked again smaller.
      const halveOnUnarrived = (e: unknown): void => {
        // A TRANSPORT FAILURE IS NOT A SIZE PROBLEM. Nobody answered, so no smaller question can get
        // a different answer from the same dead link: halving it eight times was eight warn lines and
        // eight requests against a fact (`transportFailure.ts`). A body that STARTED and died is not
        // that: `fetchJsonUnderProgressDeadline` types it `BodyInterruptedError` (never a
        // `TypeError`, on either platform), and it halves like a stall - an answer too big to arrive.
        if (isTransportFailure(e)) throw e;
        // A page that does not arrive is a page ASKED FOR TOO BIG, until proven otherwise. Measured
        // on production: a device whose frames carried media needed 12 MB for 500 rows, timed out on
        // the deadline above having received nothing, ACKed nothing, and met the same 12 MB on every
        // later attempt - a closed loop, and the queue only grew. The server now bounds a page in
        // bytes, but the client must not depend on the server being new: halving is what makes an
        // OLD server survivable too, and what covers a link too slow for any fixed budget.
        //
        // Halving, never waiting: the retry changes the REQUEST, so it terminates on a proof - a
        // page of one row is the smallest question that can be asked, and failing that is a genuine
        // transport failure rather than an oversized answer. Nine steps at most, no clock anywhere.
        //
        // The reason travels with the error, so the line SEPARATES the two failures halving treats
        // alike: a server that never started answering (the size question) from a transfer that
        // started and stopped (the link). Nine identical "did not arrive" lines said neither.
        //
        // BUT A HEAD THAT NEVER CAME IS NOT YET A SIZE FACT: a black-holed link looks exactly like
        // this (iOS 1.12.1: 125 -> 250 -> 125 -> 62 -> 31 -> 15 on a mailbox of 0-5 rows, ~50 s added,
        // while an immediate retry at the same size answered in 170 ms). So a head-silent stall is
        // asked again at the SAME size, at most `HEAD_SILENT_RETRIES` times in a row. If it stays
        // silent, it FALLS THROUGH to halving: a server that builds an oversized page before sending
        // any head (the 12 MB case above) is head-silent too, and only a smaller page drains it.
        // Terminates on counts alone: bounded retries per size, nine sizes.
        if (e instanceof StalledRequestError && !e.headReceived) {
          headSilentStreak += 1;
          if (headSilentStreak <= HEAD_SILENT_RETRIES) {
            console.warn(
              `[PENDING] no response head (${String(e)}) - retrying with the same limit=${pageLimit} (${headSilentStreak}/${HEAD_SILENT_RETRIES})`
            );
            return;
          }
          console.warn(
            `[PENDING] no response head ${headSilentStreak} times in a row at limit=${pageLimit} - the page may be too big to build, halving`
          );
        }
        // The streak counts CONSECUTIVE head-silent stalls at one size: a step down, or a failure
        // after the head, starts the count again.
        headSilentStreak = 0;
        if (pageLimit > 1) {
          pageLimit = Math.max(1, Math.floor(pageLimit / 2));
          console.warn(
            `[PENDING] page did not arrive (${String(e)}) - retrying with limit=${pageLimit}`
          );
          return;
        }
        // THE LADDER RAN OUT: typed, so the end of the pull is an INCOMPLETE listing to its caller,
        // never an unclassified failure read by its message (`BaseMlsService.fetchPendingMessages`).
        throw new PendingPageNeverArrivedError(e);
      };
      let page: ProgressDeadlineResult<Array<{ id?: string; createdAt?: string }>>;
      try {
        page = await fetchPage(token);
      } catch (e) {
        halveOnUnarrived(e);
        continue;
      }
      // A head arrived: the link answers, so the next silence starts a fresh streak.
      headSilentStreak = 0;
      // THE GATEWAY'S ANSWER, WHATEVER ITS STATUS, PROVES THE SERVER REACHABLE - and this route is the
      // one that tells the store when it got none (`BaseMlsService.fetchPendingMessages`), so it must
      // also be the one that clears it: the raw fetch reaches no `trackedFetch`, and a flag only ever
      // set would hold every later barrier, and demote every later gateway fault, after a long outage.
      //
      // WHO ANSWERED FIRST: an edge page (a captive portal's `511`, a WAF's HTML `403`) proves nothing
      // about the server, so it does not clear the flag. Nor does it SET it: a non-2xx edge page is
      // an answer of the edge, typed as such everywhere else (`SendEdgeRefusedError`, the origin a
      // `SendServerError` carries) and never a transport failure - only a 2xx that is not the API's
      // JSON is (`NotFromApiError`, thrown above), because only that one could be misread as data.
      // A 2xx page reaching this line is the gateway's by construction.
      if (page.ok || page.origin === 'gateway')
        this.environment.connectivity.notifyServerReachable();
      // THE 401 RULE, OUTSIDE THE LADDER: whatever the renewal or the resend throws (a dead cookie, a
      // refresh nobody answered, a renewed token refused) is thrown as itself, never read as a page
      // too big, and the resend has its own stall timer.
      if (page.status === 401 && this.renewal) {
        try {
          page = await resendAfter401(
            page,
            // Only the resend's own SEND is tagged: a renewal that fails is thrown as itself below.
            async (bearer) => {
              try {
                return await fetchPage(bearer);
              } catch (e) {
                throw new PendingResendDidNotArrive(e);
              }
            },
            token,
            {
              ...this.renewal,
              refusedRenewed: (answer) =>
                this.renewal!.refusedRenewed(answer, 'GET /api/mls/messages'),
              where: 'GET /api/mls/messages',
            }
          );
        } catch (e) {
          // A resend that stalled is a page asked for too big, exactly like the first ask: it goes
          // down the same ladder (the next iteration asks again with the renewed token).
          if (e instanceof PendingResendDidNotArrive) {
            halveOnUnarrived(e.reason);
            continue;
          }
          throw e;
        }
      }
      if (!page.ok) {
        // The pull stops here, and SAYS it did not drain: returning what it has read as an empty
        // queue to the one caller that treats the end of the pull as a drained mailbox. The pages
        // already handed to `onPage` stay handed on.
        throw new PendingPullIncompleteError(page.status, page.origin);
      }
      const batch = page.body;
      // WHAT THE SERVER SAYS ABOUT PAGING, read before the body is judged.
      const nextCursor = page.headers.get(PULL_CURSOR_HEADER) ?? undefined;
      // `0` or `1` on a current server, ALWAYS; absent on an older one (or one a proxy stripped).
      const endHeader = page.headers.get(PULL_END_HEADER);
      if (!Array.isArray(batch)) break;

      if (batch.length > 0) {
        if (opts?.onPage) await opts.onPage(batch);
        else all.push(...batch);
      }

      // The server's own end marker terminates (a read that came up short with no cap cut in), and
      // the token it hands back is the whole resume point. An EMPTY body with no header is an end
      // too: the server reads past a page with every row withheld, and only when it gives up after
      // a count of turns does it answer empty - with the cursor and `X-Pull-End: 0`, which is
      // followed below. (`X-Pull-End` saves the confirming request an empty page cost.)
      const advance = (token: string): void => {
        // A token that does not move would repeat the same page for ever: the server's defect.
        if (token === cursor) {
          console.error(
            '[PENDING] the server answered the same pull cursor again - pull stopped, never looped'
          );
          throw new PendingPullIncompleteError(page.status, 'gateway');
        }
        cursor = token;
      };
      if (endHeader === '1') break;
      if (endHeader === '0') {
        if (nextCursor === undefined) {
          console.error(
            '[PENDING] the server said more rows follow (X-Pull-End: 0) but sent no X-Pull-Cursor - pull stopped'
          );
          throw new PendingPullIncompleteError(page.status, 'gateway');
        }
        advance(nextCursor);
        continue;
      }
      if (nextCursor !== undefined) {
        // A TOKEN WITH NO END MARKER IS AN ANOMALY, NEVER AN END (a proxy dropped one header, or a
        // cached answer lost it): accused, and the pull goes on from the token.
        console.error(
          '[PENDING] a page carried X-Pull-Cursor but no X-Pull-End - headers altered on the way? following the cursor, not ending'
        );
        advance(nextCursor);
        continue;
      }
      if (batch.length === 0) break;
      // NO MARKER AND NO TOKEN ON A PAGE WITH ROWS: the server does not speak the keyset form, or a
      // proxy stripped its headers. There is no date form to fall back to (removed once
      // `minClientVersion` passed the release carrying the cursor): the pull is INCOMPLETE, said
      // loudly, and the pages already handed on stay handed on.
      console.error(
        '[PENDING] a page with rows carried neither X-Pull-Cursor nor X-Pull-End - the server does not speak the keyset pull, or its headers were stripped; pull stopped'
      );
      throw new PendingPullIncompleteError(page.status, 'gateway');
    }

    return all;
  }

  private decodeKeyPackageBase64(keyPackageB64: string): Uint8Array {
    return fromBase64(keyPackageB64);
  }

  /**
   * Asks the server whether the named device is denylisted.
   *
   * Gates a destructive action on a server fact: the `device_revoked` control frame asks a device
   * to erase itself, and a frame is a message rather than an authority. Answers `false` when the
   * question cannot be reached - **a transport failure is not a verdict**, and erasing a device
   * because the network was down would be the worst possible reading of it.
   *
   * **AN OWNER'S REVOCATION ENDS THIS DEVICE'S SESSION, SO THE QUESTION IS OFTEN ASKED WITH A DEAD
   * CREDENTIAL** (DEV-2, 2026-10-25): the access token dies with the session, the token renewal is
   * refused - and that refusal is the server's answer, typed at its throw as
   * {@link SessionEndedByDeviceRevocationError} (`DEVICE_REVOKED_BY_OWNER`, recorded by core-service
   * when the revocation ended the session). That is `true` when the refusal names `userId:deviceId`,
   * and `false` when it names another device. Any other dead session is `false` here: it signs the
   * user out through the auth layer, and is no proof of a revocation.
   *
   * TAKES ITS IDS EXPLICITLY, unlike its neighbours that read `this.userId`, because the answer
   * decides whether a device erases itself and the ambient fields are `'unknown'` / `'pending'`
   * until `init()` has run. Asking about `unknown` would answer "not revoked" for a reason that
   * has nothing to do with revocation - a wrong answer no caller could see was wrong.
   */
  async isDeviceRevoked(userId: string, deviceId: string): Promise<boolean> {
    return (await this.revocationVerdict(userId, deviceId)) === 'revoked';
  }

  /**
   * {@link isDeviceRevoked} with its third answer told apart: `not-asked` (the session had ended, no
   * request left) is not `not-revoked` (the server answered no). Never rejects.
   */
  async revocationVerdict(userId: string, deviceId: string): Promise<RevocationVerdict> {
    try {
      const res = await this.f(
        `${this.historyUrl}/api/mls/devices/${encodeURIComponent(userId)}/${encodeURIComponent(deviceId)}/revoked`,
        { headers: await this.auth() }
      );
      if (!res.ok) {
        console.warn(`[MLS] revocation check answered ${res.status} - treated as NOT revoked`);
        return 'not-revoked';
      }
      const d = (await res.json()) as { revoked?: boolean };
      return d.revoked === true ? 'revoked' : 'not-revoked';
    } catch (e) {
      // ...AND ONLY WHEN THE REFUSAL NAMES THE DEVICE ASKED ABOUT: the session may be bound to an
      // id this install has since rotated away from, whose revocation says nothing about this one.
      if (e instanceof SessionEndedByDeviceRevocationError) {
        const mine = e.names(userId, deviceId);
        console.warn(
          mine
            ? '[MLS] revocation check: the server ended this session BECAUSE the device was revoked by its owner - revoked'
            : `[MLS] revocation check: the session ended by the revocation of ANOTHER device (${sanitizeForLog(e.revoked.deviceId)}) - not this one, not revoked`
        );
        return mine ? 'revoked' : 'not-revoked';
      }
      // A DEAD SESSION IS AN ANSWER OF THE AUTH LAYER, AND NOTHING WAS ASKED: the token was refused
      // before any request left (web readings of 2026-12-04: the check met the credential a
      // `device_revoked` frame had just ended). The auth layer signs the user out on it, and a
      // revocation that names this device was handled above, so this is neither a transport failure
      // nor an unexplained one. Classified by TYPE, said once at info.
      if (e instanceof SessionExpiredError) {
        console.info(
          '[MLS] revocation check not asked: the session has ended, the auth layer signs out - not a proof of revocation'
        );
        return 'not-asked';
      }
      console.warn(
        isTransportFailure(e)
          ? `[MLS] revocation check unreachable - treated as NOT revoked: ${String(e)}`
          : `[MLS] revocation check not answered - treated as NOT revoked: ${String(e)}`
      );
      return 'not-revoked';
    }
  }

  /**
   * Every MLS signature key a device has published, oldest first - what a Graine v2 endorsement is
   * checked against once the minter's device has left the key group's tree (channel-encryption
   * section 21.3).
   *
   * An empty list is an ANSWER ("this device endorsed nothing checkable") and `unanswered` is not:
   * an unreachable server says nothing about the device, and the caller must not refuse a seed for
   * ever on it.
   */
  async fetchDeviceSignatureKeys(userId: string, deviceId: string): Promise<DeviceSignatureKeys> {
    let res: Response;
    try {
      res = await this.f(
        `${this.historyUrl}/api/mls/devices/${encodeURIComponent(userId)}/${encodeURIComponent(deviceId)}/signature-keys`,
        { headers: await this.auth() }
      );
    } catch (e) {
      // Redacted BEFORE the cut: a failure may quote the url, which names the signer (requestPath.ts).
      return {
        kind: 'unanswered',
        detail: `unreachable: ${redactRequestText(String(e)).slice(0, 120)}`,
      };
    }
    if (!res.ok) return { kind: 'unanswered', detail: `HTTP ${res.status}` };
    try {
      const d = (await res.json()) as { keys?: unknown; firstSeen?: unknown };
      if (!Array.isArray(d.keys) || !d.keys.every((k) => typeof k === 'string')) {
        return { kind: 'unanswered', detail: 'a 200 with no key list in it' };
      }
      const keys = (d.keys as string[]).map((k) => fromBase64(k));
      if (!Array.isArray(d.firstSeen)) return { kind: 'keys', keys };
      // A malformed entry is dropped, never given a date: an undated key reads as OLD, the side
      // that announces nothing.
      const firstSeen: Array<{ key: Uint8Array; firstSeenAt: number }> = [];
      let dropped = 0;
      for (const entry of d.firstSeen as unknown[]) {
        const e = entry as { signatureKey?: unknown; firstSeenAt?: unknown };
        const at = typeof e?.firstSeenAt === 'string' ? Date.parse(e.firstSeenAt) : NaN;
        if (typeof e?.signatureKey !== 'string' || Number.isNaN(at)) {
          dropped++;
          continue;
        }
        firstSeen.push({ key: fromBase64(e.signatureKey), firstSeenAt: at });
      }
      if (dropped > 0) {
        // No device: this serves a VSS referent's check of a report's signer too (requestPath.ts).
        console.error(`[MLS] ${dropped} malformed key age(s) dropped`);
      }
      return { kind: 'keys', keys, firstSeen };
    } catch (e) {
      return { kind: 'unanswered', detail: `unreadable body: ${String(e).slice(0, 120)}` };
    }
  }

  /**
   * Fetches a single device's consumable KeyPackage (no 30-day list cutoff).
   * Used when pending invitations reference a device not returned by {@link fetchUserDevices}.
   *
   * ANSWERS IN THREE SHAPES AND NEVER IN `null` - see {@link DeviceKeyPackageAnswer} for the defect
   * that made the distinction load-bearing. A 404 is an ANSWER and carries the server's reason;
   * anything else - a 5xx, a gateway error, an unreachable network, a body that does not parse -
   * is `unanswered`, which establishes nothing about the device and must not be acted on.
   *
   * `peek` ASKS WHETHER THE DEVICE IS PUBLISHED WITHOUT CLAIMING ONE OF ITS PACKAGES: the server
   * answers its static row, and leaves the one-time pool alone. It refuses exactly when a claim
   * would: `expired` only once the static row elapsed AND no usable one-time package is left. A caller
   * that only reads the fact (an external join waiting on its own publication) must peek - a claim
   * spends a package nobody uses. A server predating `peek` ignores it and claims, as before.
   */
  async fetchDeviceKeyPackage(
    userId: string,
    deviceId: string,
    opts?: { peek?: boolean }
  ): Promise<DeviceKeyPackageAnswer> {
    // UNDER THE DEADLINE, because the wait of an external join reads this to learn whether its own
    // device is published: a hang here must be an `unanswered`, not a join that never ends.
    try {
      return await this.underDeadline('device-key-package', (signal) =>
        this.fetchDeviceKeyPackageOnce(userId, deviceId, signal, opts?.peek === true)
      );
    } catch (e) {
      if (e instanceof DeliveryDeadlineError) return { kind: 'unanswered', detail: e.message };
      throw e;
    }
  }

  private async fetchDeviceKeyPackageOnce(
    userId: string,
    deviceId: string,
    signal: AbortSignal,
    peek: boolean
  ): Promise<DeviceKeyPackageAnswer> {
    let res: Response;
    try {
      // A CLAIM spends a one-time package: it is never replayed (`keepOnPlugin`).
      const init: RoutedInit = { headers: await this.auth(), signal };
      if (!peek) init.keepOnPlugin = true;
      res = await this.f(
        `${this.historyUrl}/api/mls/devices/${encodeURIComponent(userId)}/${encodeURIComponent(deviceId)}/key-package${peek ? '?peek=1' : ''}`,
        init
      );
    } catch (e) {
      return { kind: 'unanswered', detail: `unreachable: ${String(e).slice(0, 120)}` };
    }

    if (res.status === 404) {
      // The reason is the server's, classified where it is known, and every delivery service since
      // 2026-09-16 sends one. A 404 WITHOUT one is therefore not the delivery service answering (a
      // proxy, a missing route): it establishes nothing about the device, so it is `unanswered`,
      // and the caller logs its `detail` (once per sweep). A reason this build does not know IS an
      // answer - a newer server refusing for a cause added after this build - so it is
      // `unrecognized`, which retires nothing (`refusalRetiresInvitation`). It is warned about ONCE
      // per reason for this client's life: every sweep meets it again, and the state change is
      // what a reader needs, not the heartbeat.
      const raw = (await readJsonBody<{ reason?: unknown }>(res, '[fetchDeviceKeyPackage]'))
        ?.reason;
      if (typeof raw !== 'string' || raw.length === 0) {
        return { kind: 'unanswered', detail: 'a 404 with no reason in it' };
      }
      if (
        raw === 'revoked' ||
        raw === 'unregistered' ||
        raw === 'expired' ||
        raw === 'lacks_conversation_kind'
      ) {
        return { kind: 'none', reason: raw };
      }
      const shown = sanitizeForLog(raw.slice(0, 40));
      if (!this.unknownKeyPackageReasonsWarned.has(shown)) {
        this.unknownKeyPackageReasonsWarned.add(shown);
        console.warn(
          `[MLS] key-package 404 names a reason this build does not know: ${shown} - nothing is retired on it`
        );
      }
      return { kind: 'none', reason: 'unrecognized' };
    }

    if (!res.ok) {
      return { kind: 'unanswered', detail: `HTTP ${res.status}` };
    }

    try {
      const d = await res.json();
      if (typeof d.keyPackage !== 'string' || typeof d.deviceId !== 'string') {
        // A 200 whose body is not a key package is the server failing to answer, not the device
        // failing to exist. Reading it as "absent" is what put this whole seam on the wrong side.
        return { kind: 'unanswered', detail: 'a 200 with no key package in it' };
      }
      return {
        kind: 'package',
        device: {
          keyPackage: this.decodeKeyPackageBase64(d.keyPackage),
          deviceId: d.deviceId,
          deviceName: typeof d.deviceName === 'string' ? d.deviceName : undefined,
          deviceOs: typeof d.deviceOs === 'string' ? d.deviceOs : undefined,
          deviceAppVersion: typeof d.deviceAppVersion === 'string' ? d.deviceAppVersion : undefined,
        },
      };
    } catch (e) {
      return { kind: 'unanswered', detail: `unreadable body: ${String(e).slice(0, 120)}` };
    }
  }

  /**
   * CLAIMS one KeyPackage from every active device of `userId` - for an adder about to add every
   * one of them, and nobody else: each answer DELETEs one one-time package per listed device on the
   * server. A caller that needs only the roster asks {@link listUserDevices}, which claims nothing.
   *
   * THROWS on transport/HTTP failure (network down, non-2xx): a `[]` must NEVER be
   * indistinguishable from a failure (see audit S2). Returns `[]` only for a genuine 200 with no
   * device. Best-effort callers (creation, KeyPackage fallback) opt in explicitly via
   * `.catch(() => [])`; the invitation path lets the error propagate so it never invites a
   * silent subset of members.
   *
   * **NEVER SHARED BETWEEN CALLERS.** A one-time package is spent by the first Welcome built on it, so
   * two adders handed the SAME answer (two groups created at once with one person, or a creation and
   * an admission) would build two Welcomes on one package, and the joiner would refuse the second
   * with `NoMatchingKeyPackage`. Each claim is its own request; only the peek is joined.
   */
  async fetchUserDevices(userId: string): Promise<
    Array<{
      keyPackage: Uint8Array;
      deviceId: string;
      /** The `userId` asked for, carried so an Add can check each package names this device. */
      userId: string;
      deviceName?: string;
      deviceOs?: string;
      deviceAppVersion?: string;
      /** The "Mes notes" capability its build stated (`SELF_CONVERSATION_VERSION`), 0 if none. */
      selfConversationVersion: number;
    }>
  > {
    const devices = await this.readUserDevices(userId, false);
    return devices.map((d) => ({
      keyPackage: this.decodeKeyPackageBase64(d.keyPackage),
      deviceId: d.deviceId,
      userId,
      deviceName: d.deviceName,
      deviceOs: d.deviceOs,
      deviceAppVersion: d.deviceAppVersion,
      selfConversationVersion: d.selfConversationVersion,
    }));
  }

  /**
   * The roster of `userId`'s active devices, read WITHOUT claiming any of their KeyPackages
   * (`?peek=1`): the settings count, the device panel, a device's name, the pre-claim at
   * registration. Same list, same refusals and the same throw contract as {@link fetchUserDevices}:
   * the server judges each device as a claim would - a device whose static row elapsed is still
   * listed while a usable one-time package is left - and only counts the pool, never takes from it.
   * No package is returned, because none was claimed for the caller to use.
   *
   * SIMULTANEOUS ASKERS SHARE ONE REQUEST (WP-W4), which a read may and a claim may not. The entry
   * lives as long as the request, so no answer is served older than the request a caller joined
   * (see {@link joinInFlight}). A server predating the peek ignores the query and claims, as every
   * client did before, so nothing needs a floor and nothing falls back.
   */
  async listUserDevices(userId: string): Promise<UserDeviceEntry[]> {
    return this.joinInFlight(`${userId}:devices:peek`, async () => {
      const devices = await this.readUserDevices(userId, true);
      return devices.map((d) => ({
        deviceId: d.deviceId,
        userId,
        deviceName: d.deviceName,
        deviceOs: d.deviceOs,
        deviceAppVersion: d.deviceAppVersion,
        selfConversationVersion: d.selfConversationVersion,
      }));
    });
  }

  /** `GET mls/devices/:userId`, claiming or peeking, with the optional metadata re-validated. */
  private async readUserDevices(
    userId: string,
    peek: boolean
  ): Promise<
    Array<{
      keyPackage: string;
      deviceId: string;
      deviceName?: string;
      deviceOs?: string;
      deviceAppVersion?: string;
      selfConversationVersion: number;
    }>
  > {
    // A CLAIM spends a one-time package of every device listed: never replayed (`keepOnPlugin`).
    const init: RoutedInit = { headers: await this.auth() };
    if (!peek) init.keepOnPlugin = true;
    const res = await this.f(
      `${this.historyUrl}/api/mls/devices/${encodeURIComponent(userId)}${peek ? '?peek=1' : ''}`,
      init
    );
    if (!res.ok) {
      throw await refusalFromResponse(
        res,
        peek ? 'listUserDevices failed' : 'fetchUserDevices failed'
      );
    }
    // Raw device rows as returned by the server (untyped JSON). Optional metadata fields
    // are re-validated with `typeof` below before being kept.
    const devices = (await res.json()) as Array<{
      keyPackage: string;
      deviceId: string;
      deviceName?: unknown;
      deviceOs?: unknown;
      deviceAppVersion?: unknown;
      selfConversationVersion?: unknown;
    }>;
    return devices.map((d) => ({
      keyPackage: d.keyPackage,
      deviceId: d.deviceId,
      deviceName: typeof d.deviceName === 'string' ? d.deviceName : undefined,
      deviceOs: typeof d.deviceOs === 'string' ? d.deviceOs : undefined,
      deviceAppVersion: typeof d.deviceAppVersion === 'string' ? d.deviceAppVersion : undefined,
      // A server before 056 states nothing: 0, the value of a build that knows nothing either.
      selfConversationVersion:
        typeof d.selfConversationVersion === 'number' ? d.selfConversationVersion : 0,
    }));
  }

  /**
   * Writes the device seats of `userId` in `groupId` once an accepted commit admitted them (and, for
   * a new group's creator, enrols them into its empty roster). Idempotent.
   *
   * THREE refusals are raised, typed by the server's code, and the rest are logged. `USER_BLOCKED`
   * and `REVIEW_COHORT_BOUNDARY` ({@link ReviewCohortBoundaryError}): the person may not be added, and
   * a group that pretended otherwise would show a member the server does not have. `MEMBER_NOT_ADMITTED` ({@link MemberNotAdmittedError}): no accepted commit admitted
   * them - a Decline or a departure came before the Add was decided - so the caller withholds the
   * Welcome. Every other non-2xx keeps the historical tolerance of this call, which callers up and
   * down the invite path rely on, logged: `f` resolves rather than throwing on a bad status.
   */
  async registerMember(groupId: string, userId: string): Promise<void> {
    try {
      const res = await this.f(`${this.historyUrl}/api/mls/groups/${groupId}/members`, {
        method: 'POST',
        headers: await this.auth({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ userId }),
      });
      if (res.ok) {
        // `{ status: 'added' }`: a portal's `200` enrolled nobody. Still swallowed below, as every
        // outcome but the typed refusals is (legacy-compatibility.md), but logged as what it is.
        assertAnsweredByApi(res, `POST /api/mls/groups/members (group ${groupId.slice(0, 8)})`);
        return;
      }
      // A non-2xx that is not our API's (a portal's 511, an edge's HTML page) is no answer from the
      // service: NotFromApiError, narrated below like any other request that got none.
      assertAnsweredByApi(res, `POST /api/mls/groups/members (group ${groupId.slice(0, 8)})`);
      const refusal = await refusalFromResponse(res, 'registerMember refused');
      if (refusal.code === 'USER_BLOCKED') throw new UserBlockedError(userId);
      if (refusal.code === REVIEW_COHORT_BOUNDARY_CODE) throw new ReviewCohortBoundaryError(userId);
      if (refusal.code === 'MEMBER_NOT_ADMITTED') throw new MemberNotAdmittedError(groupId, userId);
      console.error(`registerMember refused: group=${groupId} user=${userId} status=${res.status}`);
    } catch (e) {
      if (
        e instanceof UserBlockedError ||
        e instanceof ReviewCohortBoundaryError ||
        e instanceof MemberNotAdmittedError
      ) {
        throw e;
      }
      // NO ANSWER IS NOT A DEFECT OF THIS CALL: a phone whose resolver failed for a moment filed it
      // at ERROR beside real faults (owner's Android log, 2026-11-25). Narrated at WARN by its class,
      // tolerated like every other outcome here; anything else is a defect and keeps its stack.
      if (isTransportFailure(e)) {
        console.warn(
          `[MLS] registerMember got no answer for group ${groupId.slice(0, 8)} - the seats are not written (${e instanceof Error ? `${e.name}, ${transportFailureEvidence(e)}` : typeof e})`
        );
        return;
      }
      console.error('Failed to register member', e);
    }
  }

  /**
   * Registers this device on the delivery service with its initial KeyPackage and metadata.
   *
   * Answers whether the service HOLDS a push registration for this device (`pushRegistered`), or
   * `null` from a service that does not say - the fact `reconcilePushRegistration` acts on.
   */
  async registerDeviceKeyPackage(params: {
    keyPackageBase64: string;
    /**
     * When this package stops being usable, seconds since the epoch, read off its own MLS
     * `Lifetime` at mint time - see `DatedKeyPackage`. Sent as ISO 8601 because the column is a
     * timestamp and the server must not have to know this unit.
     */
    notAfterSecs: number;
    deviceName?: string;
    deviceOs: string;
    deviceAppVersion?: string;
    /**
     * The device-composed push title capability this build states (see
     * {@link COMPOSED_TITLES_VERSION_NATIVE}); REQUIRED so no caller can forget to state 0.
     */
    composedTitlesVersion: number;
    /**
     * What this install's push registration last came to (`pushOutcomeForReport`), printed by the
     * server when it holds no registration for the device. Native only; the web registers none.
     */
    pushOutcome?: string;
    /**
     * What the OS lets this install's notifications do (`notificationStateReport`), stored with the
     * device and counted by the daily coverage. Absent = unknown, which the server never reads as granted.
     */
    notificationState?: object;
  }): Promise<{ pushRegistered: boolean | null }> {
    return await this.underDeadline('register-device', async (signal) => {
      const response = await this.f(`${this.historyUrl}/api/mls/register-device`, {
        method: 'POST',
        signal,
        headers: await this.auth({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          userId: this.userId,
          deviceId: this.deviceId,
          keyPackage: params.keyPackageBase64,
          notAfter: new Date(params.notAfterSecs * 1000).toISOString(),
          ...(params.deviceName ? { deviceName: params.deviceName } : {}),
          deviceOs: params.deviceOs,
          ...(params.deviceAppVersion ? { deviceAppVersion: params.deviceAppVersion } : {}),
          ...(params.pushOutcome ? { pushOutcome: params.pushOutcome } : {}),
          ...(params.notificationState ? { notificationState: params.notificationState } : {}),
          // THIS BUILD KNOWS "MES NOTES": stated on every registration, so the server seats this
          // device in the account's self group and Welcomes it (server migration 056).
          selfConversationVersion: SELF_CONVERSATION_VERSION,
          // STATED ON EVERY REGISTRATION, 0 included: the server writes it each time, so a reinstalled
          // older build reads 0 again (migration 243).
          composedTitlesVersion: params.composedTitlesVersion,
        }),
      });

      if (!response.ok) {
        // REFUSALS NO RETRY CAN FIX, classified HERE because downstream they are one sentence.
        // 403 + a banned id: a fresh id if its own install retired it, a wipe if its owner revoked
        // it (`classifyRevokedDeviceRefusal`).
        // 400 + DEVICE_LIMIT_REACHED: the ACCOUNT is full, and the cure is a person deleting a device.
        const revoked = await classifyRevokedDeviceRefusal(response, this.deviceId);
        if (revoked) throw revoked;
        if (response.status === 400) {
          const body = await readJsonBody<{ code?: string; max?: number }>(
            response.clone(),
            '[deviceBinding]'
          );
          if (body?.code === 'DEVICE_LIMIT_REACHED') {
            throw new DeviceLimitReachedError(typeof body.max === 'number' ? body.max : null);
          }
        }
        throw await refusalFromResponse(response, 'Failed to publish KeyPackage');
      }
      // A portal's 2xx registered nothing: no answer, never a registration.
      const body = (await readApiJson(response, 'POST /api/mls/register-device', signal)) as {
        push?: { registered?: unknown };
      } | null;
      const held = body?.push?.registered;
      return { pushRegistered: typeof held === 'boolean' ? held : null };
    });
  }

  /**
   * Uploads a batch of one-time prekeys (OTKP) to replenish the server-side prekey pool.
   *
   * **EACH ROW CARRIES ITS OWN EXPIRY, `{ keyPackage, notAfter }`, THE ONLY SHAPE THE SERVER
   * ACCEPTS.** The server cannot parse an MLS KeyPackage, so until 2026-09-16 it stored an opaque
   * string and could not tell an elapsed package from a fresh one - it served expired ones, and a
   * join built on one fails with `LifetimeError(Expired)` for ever.
   */
  async publishKeyPackages(packages: DatedKeyPackage[]): Promise<void> {
    const keyPackages = packages.map((kp) => ({
      keyPackage: this.uint8ToB64(kp.bytes),
      notAfter: new Date(kp.notAfterSecs * 1000).toISOString(),
    }));
    await this.underDeadline('publish-key-packages', async (signal) => {
      const response = await this.f(`${this.historyUrl}/api/mls/register-device/prekeys`, {
        method: 'POST',
        signal,
        headers: await this.auth({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          userId: this.userId,
          deviceId: this.deviceId,
          keyPackages,
        }),
      });
      if (!response.ok) {
        // The same banned-id refusal as `register-device`, typed the same way.
        const revoked = await classifyRevokedDeviceRefusal(response, this.deviceId);
        if (revoked) throw revoked;
        throw await refusalFromResponse(response, 'Failed to publish key packages');
      }
      // A portal's 2xx published nothing: no answer, so the pool is asked about again.
      assertAnsweredByApi(response, 'POST /api/mls/register-device/prekeys');
    });
  }

  /** Updates display metadata (name, OS, app version) for a device. */
  async updateDeviceMetadata(
    userId: string,
    deviceId: string,
    metadata: {
      deviceName?: string;
      deviceOs?: string;
      deviceAppVersion?: string;
      notificationState?: object;
    }
  ): Promise<{
    status: string;
    deviceName: string | null;
    deviceOs: string | null;
    deviceAppVersion: string | null;
  }> {
    const response = await this.f(
      `${this.historyUrl}/api/mls/devices/${encodeURIComponent(userId)}/${encodeURIComponent(deviceId)}/metadata`,
      {
        method: 'PATCH',
        headers: await this.auth({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(metadata),
      }
    );
    if (!response.ok) {
      throw await refusalFromResponse(response, 'Failed to update device metadata');
    }
    return await response.json();
  }

  /**
   * Delivers an MLS Welcome (and optional ratchet tree) to ONE device, `targetUserId:targetDeviceId`.
   *
   * THE DEVICE IS REQUIRED: a Welcome is built on the package one device published, so it can only
   * ever be addressed to that device. Every caller (the Add's sender, the pending sweep, the
   * `welcome_request` answer, the admission, the owed-Welcome drain) knows it; a fan-out to the
   * account's roster had no caller left and was deleted (2026-11-06).
   *
   * @returns whether the server can address the device a history answer now
   *   ({@link WelcomeAddressability}), or `null` when its answer did not say.
   */
  async sendWelcome(
    welcomeBytes: Uint8Array,
    targetUserId: string,
    groupId: string,
    targetDeviceId: string,
    ratchetTreeBytes?: Uint8Array
  ): Promise<WelcomeAddressability | null> {
    const response = await this.f(`${this.historyUrl}/api/mls/welcome`, {
      method: 'POST',
      headers: await this.auth({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        targetDeviceId,
        targetUserId,
        senderUserId: this.userId,
        welcomePayload: this.uint8ToB64(welcomeBytes),
        ratchetTreePayload: ratchetTreeBytes ? this.uint8ToB64(ratchetTreeBytes) : undefined,
        groupId,
      }),
    });
    // The refusals a sender must act on, typed at the throw from the server's code.
    if (response.status === 403) {
      const refusal = await refusalFromResponse(response, 'Welcome delivery');
      if (refusal.code === 'WELCOME_TARGET_NOT_MEMBER') {
        throw new WelcomeTargetNotMemberError(groupId, targetUserId, targetDeviceId);
      }
    }
    if (response.status === 404) {
      const refusal = await refusalFromResponse(response, 'Welcome delivery');
      if (refusal.code === 'WELCOME_TARGET_UNKNOWN') {
        throw new WelcomeTargetUnknownError(groupId, targetUserId, targetDeviceId);
      }
    }
    await assertOkMlsDeliveryResponse(
      response,
      `Welcome delivery to ${targetUserId}:${targetDeviceId} (group ${groupId})`
    );
    // THE WELCOME IS STORED from here: a body that cannot be read loses only the addressability,
    // which is then "not said" - the join push is sent and the server's own check decides. A 2xx
    // JSON answer whose body cannot be read is a server or proxy defect, said at error.
    let answered: unknown;
    try {
      answered = await response.json();
    } catch (e) {
      console.error(
        `[DELIVERY] Welcome to ${targetDeviceId} in ${groupId.slice(0, 8)}... stored, but its answer could not be read - its addressability is not known:`,
        e
      );
      return null;
    }
    return parseWelcomeAddressability(
      answered,
      `Welcome to ${targetDeviceId} in ${groupId.slice(0, 8)}...`
    );
  }

  /**
   * Submits a staged MLS commit in one atomic server round-trip (`POST /api/mls/commit`): the
   * server validates the epoch (strict `baseEpoch == activeEpoch` under a Redis lock), and on
   * accept records it in the epoch-indexed commit-log (rung-1 replay backbone) AND fans it out to
   * members, skipping `excludeDeviceIds`. Returns the raw validation result so the caller merges
   * locally on accept / rolls back the staged commit on reject. Throws only on transport/HTTP
   * failure (not on a business reject). [[C7]]
   *
   * `groupInfoBase64` carries the external-join base for the epoch this commit CREATES
   * (`baseEpoch + 1`), and the server stores it in the same transaction as the epoch advance. Every
   * caller supplies it: the external join exports it from its applied instance, a staged add/remove
   * takes the GroupInfo OpenMLS built with the commit (COMM-22,
   * `docs/wiki/protocols/mls-protocol.md`). Only a legacy client omits it.
   *
   * `admits` names the devices this commit ADDS to the tree. The server records each `pending` at
   * the epoch the commit creates, in the same transaction as the advance, which makes it a recipient
   * of every frame sealed from then on while its Welcome waits for it (channel-encryption section
   * 20). Only a staged Add has any.
   *
   * `removes` names whom this commit REMOVES - a person, or one device of theirs. Their device rows
   * were deleted by the server's half of the removal, which ran first, so the server queues the
   * commit to the devices it parted for exactly these (`partingKey`, server side): the removed
   * devices receive the commit that removes them. Only a staged Remove has any.
   *
   * `invitationSeatGeneration` is the seat generation a member's invitation read with its roster
   * baseline ({@link getGroupRosterAtGeneration}): the gate orders every Decline and removal of the
   * people this Add admits against it, so one made after the member decided holds and one made
   * before does not. Only the Add of a member's invitation has one.
   *
   * `welcome` is the Welcome of the ONE device the commit adds, with the tree of the epoch the commit
   * creates ({@link InlineWelcome}): the server holds its target to the Welcome's bar before the
   * epoch moves and stores it in the transaction that advances it, so an accepted Add always has its
   * Welcome queued. The Welcome's own request after the accept then finds that row and answers the same.
   */
  async submitCommit(
    groupId: string,
    baseEpoch: number,
    protoBase64: string,
    excludeDeviceIds?: string[],
    groupInfoBase64?: string,
    admits?: Array<{ userId: string; deviceId: string }>,
    removes?: CommitRemoval[],
    invitationSeatGeneration?: number,
    afterDrain?: boolean,
    welcome?: InlineWelcome
  ): Promise<{
    accepted: boolean;
    reason?: string;
    currentEpoch?: number;
    newEpoch?: number;
    /** True when the gate had ALREADY accepted these exact bytes: a resubmission, answered again. */
    duplicate?: boolean;
    /** The declared admits an ACCEPTED commit did not record, each with why ({@link RefusedAdmit}). */
    refusedAdmits?: RefusedAdmit[];
    /** A refusal `admit_refused` only: the people the gate may not admit (`refusedAdmits`). */
    userIds?: string[];
    /** A key group's `admit_refused` only: why each person is refused (`userIds` stays beside it). */
    refused?: Array<{ userId: string; reason: string }>;
    /** A refusal `admit_redundant` only: the devices whose seat already holds the Add's answer. */
    devices?: Array<{ userId: string; deviceId: string; cause?: string }>;
  }> {
    // UNDER THE `write` HEAD DEADLINE (`requestDeadline.ts`: 30 s plus the time the body needs to
    // leave), because a commit transaction awaits this while it HOLDS THE MLS MUTEX, from its stage to
    // its merge: everything exclusive of it - a catch-up, a Welcome, another commit, the committing
    // group's own frames - waits for as long as this does, and the periodic leaf refresh makes an
    // unasked commit ordinary. (The drain's frames of OTHER groups borrow the mutex meanwhile since
    // DUP-6, `MlsPerGroupScheduler.lendMlsLockWhile`; an external join posts outside the mutex.)
    // Unbounded, a POST hung on a half-open connection or a captive portal held all of that for as
    // long as the engine tolerated. The expiry is a `RequestDeadlineError`, a
    // transport failure: NO ANSWER, never a refusal, because the gate may have accepted. The callers
    // already read it that way - `runCommitTransaction` resubmits the same bytes and KEEPS the stage
    // as unknown while no answer comes (`CommitOutcomeUnknownError`), and the next resubmission
    // decides, an accepted commit being answered as a duplicate.
    const res = await this.trackedFetch(
      this.f,
      `${this.historyUrl}/api/mls/commit`,
      {
        method: 'POST',
        headers: await this.auth({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(
          packWhenOverBudget(
            {
              groupId,
              deviceId: this.deviceId,
              baseEpoch,
              proto: protoBase64,
              senderId: this.userId,
              ...(excludeDeviceIds?.length ? { excludeDeviceIds } : {}),
              ...(groupInfoBase64 ? { groupInfo: groupInfoBase64 } : {}),
              ...(admits?.length ? { admits } : {}),
              ...(removes?.length ? { removes } : {}),
              ...(invitationSeatGeneration !== undefined ? { invitationSeatGeneration } : {}),
              ...(afterDrain ? { afterDrain: true } : {}),
              ...(welcome ? { welcome } : {}),
            },
            'submitCommit'
          )
        ),
      },
      { requestClass: 'write' }
    );
    if (!res.ok) {
      throw await refusalFromResponse(res, 'Commit submission HTTP error');
    }
    // A 2xx that is not the gate's JSON is NO ANSWER (`NotFromApiError`, a transport failure): a
    // portal's page must never be read as a verdict, and the caller already keeps the stage and
    // resubmits the same bytes on a transport failure until the gate itself answers.
    return (await readApiJson(res, `POST /api/mls/commit (group ${groupId.slice(0, 8)})`)) as {
      accepted: boolean;
      reason?: string;
      currentEpoch?: number;
      newEpoch?: number;
      duplicate?: boolean;
      refusedAdmits?: RefusedAdmit[];
      userIds?: string[];
      refused?: Array<{ userId: string; reason: string }>;
      devices?: Array<{ userId: string; deviceId: string; cause?: string }>;
    };
  }

  /**
   * When the server ACCEPTED the commit of `groupId` built on `baseEpoch`
   * (`GET /api/mls/commits/:groupId/accepted-at`, members only), as a {@link ServerInstant}.
   * Throws when the server gave no answer about the commit (transport, 5xx, 429).
   */
  async fetchCommitAcceptedAt(groupId: string, baseEpoch: number): Promise<ServerInstant> {
    const res = await this.f(
      `${this.historyUrl}/api/mls/commits/${encodeURIComponent(groupId)}/accepted-at?baseEpoch=${baseEpoch}`,
      { headers: await this.auth() }
    );
    const answer = await readServerInstant(res, 'acceptedAt');
    if (!answer) throw await refusalFromResponse(res, 'Commit accepted-at HTTP error');
    return answer;
  }

  /**
   * When THIS device's own seat in `groupId` was removed (`GET /api/mls/groups/:groupId/own-removal`,
   * read of the requester's own rows, so a removed device may ask), as a {@link ServerInstant}.
   * Throws when the server gave no answer (transport, 5xx, 429).
   */
  async fetchOwnRemovalAt(groupId: string): Promise<ServerInstant> {
    const res = await this.f(
      `${this.historyUrl}/api/mls/groups/${encodeURIComponent(groupId)}/own-removal`,
      { headers: await this.auth() }
    );
    const answer = await readServerInstant(res, 'removedAt');
    if (!answer) throw await refusalFromResponse(res, 'Own removal HTTP error');
    return answer;
  }

  /**
   * Rung-1 replay: fetches the ordered, CONTIGUOUS commits the local client missed
   * (`baseEpoch >= sinceEpoch`) so it can apply them and catch up instead of dropping state
   * (`GET /api/mls/commits/:groupId`). `activeEpoch` is the epoch to reach after replay.
   *
   * Two terminating answers, rung-2 (re-Welcome) owed on either: `belowFloor` when the intermediate
   * commits were pruned, `gapAt` when an epoch inside the range was never recorded - `commits` then
   * carries only the applicable prefix, and nothing past `gapAt` is reachable.
   */
  async fetchCommitsSince(
    groupId: string,
    sinceEpoch: number
  ): Promise<{
    commits: Array<{ baseEpoch: number; proto: string }>;
    activeEpoch: number;
    belowFloor: boolean;
    gapAt?: number;
  }> {
    const res = await this.f(
      `${this.historyUrl}/api/mls/commits/${encodeURIComponent(groupId)}?sinceEpoch=${sinceEpoch}`,
      { headers: await this.auth() }
    );
    if (!res.ok) {
      // Only the delivery service's own JSON 403 says "not a member" (the roster gate); an edge page says
      // nothing. Typed here so the gap arm can ask the server's removal record instead of retrying.
      if (res.status === 403 && (await refusalOrigin(res)) === 'gateway') {
        throw new NotAGroupMemberError(groupId);
      }
      throw await refusalFromResponse(res, 'Commit replay HTTP error');
    }
    return res.json();
  }

  /**
   * External-join base (Phase 4): fetches the latest stored GroupInfo for `groupId` so an authorized
   * member lacking MLS state can build an external commit to (re)join. Membership-gated server-side.
   * Returns null when no GroupInfo has been stored yet (caller falls back to a peer welcome_request).
   *
   * A 403 IS RAISED AS {@link NotAGroupMemberError}, for the reason it is on `getGroupMembers` next
   * door and with a sharper consequence. This endpoint is gated on a `dm_group_members` row, so the
   * status is the server answering the question the recovery seam is actually asking - and until it
   * was typed, that answer was flattened into `null` by the one caller and read as "nothing stored
   * yet", which is the state you retry. A group we had LEFT was therefore chased for as long as it
   * existed: one 403 and one broadcast asking to be re-added, every minute, terminating only if
   * somebody else happened to delete the group (GRP-6, 2026-08-24).
   *
   * Every other non-2xx stays unclassified, because none of them says anything about membership.
   */
  async fetchGroupInfo(
    groupId: string,
    deviceId?: string
  ): Promise<{
    groupInfo: string;
    baseEpoch: number;
    activeEpoch: number;
    seat?: DistributionSeat;
  } | null> {
    const query = deviceId ? `?deviceId=${encodeURIComponent(deviceId)}` : '';
    const res = await this.f(
      `${this.historyUrl}/api/mls/group-info/${encodeURIComponent(groupId)}${query}`,
      { headers: await this.auth() }
    );
    // ORIGIN FIRST: only the delivery service's JSON 403 says "not a member" (a caller retires the
    // conversation on it); an edge's HTML 403 (a WAF ban page) says nothing about membership.
    if (res.status === 403 && (await refusalOrigin(res)) === 'gateway') {
      throw new NotAGroupMemberError(groupId);
    }
    const awaiting = await awaitingAdmissionFrom(res, groupId);
    if (awaiting) throw awaiting;
    if (!res.ok) {
      throw await refusalFromResponse(res, 'GroupInfo fetch HTTP error');
    }
    // A 2xx that is not the API's JSON is no answer (`NotFromApiError`), never "no base". The server
    // spells "nothing stored" `{ groupInfo: null }` - a bare `null` used to leave it as an empty,
    // untyped body that no reader can tell from a portal's.
    const data = (await readApiJson(
      res,
      `GET /api/mls/group-info (group ${groupId.slice(0, 8)})`
    )) as {
      groupInfo?: unknown;
      baseEpoch: number;
      activeEpoch?: unknown;
      seat?: unknown;
    } | null;
    if (!data || typeof data.groupInfo !== 'string') return null;
    // The asking device's seat, read by the server after the base; absent from an older server or
    // a request that named no device, which the caller reads as unknown.
    const seat = parseSeat(data.seat);
    // `activeEpoch` defaults to the base, never to 0: an older server that does not send it must
    // read as "nothing known to be stale", where 0 would call every published base stale.
    return {
      groupInfo: data.groupInfo,
      baseEpoch: data.baseEpoch,
      activeEpoch: typeof data.activeEpoch === 'number' ? data.activeEpoch : data.baseEpoch,
      ...(seat ? { seat } : {}),
    };
  }

  /**
   * Refreshes the stored GroupInfo for `groupId` (the committer calls this after each accepted commit;
   * a new group's first member-add is itself a commit). Membership-gated and monotonic server-side
   * (a lower baseEpoch is ignored).
   *
   * `stored: false` is the monotonic rule declining a base that is not newer, or an insert lost to
   * a concurrent first publish - both legitimate outcomes, neither a failure. A refresh may ignore
   * it; the caller initialising a group must not. `refused: 'base-ahead-of-group'` is the one
   * refusal that names its cause: the base's epoch is above the group's, and the stored base never
   * runs ahead of the group - read from the server's typed field, never from a message.
   */
  async storeGroupInfo(
    groupId: string,
    groupInfoBase64: string,
    baseEpoch: number
  ): Promise<BaseStoreAnswer> {
    const res = await this.f(
      `${this.historyUrl}/api/mls/group-info/${encodeURIComponent(groupId)}`,
      {
        method: 'POST',
        headers: await this.auth({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ groupInfo: groupInfoBase64, baseEpoch }),
      }
    );
    if (!res.ok) {
      throw await refusalFromResponse(res, 'GroupInfo store HTTP error');
    }
    // A 2xx that is not the API's JSON is no answer (`NotFromApiError`), never `stored: false`: the
    // monotonic rule did not decline anything, the request never reached it.
    return readBaseStoreAnswer(
      await readApiJson(res, `POST /api/mls/group-info (group ${groupId.slice(0, 8)})`)
    );
  }

  /**
   * Acquires a distributed Redis lock to serialise concurrent `addMember` commits on `groupId`.
   *
   * How long the lock lives is the SERVER's to decide (`ADD_LOCK_TTL_SEC`, sized on this client's
   * own worst case: bulk add + state persist + validated commit + the Welcome loop, H1).
   *
   * @returns taken, with the TOKEN its release must name (absent from a server that predates it); or
   *   refused, with how long the holder's lock has left (`retryAfterMs`, the server's `PTTL`) - absent
   *   when the server predates it, or when it did not answer at all, which is never read as "held".
   */
  async acquireAddLock(groupId: string): Promise<AddLockAnswer> {
    try {
      const res = await this.f(`${this.historyUrl}/api/mls/add-lock`, {
        method: 'POST',
        headers: await this.auth({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ groupId, deviceId: this.deviceId }),
      });
      if (!res.ok) {
        console.warn(
          `[ADD_LOCK] ${groupId.slice(0, 8)}... the acquire was answered ${res.status} - not taken, and not known to be held`
        );
        return { acquired: false, retryAfterMs: undefined, answered: false };
      }
      const data = (await res.json()) as {
        acquired?: unknown;
        token?: unknown;
        retryAfterMs?: unknown;
      };
      if (data.acquired === true) {
        return { acquired: true, token: typeof data.token === 'string' ? data.token : undefined };
      }
      return {
        acquired: false,
        answered: true,
        retryAfterMs: typeof data.retryAfterMs === 'number' ? data.retryAfterMs : undefined,
      };
    } catch (e) {
      // Fail-safe: cannot prove the lock was acquired → assume not acquired. Returning true here
      // would allow concurrent commits if Redis is temporarily unavailable, which would fragment
      // epochs and desync local WASM states.
      console.warn(
        `[ADD_LOCK] ${groupId.slice(0, 8)}... the acquire got no answer - not taken, and not known to be held: ${String(e).slice(0, 120)}`
      );
      return { acquired: false, retryAfterMs: undefined, answered: false };
    }
  }

  /**
   * Renews the acquisition of the add-lock `token` names to a full lifetime (`PATCH mls/add-lock`).
   * Non-throwing.
   *
   * @returns `true`/`false` when the server ANSWERED (renewed, or the acquisition is gone), and
   *   `undefined` when it did not - which says nothing about the lock.
   */
  async renewAddLock(groupId: string, token: string): Promise<boolean | undefined> {
    try {
      const res = await this.f(`${this.historyUrl}/api/mls/add-lock`, {
        method: 'PATCH',
        headers: await this.auth({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ groupId, deviceId: this.deviceId, token }),
      });
      if (!res.ok) {
        console.warn(
          `[ADD_LOCK] ${groupId.slice(0, 8)}... the renew was answered ${res.status} - the lock's lifetime is unchanged`
        );
        return undefined;
      }
      const data = (await res.json()) as { renewed?: unknown };
      return data.renewed === true;
    } catch (e) {
      console.warn(
        `[ADD_LOCK] ${groupId.slice(0, 8)}... the renew got no answer - the lock's lifetime is unchanged: ${String(e).slice(0, 120)}`
      );
      return undefined;
    }
  }

  /**
   * Releases the acquisition of the add-lock `token` names (`undefined`: the legacy owner-only
   * release, for a server that returned no token). Non-throwing.
   *
   * @returns whether the server answered the release. `false` means the lock may still be up on the
   *   server for its whole TTL - the caller keeps its marker (`addLockMarkers.ts`), and the next
   *   acquire sends it again.
   *
   * `owed` marks the release a page sends for an acquisition it never saw released (its durable
   * marker, before acquiring again): the server ends its `[RELEASE_LOCK]` line ` owed=true`, the one
   * thing that tells that `released=false` from a slow Add whose TTL ran out under it.
   */
  async releaseAddLock(
    groupId: string,
    token: string | undefined,
    opts: { owed?: true } = {}
  ): Promise<boolean> {
    try {
      const res = await this.f(`${this.historyUrl}/api/mls/add-lock`, {
        method: 'DELETE',
        headers: await this.auth({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          groupId,
          deviceId: this.deviceId,
          ...(token ? { token } : {}),
          ...(opts.owed ? { owed: true } : {}),
        }),
      });
      if (res.ok) return true;
      console.warn(
        `[ADD_LOCK] ${groupId.slice(0, 8)}... the release was answered ${res.status} - the lock may still be held`
      );
      return false;
    } catch (e) {
      console.warn(
        `[ADD_LOCK] ${groupId.slice(0, 8)}... the release got no answer - the lock may still be held: ${String(e).slice(0, 120)}`
      );
      return false;
    }
  }

  /**
   * Creates a new group row on the delivery service and returns the assigned `groupId`. A `null`
   * name (an unnamed group) sends no `name` at all, and the row's column stays NULL.
   */
  async createRemoteGroup(
    name: string | null,
    isGroup: boolean,
    kind: 'conversation' | 'self' = 'conversation',
    opts: { replaceUnheld?: boolean } = {}
  ): Promise<string> {
    const res = await this.f(`${this.historyUrl}/api/mls/groups`, {
      method: 'POST',
      headers: await this.auth({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        ...(name !== null ? { name } : {}),
        createdBy: this.userId,
        isGroup,
        creatorDeviceId: this.deviceId,
        ...(kind === 'self' ? { kind } : {}),
        ...(kind === 'self' && opts.replaceUnheld === true ? { replaceUnheld: true } : {}),
      }),
    });
    // A notes conversation already live for this account: an ANSWER, typed at the throw with the
    // facts the caller decides on, and never logged as a failure - it is the expected answer of a
    // second device. A 409 without them is a server this build cannot read, and fails below.
    if (res.status === 409 && kind === 'self') {
      const body = await readJsonBody<{
        code?: unknown;
        groupId?: unknown;
        otherHolders?: unknown;
      }>(res, '[MLS] createRemoteGroup');
      if (
        body?.code === 'SELF_CONVERSATION_EXISTS' &&
        typeof body.groupId === 'string' &&
        typeof body.otherHolders === 'number'
      ) {
        throw new SelfConversationExistsError(body.groupId, body.otherHolders);
      }
      console.error('[MLS] createRemoteGroup: a self 409 without its facts', body?.code);
      throw new Error('Failed to create remote group');
    }
    // A 1:1 the caller already holds live with this peer: an ANSWER, typed at the throw and never
    // logged as a failure (a racing second creation's expected outcome).
    if (res.status === 409 && kind === 'conversation') {
      const body = await readJsonBody<{ code?: unknown; groupId?: unknown }>(
        res,
        '[MLS] createRemoteGroup'
      );
      if (body?.code === 'DIRECT_CONVERSATION_EXISTS' && typeof body.groupId === 'string') {
        throw new DirectConversationExistsError(body.groupId);
      }
    }
    if (!res.ok) {
      console.error('[MLS] createRemoteGroup failed', res.status);
      throw new Error('Failed to create remote group');
    }
    const data = (await res.json()) as { groupId: string; kind?: unknown };
    // A SERVER THAT DOES NOT ECHO `kind: 'self'` WROTE AN ORDINARY GROUP: one older than migration
    // 056 drops the field it does not know. Tagging that row "Mes notes" here would make this device
    // disagree with every other one about which group holds the notes.
    if (kind === 'self' && data.kind !== 'self') {
      console.error(
        `[MLS] createRemoteGroup: asked for "Mes notes", the server wrote ${String(data.groupId).slice(0, 8)}... as kind=${String(data.kind)} - a server older than the self kind`
      );
      throw new SelfConversationUnsupportedError(data.groupId);
    }
    return data.groupId;
  }

  /**
   * Returns the number of one-time prekeys still available for this device on the server.
   *
   * A request that EXCEEDED ITS DEADLINE IS NOT A ZERO: it throws {@link DeliveryDeadlineError} and
   * fails the round, because reading it as `0` made both platforms mint and publish a full pool of
   * fifty against a server that never answered - the deadline would have become a heal.
   *
   * NOR IS ANY OTHER COUNT NOBODY GAVE, and it is said by its caller, once
   * (`BaseMlsService.oneTimePackagesNeeded`): {@link PrekeyCountUnreadableError}, typed at the throw
   * by its {@link PrekeyCountUnreadableError.reason}. Each case was read as `0` until 2026-11-25, and
   * a phone whose resolver failed for a moment minted fifty bundles it could not even publish
   * (owner's Android log). A verdict on the session (a dead refresh cookie, a sign-out) and a defect
   * of ours pass as they came.
   */
  async fetchPrekeyCount(): Promise<number> {
    try {
      return await this.underDeadline('prekey-count', async (signal) => {
        const res = await this.f(
          `${this.historyUrl}/api/mls/devices/${this.userId}/${this.deviceId}/prekeys/count`,
          { headers: await this.auth(), signal }
        );
        if (!res.ok) throw new PrekeyCountUnreadableError('status', res.status);
        // The BODY READ and the PARSE are two facts: a body the link lost on its way is no answer
        // (`transport`), a body that arrived and is not JSON is an answer we cannot read (`malformed`).
        let text: string;
        try {
          text = await res.text();
        } catch (e) {
          throw new PrekeyCountUnreadableError('transport', null, e);
        }
        let data: { count?: unknown } | null;
        try {
          data = JSON.parse(text) as { count?: unknown } | null;
        } catch (e) {
          if (e instanceof SyntaxError) throw new PrekeyCountUnreadableError('malformed', null, e);
          throw e;
        }
        if (typeof data?.count !== 'number') throw new PrekeyCountUnreadableError('malformed');
        return data.count;
      });
    } catch (e) {
      if (e instanceof DeliveryDeadlineError || e instanceof PrekeyCountUnreadableError) throw e;
      if (isTransportFailure(e)) throw new PrekeyCountUnreadableError('transport', null, e);
      // The service answered 401 and the token renewal failed: an ANSWER, and no count.
      if (e instanceof DeliveryRenewalFailedError) {
        throw new PrekeyCountUnreadableError('status', e.status, e);
      }
      // Anything else - a verdict on the session, a defect of ours - passes as it came.
      throw e;
    }
  }

  /**
   * Purges server-side one-time prekeys for this device, and returns the ones it removed.
   *
   * THE PAYLOADS ARE THE POINT, and the caller cannot derive them. A row this call deletes was
   * still in the pool, which is the same as never having been handed out - so its private bundle
   * is provably dead and may be dropped locally. A row absent for any OTHER reason may be absent
   * because a peer is about to send the Welcome built on it, which is why nothing on the client
   * may reason from "the server does not list it". See `MlsManager::forget_key_packages`.
   *
   * THE FAILURE IS NO LONGER SWALLOWED. This was `.catch(() => {})`, so a purge that never reached
   * the server was indistinguishable from one that emptied the pool - and the caller went straight
   * on to mint fifty more against a pool it had not actually cleared. An empty list is what a
   * failure returns, because there is then nothing the device may safely forget, and the line
   * accuses so the leak coming back has a witness.
   *
   * @returns the base64 KeyPackages the server deleted; empty if the call failed or the pool was
   */
  async deleteAllOneTimePrekeys(): Promise<string[]> {
    try {
      return await this.underDeadline('prekey-purge', async (signal) => {
        const res = await this.f(
          `${this.historyUrl}/api/mls/devices/${encodeURIComponent(this.userId)}/${encodeURIComponent(this.deviceId)}/prekeys`,
          { method: 'DELETE', headers: await this.auth(), signal }
        );
        if (!res.ok) {
          console.warn(`[MLS] prekey purge refused with ${res.status}; nothing may be forgotten`);
          return [];
        }
        const data = await res.json();
        const list = Array.isArray(data?.keyPackages) ? data.keyPackages : [];
        return list.filter((k: unknown): k is string => typeof k === 'string' && k.length > 0);
      });
    } catch (e) {
      // A DEADLINE IS ACCUSED, not demoted to the warning an unreachable server earns: the caller
      // goes on to mint against a pool this call did not clear, and a hang is the cause to find.
      const log = e instanceof DeliveryDeadlineError ? console.error : console.warn;
      log('[MLS] prekey purge did not reach the server:', String(e).slice(0, 200));
      return [];
    }
  }

  /**
   * Lists the one-time prekeys published by this device (id + decoded payload) so the
   * client can locally validate which ones it still owns a private key for. Returns `[]` on error.
   */
  async listOwnPrekeys(): Promise<Array<{ id: string; keyPackage: Uint8Array }>> {
    try {
      const res = await this.f(
        `${this.historyUrl}/api/mls/devices/${encodeURIComponent(this.userId)}/${encodeURIComponent(this.deviceId)}/prekeys/list`,
        { headers: await this.auth() }
      );
      if (!res.ok) return [];
      const rows = await res.json();
      if (!Array.isArray(rows)) return [];
      return rows
        .filter((r) => typeof r?.id === 'string' && typeof r?.keyPackage === 'string')
        .map((r) => ({
          id: r.id as string,
          keyPackage: this.decodeKeyPackageBase64(r.keyPackage),
        }));
    } catch {
      return [];
    }
  }

  /**
   * Deletes targeted one-time prekeys by id (orphaned from their local private key). Answers
   * `false` when the prune did NOT happen (a refusal or a transport failure, both logged here), so
   * the caller does not report a purge that never reached the server.
   */
  async pruneOwnPrekeys(ids: string[]): Promise<boolean> {
    if (ids.length === 0) return true;
    const res = await this.f(
      `${this.historyUrl}/api/mls/devices/${encodeURIComponent(this.userId)}/${encodeURIComponent(this.deviceId)}/prekeys/prune`,
      {
        method: 'POST',
        headers: await this.auth({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ ids }),
      }
    ).catch(
      swallowed(
        '[MLS]',
        `prune of ${ids.length} orphaned prekey(s), the next reconcile retries`,
        'w',
        routineFailure
      )
    );
    if (res && !res.ok) {
      console.warn(`[MLS] prune of ${ids.length} orphaned prekey(s) refused: HTTP ${res.status}`);
      return false;
    }
    return res !== undefined;
  }

  /**
   * POSTs an already-encrypted MLS ciphertext to `/api/mls/send` without epoch validation. Used by
   * Tauri (native MLS handles epoch tracking internally).
   *
   * Both halves of `delivery` travel on the wire because the server holds ciphertext only and can
   * classify nothing itself: `silent` decides whether recipients are notified, `durable` whether
   * the frame is appended to the group's shared log.
   *
   * @returns the server's receive time for the frame (ms), or `null` when the answer carries none.
   */
  async postApplicationMessage(
    groupId: string,
    protoBase64: string,
    delivery: FrameDelivery = DELIVERY.visible,
    messageId?: string
  ): Promise<number | null> {
    const headers = await this.auth({ 'Content-Type': 'application/json' });
    // THE ID THE SENDER NAMES THE FRAME BY, so the server keeps a receipt of it (`dm_sent_frame_receipt`):
    // a resend of the id is stored once, and a group picture statement is dated by the receipt of its
    // frame. Only an id of the shape the server accepts is named (anything else would be a 400).
    const named = messageId && SENT_MESSAGE_ID.test(messageId) ? messageId : undefined;
    if (messageId && !named) {
      console.warn(
        `[DELIVERY] a frame id of ${messageId.length} chars is not the shape the server names a receipt by - sent unnamed`
      );
    }
    let res: Response;
    try {
      // UNDER A DEADLINE (WP-OFF-5, class `write`): a POST that never answers used to hold the whole
      // outbox lane for as long as the engine tolerated. Expiry is typed (`RequestDeadlineError`)
      // and surfaces below as `DeliveryUnreachableError`, i.e. a transport failure: the frame's
      // fate is unknown, so the outbox retries it as a NEW frame with the same inner messageId and
      // receivers deduplicate - the existing at-least-once rule, unchanged.
      res = await this.trackedFetch(
        this.f,
        `${this.historyUrl}/api/mls/send`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            senderId: this.userId,
            senderDeviceId: this.deviceId,
            groupId,
            proto: protoBase64,
            ...(named ? { messageId: named } : {}),
            silent: delivery.silent,
            durable: delivery.durable,
            // Only when addressed: an absent field is "the whole group", which every older server
            // also reads it as - so a server predating it delivers to everyone, as before.
            ...(delivery.recipients ? { recipientDevices: delivery.recipients } : {}),
            // Only a reaction placement: the author whose devices ring (the emoji stays sealed). A
            // server predating it refuses the key, so it is sent only when there is one to name.
            ...(delivery.notifyUserId ? { notifyUserId: delivery.notifyUserId } : {}),
          }),
        },
        { requestClass: 'write' }
      );
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw e;
      if (isSuspendedFailure(e)) {
        // Cut by the app's suspension (`suspensionEpoch.ts`): kept for a retry like any no-answer, said
        // at info - the OS stopped it, the service did not fail it.
        console.info(
          `[DELIVERY] send to ${groupId.slice(0, 8)} cut by the app's suspension - kept for a retry`
        );
      } else {
        console.warn(`[DELIVERY] send to ${groupId.slice(0, 8)} could not be reached:`, e);
      }
      throw new DeliveryUnreachableError(e);
    }
    if (!res.ok) {
      // CLASSIFIED AT THE THROW, because exactly one thing can be said about a `sender_not_active`
      // that cannot be said about any other failure here: no retry lifts it. See
      // {@link SenderNotActiveError}.
      if (res.status === 403) {
        // ORIGIN FIRST: an HTML/non-JSON 403 is the edge, not an answer about the caller.
        if (responseOrigin(res) === 'edge') {
          throw new SendEdgeRefusedError(groupId, res.status);
        }
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
          status?: string;
        };
        if (body.error === 'sender_not_active') {
          throw new SenderNotActiveError(groupId, body.status ?? null);
        }
        // ANY OTHER 403 is the caller refused outright - see {@link SendForbiddenError}.
        throw new SendForbiddenError(groupId);
      }
      // AND THE OTHER REFUSAL NO RETRY LIFTS, for the opposite reason: not "this device is not in
      // the group" but "there is no group". 410 is the delivery service refusing to queue rows for
      // a tombstone - see {@link GroupDeletedError}.
      if (res.status === 410) {
        throw new GroupDeletedError(groupId);
      }
      if (res.status >= 500) {
        // "NOT NOW" AND "I FAILED" ARE TWO ANSWERS, told apart HERE by the status and carried as
        // two types: the outbox holds the first for the server and counts the second.
        const Answer = isUnavailableStatus(res.status) ? SendUnavailableError : SendServerError;
        throw new Answer(
          groupId,
          res.status,
          responseOrigin(res),
          parseRetryAfterMs(res.headers.get('retry-after'), Date.now())
        );
      }
      // STEP A's refusal to address a device that does not apply rule 5 - typed at the throw by the
      // `error` code the server sets, never by its sentence.
      if (res.status === 400 && (delivery.recipients || delivery.notifyUserId)) {
        const body = (await res.json().catch(() => ({}))) as { error?: string; devices?: unknown };
        if (delivery.recipients && body.error === 'addressed_unsupported') {
          throw new AddressedUnsupportedError(
            groupId,
            Array.isArray(body.devices) ? body.devices.map(String) : []
          );
        }
        // A SERVER OLDER THAN THE REACTION HINT refuses the key it does not know (a rollback, or a
        // deploy still rolling). The refusal is typed by its code, and the frame is sent again WITHOUT
        // the hint: the reaction then lands without ringing its author's devices, which
        // `notify-reaction` still does for them - never a reaction stuck in the outbox.
        if (delivery.notifyUserId && body.error === 'send_field_refused') {
          console.warn(
            `[DELIVERY] send to ${groupId.slice(0, 8)} refused the reaction hint (an older server) - sent again without it`
          );
          return this.postApplicationMessage(groupId, protoBase64, {
            ...delivery,
            notifyUserId: undefined,
          });
        }
      }
      // ANY OTHER REFUSAL carries its status as a type too: an answer, which the outbox reads as
      // breaking a run of 5xx - a sentence could not be read back.
      throw new ApiRefusalError(res.status, null, `Message send HTTP error: ${res.status}`);
    }
    // WHO ANSWERED decides whether the frame was accepted, never the status alone. A captive portal
    // answers this POST `200 text/html` without the request ever reaching the server, and reading
    // that as "accepted, answer unreadable" dropped the outbox entry of a message nobody received
    // (cross-client rig, `1.4.1-alpha.3`). A 2xx that is not the delivery service's JSON is NO
    // ANSWER (`NotFromApiError`, typed at the throw in `readApiJson`), and so is a body lost after
    // the head: the outbox keeps the entry and retries it on its backoff ladder like any transport
    // failure, and the receivers deduplicate on the inner messageId should the first one have
    // landed after all.
    let answered: unknown;
    try {
      answered = await readApiJson(res, `POST /api/mls/send (group ${groupId.slice(0, 8)})`);
    } catch (e) {
      console.warn(
        `[DELIVERY] send to ${groupId.slice(0, 8)} answered ${res.status} with no answer of the delivery service - not accepted, kept for a retry:`,
        e
      );
      throw new DeliveryUnreachableError(e);
    }
    // The server's receive time for this frame - the `createdAt` every recipient's copy carries, and
    // the only server time the SENDER's own copy can ever get (it never receives its frame back). A
    // server predating the field answers its JSON WITHOUT it: `null`, the frame WAS accepted, and the
    // copy is placed by the rule for undated messages (legacy-compatibility).
    const receivedAt =
      answered !== null && typeof answered === 'object'
        ? (answered as { receivedAt?: unknown }).receivedAt
        : undefined;
    return typeof receivedAt === 'number' && Number.isFinite(receivedAt) && receivedAt > 0
      ? receivedAt
      : null;
  }

  /**
   * Fetches one Redis Stream history page for a group, optionally paginated after `afterStreamId`.
   *
   * `until` is the INCLUSIVE upper bound for the walk - pass back the `head` the first page
   * returned, and the server never reads rows appended since (they belong to the delivery queue).
   * Returns an empty page on error.
   */
  async fetchHistory(
    groupId: string,
    afterStreamId?: string,
    limit?: number,
    until?: string
  ): Promise<import('$lib/mls-client/historyTypes').HistoryPage> {
    try {
      const url = new URL(`${this.historyUrl}/api/mls/history/${groupId}`);
      if (afterStreamId) url.searchParams.set('after', afterStreamId);
      if (until) url.searchParams.set('until', until);
      const effectiveLimit = limit !== undefined ? String(limit) : afterStreamId ? '200' : '1000';
      url.searchParams.set('limit', effectiveLimit);
      const res = await this.f(url.toString(), {
        headers: await this.auth(),
      });
      // A REFUSAL AND AN EMPTY GROUP ARE THE SAME RETURN VALUE, so the refusal has to say so.
      //
      // This branch turned every non-ok status - 403 for a group the server has soft-deleted, 404,
      // a 500, a gateway error - into `{ rows: [] }`, which is exactly what a group with no history
      // returns. The caller then renders an empty conversation and there is nothing, anywhere, to
      // say the server was asked and refused: the sibling branch three lines below already warns
      // about a non-JSON body, and this one was the asymmetry. A status is an ANSWER; an answer
      // nobody records is one the next reader has to reproduce on a live browser.
      //
      // `warn` rather than `error` because it is not, on its own, a defect - the caller may
      // legitimately have raced a deletion. What makes it worth a line is that it is the ONLY
      // trace: `[HISTORY] refused` next to an empty conversation is the difference between a
      // diagnosis and a mystery.
      if (!res.ok) {
        console.warn(`[HISTORY] refused for group ${groupId}: ${res.status}`);
        return { rows: [] };
      }
      const contentType = res.headers.get('content-type') ?? '';
      if (!contentType.toLowerCase().includes('application/json')) {
        console.warn(
          `[History] Non-JSON response for group ${groupId}. Received content-type: ${contentType || 'unknown'}`
        );
        return { rows: [] };
      }
      return {
        rows: await res.json(),
        head: res.headers.get('X-History-Head') ?? undefined,
      };
    } catch (e) {
      // A transport failure is not a defect of this call: it says so in one line, by its class,
      // with the same empty page the caller already handles. Anything else is one, and keeps its stack.
      if (isSuspendedFailure(e)) {
        // The app's suspension cut it (`suspensionEpoch.ts`): not the server's silence, said at info.
        console.info(`[HISTORY] ${groupId} cut by the app's suspension - empty page: ${String(e)}`);
      } else if (isTransportFailure(e)) {
        console.warn(`[HISTORY] no answer for group ${groupId} - empty page: ${String(e)}`);
      } else {
        console.error('Fetch History Error:', e);
      }
      return { rows: [] };
    }
  }

  /**
   * Fetches the first history page for many groups, in as few round-trips as the server allows.
   *
   * The list is CHUNKED at {@link HISTORY_BATCH_MAX_GROUPS} because the server refuses anything
   * larger. It used to be sent whole, which meant a client with more conversations than the cap
   * sent one request that could only ever be refused - and the sequential re-fetch it then fell
   * back to made the catch-up cost exactly what it cost before the route existed. Measured on
   * production 2026-08-24: 110 conversations, one 400, 110 requests.
   *
   * A chunk the server refuses leaves its groups OUT of the map, and that is the whole handling.
   * There is no second way to fetch a page here: an absent group simply arrives at
   * `replayConversationHistory` unprimed and that replay reads its own first page, which is the
   * ordinary path every group took before any of this existed.
   *
   * A CHUNK NOBODY ANSWERED IS NOT A REFUSED CHUNK, AND IT THROWS. A refusal is an answer about
   * THOSE groups; a transport failure is a fact about the LINK, and every page a replay would then
   * read goes to the same unreachable server. Leaving the groups out sent each one to its own
   * replay: on production (`1.5.1`, a phone at a cold start with no network) three chunks of
   * 50/50/25 got no answer, then 125 per-group history reads and 125 mailbox pulls left within one
   * second, every one of them failing. So the failure is rethrown as it came (typed at the throw,
   * `isTransportFailure`), the chunks after it are not sent, and the caller stops its catch-up.
   *
   * @throws a transport failure (`isTransportFailure`) - never a refusal, which is logged and skipped
   */
  async fetchHistoryBatch(
    groups: Array<{ groupId: string; afterStreamId?: string }>
  ): Promise<Map<string, import('$lib/mls-client/historyTypes').HistoryPage>> {
    const out = new Map<string, import('$lib/mls-client/historyTypes').HistoryPage>();
    for (let i = 0; i < groups.length; i += HISTORY_BATCH_MAX_GROUPS) {
      await this.fetchHistoryBatchChunk(groups.slice(i, i + HISTORY_BATCH_MAX_GROUPS), out);
    }
    return out;
  }

  /**
   * One `POST /api/mls/history/batch`, writing what it gets into `out`.
   *
   * A chunk the server REFUSES is a defect to READ, not a branch for the caller to take, so it is
   * logged with the status AND the server's own words - it was a bare status that let the cap go
   * unnoticed. A chunk that got NO answer is rethrown unlogged: the caller says it once, with what
   * it does about it (see {@link fetchHistoryBatch}).
   */
  private async fetchHistoryBatchChunk(
    chunk: Array<{ groupId: string; afterStreamId?: string }>,
    out: Map<string, import('$lib/mls-client/historyTypes').HistoryPage>
  ): Promise<void> {
    try {
      const res = await this.f(`${this.historyUrl}/api/mls/history/batch`, {
        method: 'POST',
        headers: await this.auth({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          groups: chunk.map((g) => ({
            groupId: g.groupId,
            after: g.afterStreamId,
          })),
        }),
      });
      // THE GATEWAY'S answer, whatever its status, proves the link up (this route reaches no
      // `trackedFetch`). WHO ANSWERED is read from the head first: a captive portal's 2xx HTML page
      // is an answer from the wrong party, and clearing `isOffline` on it would un-hold every barrier
      // while the server is still out of reach.
      if (responseOrigin(res) === 'gateway') this.environment.connectivity.notifyServerReachable();
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.toLowerCase().includes('application/json')) {
        console.error(
          `[History] batch of ${chunk.length} group(s) refused: ${res.status} ` +
            `content-type=${contentType || 'unknown'} body=${(await res.text()).slice(0, 200)}`
        );
        return;
      }
      const data = (await res.json()) as {
        histories?: Record<string, import('$lib/mls-client/historyTypes').HistoryStreamRow[]>;
        heads?: Record<string, string>;
      };
      for (const [groupId, rows] of Object.entries(data.histories ?? {})) {
        out.set(groupId, { rows: rows ?? [], head: data.heads?.[groupId] });
      }
    } catch (e) {
      // Not logged here: the caller's line names the consequence (the catch-up stops), one line for
      // the whole batch rather than one per chunk. NO ANSWER is told to the connectivity store, which
      // the caller reads to decide whether the link is known down; a deadline is not - one expiry
      // is a slow moment (`STALLS_BEFORE_UNREACHABLE` counts those where they are tracked).
      // NOT a request the app's suspension cut: the OS stopped it, the server did not fail it.
      if (e instanceof TransportFailureError && !isSuspendedFailure(e))
        this.environment.connectivity.notifyServerUnreachable(transportFailureEvidence(e));
      if (isTransportFailure(e)) throw e;
      console.error(`[History] batch of ${chunk.length} group(s) could not be sent:`, e);
    }
  }

  /**
   * Sets or clears (mediaId=null) the group's avatar on the server. Throws on non-2xx, and
   * `NotFromApiError` on a 2xx that is not the API's (`{ status: 'updated', imageMediaId }`).
   */
  async setGroupImage(
    groupId: string,
    mediaId: string | null,
    options?: { sealed?: boolean; frame?: string }
  ): Promise<void> {
    const res = await this.f(`${this.historyUrl}/api/mls/groups/${groupId}/image`, {
      method: 'PATCH',
      headers: await this.auth({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        mediaId,
        ...(options?.sealed && mediaId !== null ? { sealed: true } : {}),
        ...(options?.frame !== undefined ? { frame: options.frame } : {}),
      }),
    });
    if (!res.ok) throw await refusalFromResponse(res, 'setGroupImage failed');
    assertAnsweredByApi(res, `PATCH /api/mls/groups/image (group ${groupId.slice(0, 8)})`);
  }

  /**
   * Soft-deletes `groupId` on the server - a "delete for everyone".
   *
   * DONE ONLY ON THE DELIVERY SERVICE'S OWN ANSWER. The route never answers 404 (deleting an absent
   * group tombstones nothing and still answers `{ status: 'deleted' }`), so a 404 used to read as
   * "already gone" came only from an edge, a portal or a misrouted deploy - and the delete was then
   * reported done with nothing deleted. Any non-2xx is `GroupExitRefusedError`, held by the caller;
   * a 2xx that is not the API's JSON is `NotFromApiError`, a transport failure.
   */
  async deleteGroupOnServer(
    groupId: string,
    kind?: 'self',
    onlyIfUnseated?: boolean
  ): Promise<void> {
    const params = [
      kind === 'self' ? 'kind=self' : '',
      onlyIfUnseated ? 'only=unseated' : '',
    ].filter(Boolean);
    const query = params.length > 0 ? `?${params.join('&')}` : '';
    const res = await this.f(`${this.historyUrl}/api/mls/groups/${groupId}${query}`, {
      method: 'DELETE',
      headers: await this.auth(),
    });
    if (!res.ok) {
      throw await groupExitRefusal(groupId, res, 'delete');
    }
    assertAnsweredByApi(res, `DELETE /api/mls/groups (group ${groupId.slice(0, 8)})`);
  }

  /**
   * Removes `userId` from the server-side member list of `groupId`. `leftNotice` is for a SELF-leave
   * whose `memberLeft` notice may not have reached the members: the server records the departure
   * under that message id and each member draws the line from it ({@link GroupDeparture}).
   */
  async removeMemberFromServer(
    groupId: string,
    userId: string,
    leftNotice?: string
  ): Promise<void> {
    const query = leftNotice ? `?leftNotice=${encodeURIComponent(leftNotice)}` : '';
    const url = `${this.historyUrl}/api/mls/groups/${groupId}/members/${userId}${query}`;
    const res = await this.f(url, {
      method: 'DELETE',
      headers: await this.auth(),
    });
    // A 403 from the delivery service (not a member of it) is the server ANSWERING that this user is
    // already out - which is what a leave asks for - and it reaches the caller as a status and an
    // origin it can act on rather than as a sentence it would have to read.
    if (!res.ok) {
      throw await groupExitRefusal(groupId, res, 'leave');
    }
    // The route answers `{ status: 'removed' }`: a portal's 200 removed nobody, and the drain must
    // not clear the owed leave on it (`NotFromApiError`, a transport failure, keeps the row).
    assertAnsweredByApi(res, `DELETE /api/mls/groups/members (group ${groupId.slice(0, 8)})`);
  }

  /**
   * A member's Decline of a person who holds no leaf: the server withdraws an invitation-link ask
   * ONLY while it still awaits a member's admission, and removes a seat that is not an ask only while
   * the group is still at `treeEpoch` - the epoch of the tree this member read the person absent from
   * - under the group's seat lock. Every outcome is an answer (200) - see {@link JoinDeclineOutcome};
   * a non-2xx (not an admitted member, a malformed epoch) throws.
   */
  async declineJoinRequest(
    groupId: string,
    userId: string,
    treeEpoch?: number
  ): Promise<JoinDeclineOutcome> {
    const res = await this.f(
      `${this.historyUrl}/api/mls/groups/${groupId}/join-requests/${userId}/decline`,
      {
        method: 'POST',
        headers: await this.auth({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(treeEpoch === undefined ? {} : { treeEpoch }),
      }
    );
    if (!res.ok) throw await refusalFromResponse(res, 'declineJoinRequest failed');
    const body = (await res.json()) as { outcome?: unknown };
    const outcome = JOIN_DECLINE_OUTCOMES.find((o) => o === body.outcome);
    if (!outcome) {
      throw new Error(`declineJoinRequest: unknown outcome ${JSON.stringify(body.outcome)}`);
    }
    return outcome;
  }

  /**
   * Returns the current device-level member list (dm_device_group_memberships) for `groupId`.
   * THROWS on transport/HTTP failure: a `[]` must not mask a network failure (audit S2).
   * Returns `[]` only for a genuine 200 with no member. Tolerant callers opt in via `.catch`.
   *
   * A 403 is raised as {@link NotAGroupMemberError} and NOT as a generic failure: the endpoint is
   * members-only, so that status is the server stating the very fact the caller asked about. Every
   * other non-2xx stays unclassified, because none of them says anything about membership.
   */
  async getGroupMembers(groupId: string): Promise<{ userId: string; deviceId: string }[]> {
    const res = await this.f(`${this.historyUrl}/api/mls/groups/${groupId}/members`, {
      headers: await this.auth(),
    });
    // ORIGIN FIRST, as on `fetchGroupInfo`: an edge's 403 is no membership answer.
    if (res.status === 403 && (await refusalOrigin(res)) === 'gateway') {
      throw new NotAGroupMemberError(groupId);
    }
    const awaiting = await awaitingAdmissionFrom(res, groupId);
    if (awaiting) throw awaiting;
    if (!res.ok) throw await refusalFromResponse(res, 'getGroupMembers failed');
    return await res.json();
  }

  /**
   * Returns user-level members from dm_group_members for `groupId`.
   * THROWS on transport/HTTP failure: a `[]` must not mask a network failure (audit S2).
   * Returns `[]` only for a genuine 200 with no member. Tolerant callers opt in via `.catch`.
   * A seat still awaiting a member's admission is answered {@link AwaitingAdmissionError}.
   */
  getGroupUserMembers(groupId: string, opts?: { fresh?: boolean }): Promise<GroupUserMemberRow[]> {
    // Simultaneous askers share ONE request (membership guards, stray sweeps and peer resolution all
    // ask per conversation). Never held past the answer: callers decide security and repairs on it.
    // `fresh` is for a caller that has just WRITTEN the roster (an Add): a request already on the wire
    // was sent before that write and may answer the roster as it was, so it neither joins nor is joined.
    const read = async (): Promise<GroupUserMemberRow[]> => {
      const res = await this.f(`${this.historyUrl}/api/mls/groups/${groupId}/user-members`, {
        headers: await this.auth(),
      });
      const awaiting = await awaitingAdmissionFrom(res, groupId);
      if (awaiting) throw awaiting;
      if (!res.ok) throw await refusalFromResponse(res, 'getGroupUserMembers failed');
      // The API's own 2xx or nothing: a roster of this account alone ends a retry (R-E9).
      const where = `GET /api/mls/groups/user-members (group ${groupId.slice(0, 8)})`;
      const body = await readApiJson(res, where);
      // A JSON answer that is no roster (an edge object behind a 200) is no answer, typed here
      // rather than a TypeError in whoever reads the rows.
      if (
        !Array.isArray(body) ||
        !body.every((row) => typeof (row as GroupUserMemberRow | null)?.userId === 'string')
      ) {
        throw new NotFromApiError(where, res.status, res.headers.get('content-type'));
      }
      return body as GroupUserMemberRow[];
    };
    return opts?.fresh ? read() : this.joinInFlight(`user-members:${groupId}`, read);
  }

  /**
   * The roster of `groupId` WITH the seat generation the server read before it - the baseline of a
   * member's invitation ({@link GroupRosterAtGeneration}). Never joined to a read in flight: the
   * number must be read after the member decided. Failures classified as
   * {@link getGroupUserMembers}'s. A server older than the parameter answers the bare rows, read as
   * `seatGeneration: null` - what that server said, not a guess.
   */
  async getGroupRosterAtGeneration(groupId: string): Promise<GroupRosterAtGeneration> {
    const res = await this.f(
      `${this.historyUrl}/api/mls/groups/${groupId}/user-members?withSeatGeneration=1`,
      { headers: await this.auth() }
    );
    const awaiting = await awaitingAdmissionFrom(res, groupId);
    if (awaiting) throw awaiting;
    if (!res.ok) throw await refusalFromResponse(res, 'getGroupRosterAtGeneration failed');
    const body = (await readApiJson(
      res,
      `GET /api/mls/groups/user-members (group ${groupId.slice(0, 8)})`
    )) as GroupUserMemberRow[] | { seatGeneration?: unknown; members?: unknown };
    if (Array.isArray(body)) return { members: body, seatGeneration: null };
    if (
      !Array.isArray(body.members) ||
      typeof body.seatGeneration !== 'number' ||
      !Number.isInteger(body.seatGeneration) ||
      body.seatGeneration < 0
    ) {
      throw new Error(`getGroupRosterAtGeneration: malformed answer for ${groupId.slice(0, 8)}...`);
    }
    return { members: body.members as GroupUserMemberRow[], seatGeneration: body.seatGeneration };
  }

  /**
   * The windows during which each current member of `groupId` was out of it - what a history answer
   * must withhold (user, 2026-10-14: a Remove holds against a later re-add).
   *
   * Throws on any transport or HTTP failure, and on an answer it cannot parse: the caller cannot
   * prove what may be sent without it, so it sends nothing and says so. Simultaneous askers share one
   * request; nothing is kept past the answer.
   *
   * CLASSIFIED AT THE THROW: a gateway 403 is {@link ExclusionsRefusedError} (this account is not on
   * the roster - never on its own a reason to repair this device), an edge 403 a {@link SendEdgeRefusedError} (the
   * network path), a seat still awaiting a member's admission an {@link AwaitingAdmissionError}, any
   * other status an {@link ApiRefusalError} carrying it; a transport failure is
   * whatever `f` raised, untouched.
   */
  async getGroupExclusions(groupId: string, forUserId?: string): Promise<GroupExclusions> {
    return (await this.readGroupWindows(groupId, forUserId)).exclusions;
  }

  /**
   * What this device's user, and `forUserId` when given, may never be handed in `groupId`: their gaps
   * AND, in a group conversation, everything before their first arrival (user, 2026-10-21) - the
   * route's `withheld` field, which names those two people only. A 1:1 answers the gaps only, decided
   * by the server. A counted person always has an entry, so a missing key means "not counted".
   *
   * Read for ONE person at a time - the invitee of a history push, or this device's own user - never
   * as a union: the span before the newest member's arrival would then withhold everything older
   * from everyone. Asked with the same `forUserId` as {@link getGroupExclusions}, both cost one read.
   */
  async getGroupWithheld(groupId: string, forUserId?: string): Promise<GroupExclusions> {
    // PARSED HERE AND NOWHERE ELSE, so an answer with no `withheld` fails this read alone and not
    // `getGroupExclusions`, which shares the request. Typed, and closed everywhere: no caller
    // reads "nothing withheld" from a missing field.
    const { withheld } = await this.readGroupWindows(groupId, forUserId);
    if (withheld === undefined) throw new MalformedExclusionsError('no withheld field');
    return parseGroupExclusions(withheld);
  }

  /**
   * The one read behind {@link getGroupExclusions} and {@link getGroupWithheld}, failures
   * classified at the throw. `withheld` is handed on
   * UNPARSED - see {@link getGroupWithheld}.
   */
  private readGroupWindows(
    groupId: string,
    forUserId?: string
  ): Promise<{ exclusions: GroupExclusions; withheld: unknown }> {
    const forQuery = forUserId ? `?for=${encodeURIComponent(forUserId)}` : '';
    return this.joinInFlight(`exclusions:${groupId}${forQuery}`, async () => {
      const res = await this.f(
        `${this.historyUrl}/api/mls/groups/${groupId}/exclusions${forQuery}`,
        {
          headers: await this.auth(),
        }
      );
      if (res.status === 403) {
        // ORIGIN FIRST, as for a send: an HTML 403 is the edge, and says nothing about the roster.
        if (responseOrigin(res) === 'edge') throw new SendEdgeRefusedError(groupId, res.status);
        throw new ExclusionsRefusedError(groupId);
      }
      const awaiting = await awaitingAdmissionFrom(res, groupId);
      if (awaiting) throw awaiting;
      if (!res.ok) {
        throw new ApiRefusalError(
          res.status,
          null,
          `getGroupExclusions refused with ${res.status} for group ${groupId}`
        );
      }
      const body = (await res.json()) as {
        exclusions?: unknown;
        withheld?: unknown;
      };
      return {
        exclusions: parseGroupExclusions(body?.exclusions),
        withheld: body?.withheld,
      };
    });
  }

  /**
   * Which of `identities` - leaves of `groupId`'s tree, as `userId:deviceId` - belong to a revoked
   * device. The one revocation read a KEY group has: `group-rosters` never answers one.
   *
   * ASKED WITHOUT THE TREE WHEREVER THE SERVER CAN ANSWER WITHOUT IT (weak-network audit 4.3):
   * `GET /api/mls/groups/:groupId/revoked-leaves` answers `held`, the device keys the group has rows
   * for, and `revoked`, the revoked devices among them (and among those recorded as having held it
   * when their revocation purged their rows). A leaf whose key is in either is answered by
   * `revoked`. A leaf in neither - a pending row cleaned up before a revocation, a Welcome never
   * delivered, a purge that recorded nothing, an old client's commit - is asked through the chunked
   * `POST` ({@link postRevokedLeaves}), which binds its whole user as it always did; those leaves
   * only, so the ordinary pass, whose leaves all have rows, sends no `POST` at all. GET plus POST of
   * the remainder answers exactly what the `POST` of the whole tree answered.
   *
   * The whole tree goes by `POST` when the `GET` refuses a group too large to list (`413`).
   *
   * THROWS on any answer that is not one (a refusal, a transport failure): the caller then removes
   * nobody, and an unanswered question must not reach it looking like "none revoked". AN ALLOWLIST:
   * only an identity this call SENT can come back.
   *
   * Under the `read` head deadline (`DEADLINE_MS.read`, `requestDeadline.ts`), the POST too: it
   * changes nothing, and it runs inside a scope's serialised roster pass, whose termination rests on
   * every read in it ending - a hang is a `RequestDeadlineError`, which the pass reports and ends
   * on, releasing the lane.
   */
  async fetchRevokedLeaves(
    groupId: string,
    identities: string[],
    prefetched?: RevokedLeavesListingWire
  ): Promise<string[]> {
    if (identities.length === 0) return [];
    // A LISTING THE BULK KEY-GROUP READ ALREADY CARRIED (`workspaces/key-group-reads`) is the GET's
    // own answer for this group, parsed by the same function: no request, the same intersection, and
    // the leaves outside it still asked by POST. One that does not parse is a server fault, said and
    // never taken as "none revoked": the GET is asked instead.
    let listed: { revoked: Set<string>; held: Set<string> } | 'too-large' | null = null;
    if (prefetched) {
      try {
        listed = parseRevokedLeavesListing(groupId, prefetched);
        console.debug(
          `[MLS] revoked-leaves of ${groupId.slice(0, 8)}...: listing taken from the bulk key-group read`
        );
      } catch (e) {
        console.warn(
          `[MLS] revoked-leaves of ${groupId.slice(0, 8)}...: the bulk listing did not parse (${String(e)}) - asking the GET`
        );
      }
    }
    listed ??= await this.listRevokedDevices(groupId);
    if (listed === 'too-large') return this.postRevokedLeaves(groupId, identities);

    // THE INTERSECTION IS HERE: only a leaf this call SENT can come back.
    const named = new Set<string>();
    const outside: string[] = [];
    for (const id of identities) {
      const key = canonicalIdentity(id);
      // A leaf that names no device equals nothing - the POST would only skip it.
      if (key === null) continue;
      if (listed.revoked.has(key)) named.add(id);
      else if (!listed.held.has(key)) outside.push(id);
    }
    if (outside.length > 0) {
      console.debug(
        `[MLS] revoked-leaves of ${groupId.slice(0, 8)}...: ${outside.length} of ${identities.length} leaf/leaves have no device row in the group - asked by POST`
      );
      for (const id of await this.postRevokedLeaves(groupId, outside)) named.add(id);
    }
    return identities.filter((id) => named.has(id));
  }

  /**
   * `GET .../revoked-leaves`: the group's device keys (`held`) and the revoked devices it names
   * (`revoked`), both as canonical identities; `'too-large'` on a `413` (a group past the server's list bound,
   * said once per group). THROWS on any other answer that is not one, like the POST.
   */
  private async listRevokedDevices(
    groupId: string
  ): Promise<{ revoked: Set<string>; held: Set<string> } | 'too-large'> {
    const res = await this.trackedFetch(
      this.f,
      `${this.historyUrl}/api/mls/groups/${encodeURIComponent(groupId)}/revoked-leaves`,
      { method: 'GET', headers: await this.auth() },
      { requestClass: 'read', mayResend: () => !this.environment.connectivity.isOffline }
    );
    if (res.status === 413) {
      // An answer, not a failure: the group has more rows than the server lists. Asked by POST.
      if (!this.revokedLeavesTooLargeWarned.has(groupId)) {
        this.revokedLeavesTooLargeWarned.add(groupId);
        console.warn(
          `[MLS] revoked-leaves GET answered 413 for ${groupId.slice(0, 8)}... - too many device rows to list, the tree is asked by POST`
        );
      }
      return 'too-large';
    }
    if (!res.ok) {
      throw new Error(
        `revoked-leaves of ${groupId.slice(0, 8)}... not answered: ${res.status} body=${(await res.text()).slice(0, 200)}`
      );
    }
    return parseRevokedLeavesListing(groupId, (await res.json()) as RevokedLeavesListingWire);
  }

  /**
   * `POST .../revoked-leaves`: the question asked with the leaves in the body,
   * `REVOKED_LEAVES_MAX_IDENTITIES` per request - for the leaves the `GET` does not cover, for a
   * group the `GET` refuses as too large.
   */
  private async postRevokedLeaves(groupId: string, identities: string[]): Promise<string[]> {
    const revoked: string[] = [];
    for (let i = 0; i < identities.length; i += REVOKED_LEAVES_MAX_IDENTITIES) {
      const chunk = identities.slice(i, i + REVOKED_LEAVES_MAX_IDENTITIES);
      // AN ALLOWLIST PER REQUEST: only an identity THIS chunk sent can come back, once.
      const sent = new Set(chunk);
      const res = await this.trackedFetch(
        this.f,
        // `?by=body`: an unsafe method on a URL invalidates the stored GET entry of THAT URL (RFC 9111
        // 4.4), so the same path would make the next boot's GET carry no validator and cost a full 200.
        // The query is ignored by the server (old builds too) and keeps the GET's `no-cache` copy.
        `${this.historyUrl}/api/mls/groups/${encodeURIComponent(groupId)}/revoked-leaves?by=body`,
        {
          method: 'POST',
          headers: await this.auth({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ identities: chunk }),
        },
        { requestClass: 'read' }
      );
      if (!res.ok) {
        throw new Error(
          `revoked-leaves of ${groupId.slice(0, 8)}... not answered: ${res.status} body=${(await res.text()).slice(0, 200)}`
        );
      }
      const data = (await res.json()) as { revoked?: unknown };
      if (!Array.isArray(data.revoked)) {
        throw new Error(`revoked-leaves of ${groupId.slice(0, 8)}... answered no list`);
      }
      for (const id of data.revoked) {
        if (typeof id === 'string' && sent.delete(id)) revoked.push(id);
      }
    }
    return revoked;
  }

  /**
   * The user-level rosters of many groups, `GROUP_ROSTERS_MAX_GROUPS` per `POST /api/mls/group-rosters`.
   *
   * Never throws, like {@link fetchHistoryBatch}: a group this read did not answer is simply absent
   * from both sets, and the caller decides nothing for it - it is NOT read another way (see
   * `strayLeaves.ts`). A delivery service that predates the route answers 404, which is warned once
   * per chunk with the server's words; the stray sweep then removes nobody until the server deploys.
   *
   * `refused` is the server ANSWERING that the caller is not in that group - the single read's 403,
   * per group - so the caller knows it without asking again.
   */
  async fetchGroupRosters(groupIds: string[]): Promise<GroupRosterBatch> {
    const out: GroupRosterBatch = {
      rosters: new Map(),
      refused: new Set(),
      revoked: new Map(),
      awaiting: new Map(),
      departed: new Map(),
    };
    for (let i = 0; i < groupIds.length; i += GROUP_ROSTERS_MAX_GROUPS) {
      const chunk = groupIds.slice(i, i + GROUP_ROSTERS_MAX_GROUPS);
      try {
        const res = await this.f(`${this.historyUrl}/api/mls/group-rosters`, {
          method: 'POST',
          headers: await this.auth({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ groupIds: chunk }),
        });
        if (!res.ok) {
          console.warn(
            `[ROSTER] batch of ${chunk.length} group(s) not answered: ${res.status} ` +
              `body=${(await res.text()).slice(0, 200)} - nothing is decided for these groups`
          );
          continue;
        }
        const data = (await res.json()) as {
          rosters?: Record<string, string[]>;
          refused?: string[];
          revoked?: Record<string, unknown>;
          awaiting?: Record<string, unknown>;
          departed?: Record<string, unknown>;
        };
        for (const [groupId, userIds] of Object.entries(data.rosters ?? {})) {
          // A roster that is not a list is not an empty roster: an empty one names every leaf as a
          // stray, so a malformed entry is left unanswered rather than read as one.
          if (Array.isArray(userIds)) out.rosters.set(groupId, userIds);
        }
        for (const groupId of data.refused ?? []) out.refused.add(groupId);
        // AN ALLOWLIST FOR A DESTRUCTIVE COLLECTOR: only a non-empty string, only for a group whose
        // roster was answered. A malformed entry names nobody - never "everybody".
        for (const [groupId, identities] of Object.entries(data.revoked ?? {})) {
          if (!out.rosters.has(groupId) || !Array.isArray(identities)) continue;
          const named = identities.filter(
            (id): id is string => typeof id === 'string' && id.length > 0
          );
          if (named.length > 0) out.revoked.set(groupId, named);
        }
        // THE SAME ALLOWLIST: an awaiting person becomes a removal candidate, so a malformed entry
        // names nobody, and only a group whose roster was answered is read.
        for (const [groupId, userIds] of Object.entries(data.awaiting ?? {})) {
          if (!out.rosters.has(groupId) || !Array.isArray(userIds)) continue;
          const named = userIds.filter(
            (id): id is string => typeof id === 'string' && id.length > 0
          );
          if (named.length > 0) out.awaiting.set(groupId, named);
        }
        // A malformed departure draws nothing: every field is checked.
        for (const [groupId, list] of Object.entries(data.departed ?? {})) {
          if (!out.rosters.has(groupId) || !Array.isArray(list)) continue;
          const named = list.filter(
            (d): d is GroupDeparture =>
              typeof d?.userId === 'string' &&
              d.userId.length > 0 &&
              typeof d.noticeId === 'string' &&
              d.noticeId.length > 0 &&
              Number.isFinite(d.leftAt)
          );
          if (named.length > 0) out.departed.set(groupId, named);
        }
      } catch (e) {
        if (isSuspendedFailure(e)) {
          // Cut by the app's suspension (`suspensionEpoch.ts`): the same nothing-decided outcome, and no
          // accusation - the next sweep after the return asks again.
          console.info(
            `[ROSTER] batch of ${chunk.length} group(s) cut by the app's suspension - nothing is decided for these groups`
          );
        } else {
          console.warn(
            `[ROSTER] batch of ${chunk.length} group(s) could not be sent - nothing is decided for these groups:`,
            e
          );
        }
      }
    }
    return out;
  }

  /**
   * Group rows read by {@link primeGroupRows}, waiting for the one reader that asked for them
   * ({@link readGroupRow} TAKES an entry: it is an answer to a question already put, never a cache).
   * A value that is an Error is the batch's failure to answer, rethrown to that reader.
   */
  /** The delivery service answered 404 to the batch route: it predates it (see {@link primeGroupRows}). */
  private groupRowsRouteMissing = false;

  private readonly primedGroupRows = new Map<
    string,
    | {
        ok: boolean;
        status: number;
        text: string;
        fromApi: boolean;
        contentType: string | null;
        serverNow: number | undefined;
      }
    | Error
  >();

  /**
   * Reads the rows of MANY groups in ONE `POST /api/mls/group-rows` and hands each to the next
   * `GET /api/mls/groups/:id` reader of that id, which then sends nothing. A caller that is about to
   * ask for one row per group (the sweeps over key-distribution groups: one per community and salon)
   * primes first, so N distinct addresses become one request - the host's crawl protection counts
   * distinct addresses.
   *
   * Never throws and decides nothing. A TRANSPORT failure is held for each id and rethrown to its
   * reader, which reads it as it always read a failed single read (`'error'`, nothing purged): the
   * dead link is not asked again N times. A REFUSAL (a delivery service older than the route answers
   * 404) primes nothing: the readers send the single read they always sent, and the refusal is warned
   * once with the server's words.
   *
   * The pass ends with {@link releasePrimedGroupRows}, which drops whatever was not taken.
   */
  async primeGroupRows(groupIds: string[]): Promise<void> {
    // A server that answered 404 once does not have the route, and will not grow it before the next
    // deploy: asking again every sweep is a request per pass for a known answer. Remembered per
    // instance (a new session asks once more); the readers send their own single read.
    if (this.groupRowsRouteMissing) return;
    const ids = [...new Set(groupIds)];
    for (let i = 0; i < ids.length; i += GROUP_ROWS_MAX_GROUPS) {
      const chunk = ids.slice(i, i + GROUP_ROWS_MAX_GROUPS);
      try {
        const res = await this.f(`${this.historyUrl}/api/mls/group-rows`, {
          method: 'POST',
          headers: await this.auth({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ groupIds: chunk }),
          cache: 'no-store',
        });
        const fromApi = responseOrigin(res) === 'gateway';
        if (res.status === 404) {
          // The route is absent: an old delivery service (Nest answers 404 for an unknown route) or an edge.
          this.groupRowsRouteMissing = true;
          console.warn(
            `[MLS] group rows route answered 404 - this server predates it; each group is read on its own for this session`
          );
          return;
        }
        if (res.status >= 500) {
          // A server fault is a fact about the server, not about these groups: nothing is decided and
          // the readers are NOT sent to ask one by one into a server that is failing.
          console.warn(
            `[MLS] group rows batch of ${chunk.length} failed with ${res.status} - nothing is decided for these groups`
          );
          const failure = new Error(`group rows batch answered ${res.status}`);
          for (const id of chunk) this.primedGroupRows.set(id, failure);
          continue;
        }
        if (!res.ok || !fromApi) {
          console.warn(
            `[MLS] group rows batch of ${chunk.length} not answered: ${res.status} ` +
              `body=${(await res.text()).slice(0, 200)} - each group is read on its own`
          );
          continue;
        }
        const serverNow = serverDateOf(res);
        const data = (await res.json()) as { groups?: Record<string, unknown> };
        for (const [id, row] of Object.entries(data.groups ?? {})) {
          if (!chunk.includes(id)) continue;
          this.primedGroupRows.set(id, {
            ok: true,
            status: 200,
            text: JSON.stringify(row),
            fromApi,
            contentType: 'application/json',
            serverNow,
          });
        }
      } catch (e) {
        if (isSuspendedFailure(e)) {
          console.info(`[MLS] group rows batch cut by the app's suspension - nothing is decided`);
        } else if (isTransportFailure(e)) {
          console.warn(
            `[MLS] group rows batch of ${chunk.length} got no answer - nothing is decided:`,
            e
          );
        } else {
          console.error('[MLS] group rows batch could not be read:', e);
        }
        // Deciding nothing, and not asking the same dead link once per group.
        if (isTransportFailure(e)) {
          const failure = e instanceof Error ? e : new Error(String(e));
          for (const id of chunk) this.primedGroupRows.set(id, failure);
        }
      }
    }
  }

  /** Drops the rows {@link primeGroupRows} read that no reader took (the pass ended). */
  releasePrimedGroupRows(groupIds: string[]): void {
    for (const id of groupIds) this.primedGroupRows.delete(id);
  }

  /** Requests currently on the wire, by key: a second identical ask joins instead of repeating. */
  private readonly inFlightReads = new Map<string, Promise<unknown>>();

  /**
   * Joins an identical read already in flight. THE ENTRY LIVES EXACTLY AS LONG AS THE REQUEST - no
   * clock, no staleness: a caller arriving after the answer asks again, so nothing here can serve a
   * roster or a group row older than the request it joined.
   */
  private joinInFlight<T>(key: string, run: () => Promise<T>): Promise<T> {
    const pending = this.inFlightReads.get(key) as Promise<T> | undefined;
    if (pending) return pending;
    const p = run().finally(() => this.inFlightReads.delete(key));
    this.inFlightReads.set(key, p);
    return p;
  }

  /**
   * `GET /api/mls/groups/:id` as status + body text, shared by every simultaneous reader. The two
   * public readers ({@link getGroupMeta}, {@link getGroupServerStatus}) parse it differently but ask
   * the same question, and each used to send its own request (14 calls for 7 groups, HAR 2026-10-05).
   */
  private readGroupRow(groupId: string): Promise<{
    ok: boolean;
    status: number;
    text: string;
    fromApi: boolean;
    contentType: string | null;
    serverNow: number | undefined;
  }> {
    const primed = this.primedGroupRows.get(groupId);
    if (primed) {
      this.primedGroupRows.delete(groupId);
      return primed instanceof Error ? Promise.reject(primed) : Promise.resolve(primed);
    }
    return this.joinInFlight(`group:${groupId}`, async () => {
      // `no-store`: the answer's `Date` is the server's clock NOW (`GroupMeta.serverNow`), which a
      // stored answer would not be.
      const res = await this.f(`${this.historyUrl}/api/mls/groups/${encodeURIComponent(groupId)}`, {
        headers: await this.auth(),
        cache: 'no-store',
      });
      return {
        ok: res.ok,
        status: res.status,
        text: res.ok ? await res.text() : '',
        // WHO ANSWERED, read from the head (`responseOrigin`): a portal's page is not a group row.
        fromApi: responseOrigin(res) === 'gateway',
        contentType: res.headers.get('content-type'),
        serverNow: serverDateOf(res),
      };
    });
  }

  /** Returns all groups `userId` belongs to, including soft-deleted tombstones (`deletedAt`). */
  async getUserGroups(userId: string): Promise<UserGroupRow[]> {
    // ONE REQUEST FOR SIMULTANEOUS ASKERS (WP-W4): the boot reads this list from the conversation
    // load, the sweep and the reconcile, three requests for one answer.
    return this.joinInFlight(`${userId}:user-groups`, async () => {
      const res = await this.f(`${this.historyUrl}/api/mls/users/${userId}/groups`, {
        headers: await this.auth(),
      });
      if (!res.ok) {
        throw await refusalFromResponse(res, 'getUserGroups failed');
      }
      // THE LIST'S `Date` IS A SERVER TIME AFTER EVERY NAME IT RETURNS was stated: a row named from
      // it shows a name whose frame was stamped no later than this answer. Noted (serverClock.ts),
      // it is what a rename made over such an undated name dates its base by (`PendingRename
      // .serverSeenAt`) - only from the API's own answer, never a portal's.
      if (responseOrigin(res) === 'gateway') noteServerTime(userId, serverDateOf(res));
      return (await res.json()) as UserGroupRow[];
    });
  }

  /**
   * Server status of a group, distinguishing a CONFIRMED absence from network uncertainty -
   * something `getGroupMeta` (which throws on the uncertainty) does not say in one value. `GET /api/mls/groups/:id`
   * queries `dm_groups` WITHOUT a membership check and answers `{ found: false }` if the row does
   * not exist, hence:
   *  - `'absent'` : the delivery service's own JSON says the `dm_groups` row does not exist -> group
   *    really gone (never created / hard-purged). The only case where discovery may auto-delete the
   *    conversation, so it is read from an ALLOWLIST of one answer.
   *  - `'error'`  : anything else - a network failure, any non-2xx (a 404 included: the handler never
   *    sends one, so it is an edge, a portal or a misrouted deploy, and a route-level 404 would
   *    otherwise purge EVERY group at once), a 2xx that is not the API's JSON -> delete NOTHING.
   *  - `GroupMeta`: the row exists (live group, `deletedAt` tombstone, or exclusion) -> keep the
   *    conversation locally (banner + manual deletion).
   */
  async getGroupServerStatus(groupId: string): Promise<'absent' | 'error' | GroupMeta> {
    let res: Awaited<ReturnType<MlsDeliveryApi['readGroupRow']>>;
    try {
      res = await this.readGroupRow(groupId);
    } catch {
      return 'error';
    }
    // ANY non-2xx is doubt, a 404 included - see the doc comment: never purge on it. Only the 404
    // ACCUSES: the handler never sends one, so it names a misrouted deploy or an edge in the way.
    // Every other status (a 5xx, a gateway's 502, a WAF) is the same answer for every group of the
    // sweep, so it is a debug line here and ONE line per sweep in `discoverMissingGroups`.
    if (!res.ok) {
      if (res.status === 404) {
        console.warn(
          `[MLS] group ${groupId.slice(0, 8)} status answered 404, which the delivery service never sends - an edge or a misrouted deploy; unknown, nothing purged`
        );
      } else {
        console.debug(
          `[MLS] group ${groupId.slice(0, 8)} status answered ${res.status} - unknown, nothing purged`
        );
      }
      return 'error';
    }
    // 'absent' PURGES the local conversation and its MLS state, so it is read only from the
    // delivery service's own JSON: the handler answers `{ found: false }` (an object with no id)
    // for a missing row. A 2xx that is not that JSON - a captive portal's page, an empty untyped
    // body (also what a server older than that answer sends for its bare `null`), a body that does
    // not parse - is NO ANSWER, and doubt never purges. [[lifecycle]]
    if (!res.fromApi) {
      // A portal answers every group alike: debug here, one line per sweep at the caller.
      console.debug(
        `[MLS] group ${groupId.slice(0, 8)} status answered ${res.status} without the delivery service's JSON - unknown, nothing purged`
      );
      return 'error';
    }
    let g: unknown;
    try {
      g = JSON.parse(res.text);
    } catch (e) {
      console.warn(
        `[MLS] group ${groupId.slice(0, 8)} status answered ${res.status} with an unparseable body (${String(e)}) - unknown, nothing purged`
      );
      return 'error';
    }
    // ONLY the handler's explicit `{ found: false }` is an absence: any other shape without an id
    // (a bare `null`, an array, an object of another shape) is a body nobody documented, and doubt
    // never purges.
    if (g && typeof g === 'object' && (g as { found?: unknown }).found === false) return 'absent';
    const id =
      g && typeof g === 'object'
        ? ((g as { id?: unknown; groupId?: unknown }).groupId ?? (g as { id?: unknown }).id)
        : undefined;
    if (typeof id !== 'string' || !id) {
      console.warn(
        `[MLS] group ${groupId.slice(0, 8)} status answered ${res.status} with JSON that is neither a group nor { found: false } - unknown, nothing purged`
      );
      return 'error';
    }
    // The one mapping, every field said - the epochs included, which the call wait proves by. The
    // server's clock is the API's own (`fromApi` is established above).
    return groupMetaOfRow(g as object, id, res.serverNow);
  }

  /**
   * Lists the groups THIS user deliberately dismissed (manual deletion/leave).
   * Discovery purges every local conversation present in this set - across all of the user's
   * devices. Never rejects and never logs: the outcome is a {@link DismissedGroupsRead}, and the
   * caller says a failure where it USES the list (a failure reads as nothing dismissed - never purge
   * on a doubt).
   */
  async getDismissedGroups(): Promise<DismissedGroupsRead> {
    try {
      const res = await this.f(
        `${this.historyUrl}/api/mls/users/${encodeURIComponent(this.userId)}/dismissed-groups`,
        { headers: await this.auth() }
      );
      if (!res.ok) return { kind: 'refused', status: res.status };
      const arr = await res.json();
      return {
        kind: 'listed',
        groupIds: Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [],
      };
    } catch (e) {
      return { kind: 'failed', transport: isTransportFailure(e), error: e };
    }
  }

  /**
   * The endings feed: the conversations that ended for this person since THIS device last
   * acknowledged it (`GET /api/mls/users/:id/ended-groups`). Classified here, never rejects, never
   * logs - see {@link EndedGroupsRead}. Reading moves nothing server-side.
   */
  async getEndedGroups(): Promise<EndedGroupsRead> {
    try {
      const res = await this.f(
        `${this.historyUrl}/api/mls/users/${encodeURIComponent(this.userId)}/ended-groups`,
        { headers: await this.auth(), cache: 'no-store' }
      );
      if (!res.ok) return { kind: 'refused', status: res.status };
      const body = (await res.json()) as Partial<{
        entries: unknown;
        through: unknown;
        more: unknown;
        pending: unknown;
      }>;
      const entries = Array.isArray(body.entries)
        ? body.entries.filter(
            (e): e is { groupId: string; reason: 'deleted' | 'excluded' } =>
              typeof e?.groupId === 'string' && (e.reason === 'deleted' || e.reason === 'excluded')
          )
        : [];
      return {
        kind: 'listed',
        entries,
        through: typeof body.through === 'string' ? body.through : '0',
        more: body.more === true,
        pending: typeof body.pending === 'number' ? body.pending : 0,
      };
    } catch (e) {
      return { kind: 'failed', transport: isTransportFailure(e), error: e };
    }
  }

  /**
   * Moves this device's endings cursor through `through`, once the entries it names are consumed.
   * THROWS on a refusal or a transport failure; the one caller catches and logs it (an unmoved
   * cursor only serves the same entries again).
   */
  async acknowledgeEndedGroups(through: string): Promise<void> {
    const res = await this.f(
      `${this.historyUrl}/api/mls/users/${encodeURIComponent(this.userId)}/ended-groups/ack`,
      {
        method: 'POST',
        headers: await this.auth({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ through }),
      }
    );
    if (!res.ok) throw await refusalFromResponse(res, 'acknowledgeEndedGroups refused');
    assertAnsweredByApi(res, 'POST /api/mls/users/ended-groups/ack');
  }

  /**
   * Marks a group as dismissed by this user - a manual delete or leave, propagated to their other
   * devices.
   *
   * THROWS on a refusal or a transport failure, and every caller catches and LOGS it. The call is
   * best-effort - the local purge has already happened - but it is the ONLY thing that propagates a
   * manual delete to the user's other devices, so a silent failure meant the group came back on the
   * next new device with nothing anywhere saying why. Best-effort is a reason not to block, never a
   * reason not to say.
   */
  async dismissGroup(groupId: string): Promise<void> {
    const res = await this.f(
      `${this.historyUrl}/api/mls/users/${encodeURIComponent(this.userId)}/dismissed-groups`,
      {
        method: 'POST',
        headers: await this.auth({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ groupId }),
      }
    );
    if (!res.ok) throw await refusalFromResponse(res, 'dismissGroup refused');
    // The route answers `{ status: 'dismissed' }`: a portal's 200 recorded nothing.
    assertAnsweredByApi(res, 'POST /api/mls/users/dismissed-groups');
  }

  /**
   * Lifts a group's dismiss (re-add via Welcome: the user wants the conversation back).
   * THROWS like {@link dismissGroup}, for the same reason: every caller catches and logs.
   */
  async undismissGroup(groupId: string): Promise<void> {
    const res = await this.f(
      `${this.historyUrl}/api/mls/users/${encodeURIComponent(this.userId)}/dismissed-groups/${encodeURIComponent(groupId)}`,
      { method: 'DELETE', headers: await this.auth() }
    );
    if (!res.ok) throw await refusalFromResponse(res, 'undismissGroup refused');
  }

  /**
   * Fetches group metadata - name, `deletedAt`, and the two epochs.
   *
   * `null` MEANS ONE THING: the server ANSWERED that the group does not exist - the handler's
   * `{ found: false }` on a 200, and nothing else. The handler never sends a 404 (see
   * {@link getGroupServerStatus}), so a 404 is an edge, a portal or a misrouted deploy: doubt, not
   * absence, and it throws like any other non-2xx. Anything that is not an answer THROWS, typed, so
   * a caller never reads a network failure as "not found" (a welcome request was refused as "group
   * not found" for a dropped connection): a transport failure rejects as the
   * {@link TransportFailureError} the fetch layer raised, any non-2xx as an {@link ApiRefusalError}
   * carrying the status, a 2xx that is not the API's (a portal's page, an unparseable body) as a
   * {@link NotFromApiError}, and API JSON of an unknown shape as an {@link UnexpectedApiShapeError}.
   * Every consumer catches and logs it; only a 401/403 may end a session, and that is decided by
   * the renewal layer under `this.f`, never here.
   *
   * Mapped by `groupMetaOfRow`, the one mapping {@link getGroupServerStatus} shares (the epochs read
   * as numbers or not at all - see there).
   */
  async getGroupMeta(groupId: string): Promise<GroupMeta | null> {
    const where = 'GET /api/mls/groups/:id';
    const res = await this.readGroupRow(groupId);
    if (!res.ok) {
      throw new ApiRefusalError(res.status, null, `getGroupMeta refused (${res.status})`, {
        origin: res.fromApi ? 'gateway' : 'edge',
      });
    }
    if (!res.fromApi) throw new NotFromApiError(where, res.status, res.contentType);
    let g: unknown;
    try {
      g = JSON.parse(res.text);
    } catch (e) {
      throw new NotFromApiError(where, res.status, res.contentType, e);
    }
    if (g && typeof g === 'object' && (g as { found?: unknown }).found === false) return null;
    const id =
      g && typeof g === 'object'
        ? ((g as { groupId?: unknown }).groupId ?? (g as { id?: unknown }).id)
        : undefined;
    if (typeof id !== 'string' || !id) {
      throw new UnexpectedApiShapeError(where, res.status, 'a group row or { found: false }');
    }
    // The one mapping (`groupMetaOfRow`), the server's clock from the API's own answer (`fromApi`
    // is established above).
    return groupMetaOfRow(g as object, id, res.serverNow);
  }

  /** Returns outstanding Welcome invitations for a device (used by multi-device sync). */
  async getPendingInvitations(userId: string, deviceId: string): Promise<PendingInvitationRow[]> {
    try {
      const res = await this.f(
        `${this.historyUrl}/api/mls/invitations/pending/${userId}/${deviceId}`,
        {
          headers: await this.auth(),
        }
      );
      if (!res.ok) return [];
      return await res.json();
    } catch {
      return [];
    }
  }

  /**
   * Returns this device's per-group membership rows, each with its status (`pending`/`active`).
   *
   * THROWS RATHER THAN ANSWERING `[]`, because the two are different facts and a caller now DECIDES
   * on the difference. `pending` means a member has been told to Add this device and owes it a
   * Welcome; a recovery seam that read a failed call as "no pending row" would serve itself an
   * external-commit join into a tree an Add is already in flight for, and lose the race about half
   * the time (GRP-4, 2026-08-26). An empty array is the server saying it holds no row; an
   * unreachable server says nothing at all, and must not be able to impersonate an answer.
   */
  async getDeviceMemberships(userId: string, deviceId: string): Promise<DeviceMembershipRow[]> {
    const res = await this.f(
      `${this.historyUrl}/api/mls/device-memberships/${userId}/${deviceId}`,
      {
        headers: await this.auth(),
      }
    );
    if (!res.ok) throw await refusalFromResponse(res, 'device-memberships');
    return await res.json();
  }

  /**
   * Marks a device's group invitation as `pending` or `active`, and says what became of it
   * ({@link InvitationReportOutcome}). Never throws.
   *
   * A REFUSAL IS SAID HERE, because it is an answer no retry changes. A report of `active` promotes
   * an existing seat only, and the server refuses it (`403 NOT_A_MEMBER`, `reason` `no_seat`,
   * `kicked` or `not_on_roster`) otherwise - a device whose pending row was purged before it
   * processed its Welcome then stays unrouted, and without this line its own log never said so.
   *
   * NO ANSWER IS NOT A REFUSAL, and it is returned as its own kind: a transport failure, a 5xx, or
   * a 4xx without the server's typed `code` (a proxy or a firewall speaking) leaves the seat unknown,
   * and the Welcome handler holds its ACK on exactly that (`setupMessageHandler`,
   * `reportOwnSeatActive`).
   *
   * `seatStamp`: a demotion of this device's own `active` seat at the stamp its ask was answered
   * with - refused `SEAT_CHANGED` when the seat was written since.
   */
  async updateInvitationStatus(
    deviceId: string,
    userId: string,
    groupId: string,
    status: 'pending' | 'active',
    opts?: { seatStamp?: string }
  ): Promise<InvitationReportOutcome> {
    let res: Response;
    try {
      // UNDER THE `write` HEAD DEADLINE (`requestDeadline.ts`): a self-demotion awaits this while it
      // HOLDS THE MLS MUTEX for its group (`answeredBySeat`, `runUnderGroupHold`), so a hang would
      // hold that group's Welcome with it. The expiry is a transport failure - `unanswered` below.
      res = await this.trackedFetch(
        this.f,
        `${this.historyUrl}/api/mls/invitations/status`,
        {
          method: 'POST',
          headers: await this.auth({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            deviceId,
            userId,
            groupId,
            status,
            ...(opts?.seatStamp ? { seatStamp: opts.seatStamp } : {}),
          }),
        },
        { requestClass: 'write' }
      );
    } catch (e) {
      console.warn(
        `[MEMBERSHIP] report of ${status} UNANSWERED for group ${groupId.slice(0, 8)}... device ${deviceId}: no response (${e instanceof Error ? e.name : typeof e}) - the seat is unknown: ${String(e)}`
      );
      return { kind: 'unanswered', status: null };
    }
    if (res.ok) return { kind: 'reported' };
    const refusal = await refusalFromResponse(res, 'invitation status report');
    // ONLY THE SERVER'S TYPED CODE IS ITS ANSWER: a 5xx, or a 4xx with no code - written by a proxy,
    // a firewall, a timeout - says nothing of the seat.
    if (refusal.status >= 500 || refusal.code === null) {
      console.warn(
        `[MEMBERSHIP] report of ${status} UNANSWERED for group ${groupId.slice(0, 8)}... device ${deviceId}: ` +
          `status=${refusal.status} code=${refusal.code ?? 'none'} - the server did not say what became of the seat`
      );
      return { kind: 'unanswered', status: refusal.status };
    }
    // `SEAT_CHANGED` is the conditional demotion's expected race answer (a join reported since the
    // seat was read), said at LOG; any other refusal accuses.
    const say = refusal.code === 'SEAT_CHANGED' ? console.log : console.warn;
    say(
      `[MEMBERSHIP] report of ${status} REFUSED for group ${groupId.slice(0, 8)}... device ${deviceId}: ` +
        `status=${refusal.status} code=${refusal.code ?? 'none'} reason=${refusal.reason ?? 'none'}`
    );
    return {
      kind: 'refused',
      status: refusal.status,
      code: refusal.code,
      reason: refusal.reason,
    };
  }

  /**
   * Tells the server WHY this Add refused some devices' KeyPackages, so its hourly stranded-seat
   * report can partition on the cause (`POST mls/invitations/skipped`). The reasons are the typed
   * `SkippedKeyPackageReason` the Rust layer classified from the openmls error variant - never a
   * message. Best effort and NEVER throws: the Add has landed and nothing waits on this, so a failure
   * is logged (a seat left unclassified is the report's `unreported` bucket) and returned as `false`.
   *
   * @returns whether the server stored the report.
   */
  async reportSkippedKeyPackages(
    groupId: string,
    skipped: readonly SkippedDevice[]
  ): Promise<boolean> {
    if (skipped.length === 0) return true;
    console.log(
      `[SKIPPED_REPORT] ${groupId.slice(0, 8)}... reporting ${skipped.length} skipped device(s)`
    );
    try {
      const res = await this.trackedFetch(
        this.f,
        `${this.historyUrl}/api/mls/invitations/skipped`,
        {
          method: 'POST',
          headers: await this.auth({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            groupId,
            skipped: skipped.map((s) => ({ deviceId: s.deviceId, reason: s.reason })),
          }),
        },
        { requestClass: 'write' }
      );
      if (res.ok) return true;
      console.warn(
        `[SKIPPED_REPORT] ${groupId.slice(0, 8)}... REFUSED status=${res.status} - the server keeps no reason for ${skipped.length} seat(s)`
      );
    } catch (e) {
      console.warn(
        `[SKIPPED_REPORT] ${groupId.slice(0, 8)}... UNANSWERED (${e instanceof Error ? e.name : typeof e}) - the server keeps no reason for ${skipped.length} seat(s): ${String(e)}`
      );
    }
    return false;
  }

  /** Notifies the server to remove a stale leaf from the MLS tree (device lost its local state). Used alongside `removeMemberDevice` when a `DuplicateSignature` error is detected. */
  async kickStaleDevice(deviceId: string, userId: string, groupId: string): Promise<void> {
    const res = await this.f(`${this.historyUrl}/api/mls/kick-stale-device`, {
      method: 'POST',
      headers: await this.auth({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ deviceId, userId, groupId }),
    });
    if (!res.ok) throw await refusalFromResponse(res, 'kickStaleDevice failed');
  }

  /** Deletes the membership row for a specific device+group pair. Returns `{ affected: 0 }` on error. */
  async deleteDeviceMembership(
    userId: string,
    deviceId: string,
    groupId: string
  ): Promise<{ status: string; affected: number }> {
    try {
      const res = await this.f(
        `${this.historyUrl}/api/mls/device-memberships/${encodeURIComponent(userId)}/${encodeURIComponent(deviceId)}/${encodeURIComponent(groupId)}`,
        { method: 'DELETE', headers: await this.auth() }
      );
      if (!res.ok) {
        const refusal = await refusalFromResponse(res, 'deleteDeviceMembership');
        // AN EXPECTED RACE, NOT A FAILURE: the invitation this sweep read as pending was honoured
        // meanwhile, so the row is `active` and only its owner ends it. Nothing is owed.
        if (refusal.status === 403 && refusal.code === 'MEMBERSHIP_NOT_ALLOWED') {
          console.debug(
            `[MLS] deleteDeviceMembership: group=${sanitizeForLog(groupId)} device=${sanitizeForLog(deviceId)} is active now - left to its owner`
          );
          return { status: 'refused', affected: 0 };
        }
        console.error(`deleteDeviceMembership failed: ${res.status} code=${refusal.code}`);
        return { status: 'error', affected: 0 };
      }
      return await res.json();
    } catch (e) {
      console.error('Failed to delete device membership', e);
      return { status: 'error', affected: 0 };
    }
  }

  /** Deletes all group membership rows for a device (used when removing a device from the account). */
  async deleteAllDeviceMemberships(
    userId: string,
    deviceId: string
  ): Promise<{ status: string; affected: number }> {
    try {
      const res = await this.f(
        `${this.historyUrl}/api/mls/device-memberships/${encodeURIComponent(userId)}/${encodeURIComponent(deviceId)}`,
        { method: 'DELETE', headers: await this.auth() }
      );
      if (!res.ok) {
        console.error(`deleteAllDeviceMemberships failed: ${res.status}`);
        return { status: 'error', affected: 0 };
      }
      return await res.json();
    } catch (e) {
      console.error('Failed to delete all device memberships', e);
      return { status: 'error', affected: 0 };
    }
  }

  /**
   * Deletes a device server-side and bans its id. `reason: 'retired'` is said ONLY by an install
   * retiring the id its own rotation abandoned (`abandonedDevices.ts`); without it the server records
   * the OWNER's revocation, which makes the device holding that id wipe itself rather than enrol
   * again.
   */
  async deleteDevice(
    userId: string,
    deviceId: string,
    reason?: 'retired'
  ): Promise<{
    status: string;
    groupsCleaned: number;
    keyPackagesDeleted: number;
    oneTimeKeyPackagesDeleted: number;
  }> {
    try {
      const res = await this.f(
        `${this.historyUrl}/api/mls/devices/${encodeURIComponent(userId)}/${encodeURIComponent(deviceId)}${reason ? `?reason=${reason}` : ''}`,
        { method: 'DELETE', headers: await this.auth() }
      );
      if (!res.ok) {
        // The server refuses, as a typed answer, to ban the device the calling session is bound to
        // (`OWN_DEVICE`): classified here, at the throw, so the panel never reads it as a retry.
        if (res.status === 409) {
          const body = await readJsonBody<{ code?: unknown }>(res, '[deleteDevice]');
          if (body?.code === 'OWN_DEVICE') {
            console.warn(`[deleteDevice] refused: ${deviceId} is this session's own device`);
            return {
              status: 'own_device',
              groupsCleaned: 0,
              keyPackagesDeleted: 0,
              oneTimeKeyPackagesDeleted: 0,
            };
          }
        }
        console.error(`deleteDevice failed: ${res.status}`);
        return {
          status: 'error',
          groupsCleaned: 0,
          keyPackagesDeleted: 0,
          oneTimeKeyPackagesDeleted: 0,
        };
      }
      return await res.json();
    } catch (e) {
      console.error('Failed to delete device', e);
      return {
        status: 'error',
        groupsCleaned: 0,
        keyPackagesDeleted: 0,
        oneTimeKeyPackagesDeleted: 0,
      };
    }
  }
}

/** The body of `GET .../revoked-leaves`, as the server sends it and as the bulk key-group read carries it. */
export interface RevokedLeavesListingWire {
  revoked?: unknown;
  held?: unknown;
}

/**
 * The listing {@link MlsDeliveryApi.fetchRevokedLeaves} intersects with a tree: `revoked` (the
 * revoked devices among the group's rows) and `held` (the device keys those rows cover), both as
 * canonical identities. ONE PARSER for the `GET` and for the bulk read, so the two can never read
 * the same bytes differently. THROWS on a body that is not a listing, or a `revoked` entry that
 * names no device (skipping it would read as "not revoked").
 */
function parseRevokedLeavesListing(
  groupId: string,
  data: RevokedLeavesListingWire
): { revoked: Set<string>; held: Set<string> } {
  if (!Array.isArray(data.revoked) || !Array.isArray(data.held)) {
    throw new Error(`revoked-leaves of ${groupId.slice(0, 8)}... answered no list`);
  }
  // A `revoked` entry that names no device is NOT skipped: skipping it would read as "not revoked"
  // for a leaf the server meant to name, so the whole answer is refused (the pass removes nobody).
  const revoked = new Set<string>();
  for (const entry of data.revoked as Array<{ userId?: unknown; deviceId?: unknown } | null>) {
    const key =
      typeof entry?.userId === 'string' && typeof entry.deviceId === 'string'
        ? canonicalIdentity(`${entry.userId}:${entry.deviceId}`)
        : null;
    if (key === null) {
      throw new Error(`revoked-leaves of ${groupId.slice(0, 8)}... answered a malformed entry`);
    }
    revoked.add(key);
  }
  // A `held` entry that names no device only sends its leaf to the POST (never a wrong answer),
  // so it is skipped - and said, since a server that writes one is broken.
  const held = new Set<string>();
  let malformedHeld = 0;
  for (const entry of data.held) {
    const key = typeof entry === 'string' ? canonicalIdentity(entry) : null;
    if (key === null) malformedHeld++;
    else held.add(key);
  }
  if (malformedHeld > 0) {
    console.warn(
      `[MLS] revoked-leaves of ${groupId.slice(0, 8)}...: ${malformedHeld} malformed held entr(y/ies) skipped - those leaves are asked by POST`
    );
  }
  return { revoked, held };
}
