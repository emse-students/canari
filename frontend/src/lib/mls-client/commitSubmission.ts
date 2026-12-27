/**
 * The submission of a staged commit, and how its outcome is decided when no answer came back.
 *
 * ## The question a lost answer leaves open
 *
 * A structural commit is staged, submitted to the server's epoch gate, then merged on the accept or
 * cleared on the refusal (`BaseMlsService.runCommitTransaction`). When the submission gets NO
 * answer, "not landed yet" and "never landed" look the same from here: the request may still be on
 * its way, or it was taken and only its answer lost. Reading the server's commit log at that moment
 * cannot tell them apart - an empty log answers "not yet" as well as "never" - so a clear decided
 * from it races the request in flight. That is a race that heals, which is still a defect.
 *
 * ## Making the answer definitive instead
 *
 * The SAME bytes are submitted again. The gate answers a commit it already accepted from this device
 * at that base epoch as accepted again (`duplicate`), and anything else definitively:
 *
 * - accepted, first time or duplicate -> merge (and, for an Add, deliver its Welcome);
 * - refused for a reason that is an answer (another commit took the epoch, a 4xx) -> clear, catch up;
 *   except a `409 SEAT_CLAIM_OVERTAKEN`, which refuses only the copy that got it: the first request
 *   reads its own claim when it arrives, and may still land;
 * - still no answer -> UNKNOWN: the staged commit is KEPT and checkpointed, and nothing else is
 *   committed or sent in that group until a resubmission answers - at the next connection, the next
 *   send or commit in the group, or a replay that finds the log decided at that epoch.
 *
 * ## One store, one call
 *
 * The record is kept BESIDE the staged commit, in the MLS state itself
 * (`mls-core/src/pending_submission.rs`), and written by the SAME platform call that stages the
 * commit, from the client's {@link CommitIntent} and the stage's own output. A checkpoint does not
 * take the MLS lock, so it can run between any two calls the client makes; one call leaves it no
 * moment to export a staged commit without its record. A staged commit found with no record was
 * therefore never submitted through the gate, and clearing it is definitive. No clock decides
 * anything.
 */
import { commitAdmits } from './commitAdmits';
import { ratchetTreeBase64OfGroupInfo } from './groupInfoRatchetTree';
import type { CommitRemoval } from './mlsDeliveryApi';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { SessionExpiredError } from '$lib/stores/auth';
import { toBase64 } from '$lib/utils/hex';
import { DEADLINE_MS } from '$lib/utils/requestDeadline';
import { TransportFailureError } from '$lib/utils/transportFailure';

/** One submission: everything needed to send exactly the same request again. */
export interface CommitSubmission {
  groupId: string;
  /** The epoch the commit was staged on; the gate is asked to move the group from it. */
  baseEpoch: number;
  /** The commit, base64, byte for byte the one submitted - the gate's duplicate test is equality. */
  commit: string;
  /** The external-join base for `baseEpoch + 1`, base64, as submitted. */
  groupInfo: string;
  excludeDeviceIds?: string[];
  /** The devices the commit adds - also the recipients of its Welcome. */
  admits?: Array<{ userId: string; deviceId: string }>;
  removes?: CommitRemoval[];
  /**
   * The seat generation the member's invitation this Add carries read with its roster baseline
   * ({@link CommitInvitation.seatGeneration}) - sent so the gate orders a Decline or a removal
   * against when the member decided. Absent for every other commit.
   */
  invitationSeatGeneration?: number;
  /**
   * Set only on the commit built again after a `queued_frame_would_strand` refusal and a drain of the
   * queue: the gate then accepts what it refused (`BaseMlsService.runCommitTransaction`). Never part
   * of a stage's record - a client decision about THIS request.
   */
  afterDrain?: boolean;
  /**
   * An Add's Welcome, base64. Kept because the Welcome is a SEPARATE request made after the
   * accept: a commit accepted only through a later resubmission has nobody left to send it.
   */
  welcome?: string;
  /**
   * The Welcome the request carries INSIDE the commit ({@link inlineWelcomeOf}): present for a
   * single-target Add or replace whose Welcome and tree fit the body, so the server stores the
   * Welcome in the transaction that advances the epoch. Derived from the record alone, so a
   * resubmission carries the first request's bytes - except across a flip of
   * {@link INLINE_WELCOME_ENABLED} (an update between two submissions), where the two requests
   * may differ; that is harmless, the server answers the second as a duplicate of the accepted
   * commit and the separate Welcome request still follows.
   */
  inlineWelcome?: InlineWelcome;
}

/** The Welcome a commit request carries, as `POST /api/mls/commit` names it (`welcome`). */
export interface InlineWelcome {
  userId: string;
  deviceId: string;
  /** The Welcome, base64 - the bytes `sendWelcome` would send as `welcomePayload`. */
  payload: string;
  /** The tree of the epoch the commit creates, base64 - what `sendWelcome` sends as its tree. */
  ratchetTree: string;
}

/**
 * The most base64 characters a commit request may hold once the Welcome and its tree ride in it:
 * the commit, its base (which holds the tree already), the Welcome and the tree again. The server
 * parses a 10 MiB JSON body and each opaque field is bounded by that; this stays clear of it, so a
 * group so large that the doubled tree would not fit keeps the Welcome in its own request after the
 * accept - decided from the sizes in hand, never learned from a refusal.
 */
export const INLINE_WELCOME_BODY_BUDGET = 8 * 1024 * 1024;

/**
 * THE ONE SWITCH of the inline Welcome - OFF in the build that ships the server's acceptance.
 *
 * Store builds reach users before the estate serves the same release, and a server that predates
 * the field answers an UNTYPED 400 to a commit naming `welcome`, which the client reads as a
 * definitive refusal (the stage is cleared). So the server learns to accept `welcome` in one stable
 * and the client starts sending it in the NEXT one (two-stable rollout, lead's decision 2026-12-27;
 * the follow-up is `docs/wiki/backlog.d/mls-inline-welcome-client-switch-on.md`). Turning this on
 * is guarded by `commitSubmission.rollout.test.ts`: it fails until the changelog of a SHIPPED
 * stable carries the server change ({@link INLINE_WELCOME_SERVER_FRAGMENT}).
 */
export const INLINE_WELCOME_ENABLED = false;

/**
 * What {@link inlineWelcomeOf} reads - a TEST SEAM and nothing else: it starts as
 * {@link INLINE_WELCOME_ENABLED} and only a test moves it, so the specs can exercise the composed
 * request while the shipped constant stays off.
 */
export const inlineWelcomeGate = { on: INLINE_WELCOME_ENABLED };

/**
 * The changelog fragment of the server change that accepts `welcome`: while this file sits in
 * `changelog.d/` no stable carries the change, and the rollout test keeps the switch off.
 */
export const INLINE_WELCOME_SERVER_FRAGMENT = 'mls-foreground-add-welcome-in-the-commit.md';

/**
 * THE WELCOME THAT TRAVELS WITH ITS COMMIT, or `undefined` when it goes in a request of its own.
 *
 * Inline only for ONE admitted device with a Welcome: the server's gate takes one Welcome with a
 * commit (the background re-add's shape), and a bulk Add's single Welcome for several devices stays
 * a separate request. The tree is read out of the staged base (`groupInfoRatchetTree.ts`) because
 * the merge that makes it exportable only follows the accept.
 *
 * Why it matters: with the Welcome stored by a second request, the admitted seat reads `pending`
 * with no Welcome queued between the accept and that request - the shape of a genuinely lost
 * Welcome, which a stale ask is answered against (`admit_redundant`).
 */
export function inlineWelcomeOf(
  admits: ReadonlyArray<{ userId: string; deviceId: string }>,
  record: Pick<StagedRecord, 'commit' | 'groupInfo' | 'welcome' | 'baseEpoch'>,
  enabled: boolean = inlineWelcomeGate.on
): InlineWelcome | undefined {
  if (!enabled || admits.length !== 1 || !record.welcome) return undefined;
  // The base must be the one of the epoch the commit CREATES: base epoch + 1.
  const ratchetTree = ratchetTreeBase64OfGroupInfo(record.groupInfo, record.baseEpoch + 1);
  if (!ratchetTree) return undefined;
  const payload = toBase64(record.welcome);
  const size =
    payload.length +
    ratchetTree.length +
    (record.commit.length + record.groupInfo.length) * (4 / 3);
  if (size > INLINE_WELCOME_BODY_BUDGET) {
    console.warn(
      `[COMMIT] the Welcome and tree of ${admits[0].deviceId} would make a ${Math.round(size)}-byte ` +
        'request - sent in a request of its own after the accept'
    );
    return undefined;
  }
  return { userId: admits[0].userId, deviceId: admits[0].deviceId, payload, ratchetTree };
}

/**
 * What this client says about a commit BEFORE it is staged, handed to the stage itself so the
 * platform records it with the commit in one call. Everything else a submission carries is the
 * stage's own output.
 */
export interface CommitIntent {
  groupId: string;
  /** This device, `userId:deviceId` - never one of the commit's admits. */
  self: string;
  excludeDeviceIds?: string[];
  removes?: CommitRemoval[];
  /** For an Add of several devices: the device of each key package, by position. */
  keyPackageDevices?: string[];
  /**
   * Present only when the commit is the Add of a MEMBER'S INVITATION ({@link CommitInvitation}): the
   * one Add no durable server row re-derives, so the only one a lost commit must re-plan
   * (`owedInvitations.ts`). Not part of the request.
   */
  invitation?: CommitInvitation;
}

/**
 * What a member's invitation rests on, written into the intent of its Add so it outlives the gesture
 * - the stage and its record are in the MLS state, on disk before the first request leaves:
 * - `users`: the people invited (user ids, lower-cased as the invitation normalises them);
 * - `rostered`: those of them who were on the conversation's roster when the invitation BEGAN - the
 *   baseline a later re-plan compares against, so a person taken off it meanwhile (removed, or a
 *   join ask declined) is never brought back. ABSENT when that roster could not be read: a re-plan
 *   then has no premise to stand on and is abandoned, never guessed.
 * - `seatGeneration`: the group's seat generation the server read BEFORE that roster
 *   (`getGroupRosterAtGeneration`) - when the member decided, as the counter every Decline and
 *   removal moves. Sent with the Add (`invitationSeatGeneration`), and kept here so a re-plan sends
 *   the gesture's own number, never a later one. ABSENT when the roster was not read, or the server
 *   predates the number.
 */
export interface CommitInvitation {
  users: string[];
  rostered?: string[];
  seatGeneration?: number;
}

/**
 * The invitation a staged commit's record carries, or `null` - for every commit that is not a
 * member's invitation, and for an intent that does not decode (said by {@link composeSubmission},
 * which reads the same bytes first).
 */
export function invitationOf(record: StagedRecord): CommitInvitation | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(record.intent)) as Partial<CommitIntent>;
    const inv = parsed?.invitation;
    if (!inv || !Array.isArray(inv.users)) return null;
    const users = inv.users.filter((u): u is string => typeof u === 'string');
    const rostered = Array.isArray(inv.rostered)
      ? inv.rostered.filter((u): u is string => typeof u === 'string')
      : undefined;
    const seatGeneration = seatGenerationOf(inv.seatGeneration);
    return users.length > 0
      ? {
          users,
          ...(rostered ? { rostered } : {}),
          ...(seatGeneration !== undefined ? { seatGeneration } : {}),
        }
      : null;
  } catch {
    return null;
  }
}

/** A recorded seat generation, or `undefined` when the value is not one (a non-negative integer). */
function seatGenerationOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** Encodes an intent for the stage (opaque bytes to the platform). */
export function encodeIntent(intent: CommitIntent): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(intent));
}

/** A staged commit's record, as the platform wrote it in the same call that staged it. */
export interface StagedRecord {
  intent: Uint8Array;
  baseEpoch: number;
  commit: Uint8Array;
  groupInfo: Uint8Array;
  welcome?: Uint8Array;
  addedIndices: number[];
}

/**
 * What a group's state says about its staged commit's record: none (no staged commit, or one that
 * never went through the gate), unreadable (a record that does not decode - the outcome is NOT known
 * from it), or the record itself.
 */
export type PendingSubmissionRead =
  | { status: 'none' }
  | { status: 'unreadable' }
  | { status: 'recorded'; record: StagedRecord };

/**
 * An Add's Welcome a settlement still owes, kept in the MLS state until each recipient is sent it
 * (`mls-core/src/owed_welcome.rs`). The tree is the one of the epoch the Add created, captured at
 * the merge.
 */
export interface OwedWelcome {
  groupId: string;
  welcome: Uint8Array;
  ratchetTree: Uint8Array;
  /** `userId:deviceId` of every device not yet sent it. */
  recipients: string[];
}

/**
 * The submission a record describes - the ONE spelling of it, used for the first request and for
 * every resubmission alike, so both are the same bytes. `null` (said loudly) when its intent does
 * not decode: the record is then unreadable, never "absent".
 */
export function composeSubmission(record: StagedRecord): CommitSubmission | null {
  let intent: CommitIntent;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(record.intent)) as Partial<CommitIntent>;
    if (typeof parsed?.groupId !== 'string' || typeof parsed.self !== 'string') {
      throw new Error('missing fields');
    }
    intent = parsed as CommitIntent;
  } catch (e) {
    console.error('[COMMIT] the intent of a staged commit is UNREADABLE:', String(e).slice(0, 120));
    return null;
  }
  // The devices this commit adds, recorded by the server WITH the advance (`commitAdmits`).
  const admits = commitAdmits(
    intent.excludeDeviceIds,
    intent.keyPackageDevices
      ? record.addedIndices.map((i) => intent.keyPackageDevices![i])
      : undefined,
    intent.self
  );
  // When the member decided, for the gate's Decline and removal order - only an invitation's Add.
  const invitationSeatGeneration =
    admits.length > 0 ? seatGenerationOf(intent.invitation?.seatGeneration) : undefined;
  const inline = inlineWelcomeOf(admits, record);
  return {
    groupId: intent.groupId,
    baseEpoch: record.baseEpoch,
    commit: toBase64(record.commit),
    groupInfo: toBase64(record.groupInfo),
    ...(intent.excludeDeviceIds ? { excludeDeviceIds: intent.excludeDeviceIds } : {}),
    ...(admits.length > 0 ? { admits } : {}),
    ...(invitationSeatGeneration !== undefined ? { invitationSeatGeneration } : {}),
    ...(intent.removes ? { removes: intent.removes } : {}),
    ...(record.welcome ? { welcome: toBase64(record.welcome) } : {}),
    ...(inline ? { inlineWelcome: inline } : {}),
  };
}

/**
 * The commit gate gave no definitive answer to a commit of `groupId` staged on `baseEpoch`, so it is
 * neither merged nor cleared, and nothing else may be committed or sent in the group until a
 * resubmission answers.
 *
 * A {@link TransportFailureError} on purpose: the outcome is unknown BECAUSE no answer came back,
 * and every caller already reads that type as "retry when the server answers", never as final.
 * `why` names the other way an outcome becomes unknown: a stage whose checkpoint threw may be on
 * disk all the same, so it is kept and settled like an unanswered one (`runCommitTransaction`).
 */
export class CommitOutcomeUnknownError extends TransportFailureError {
  constructor(
    readonly groupId: string,
    readonly baseEpoch: number,
    cause: unknown,
    why = 'no definitive answer from the commit gate'
  ) {
    super(
      cause,
      `the commit of ${groupId.slice(0, 8)}... staged on epoch ${baseEpoch} has an UNKNOWN outcome ` +
        `(${why}) - kept until a resubmission answers`
    );
    this.name = 'CommitOutcomeUnknownError';
  }
}

/**
 * THE SERVER ACCEPTED the commit of `groupId` staged on `baseEpoch`, and merging it HERE then
 * failed. The commit LANDED - the members have it - whatever this device's state says, so a caller
 * must never read this as a refusal: the tree this device still holds is the one before the commit.
 * The original failure is the `cause`, and its text stays in the message.
 */
export class AcceptedCommitNotMergedError extends Error {
  constructor(
    readonly groupId: string,
    readonly baseEpoch: number,
    cause: unknown
  ) {
    super(
      `the commit of ${groupId.slice(0, 8)}... staged on epoch ${baseEpoch} was ACCEPTED by the server ` +
        `and its local merge failed: ${String(cause)}`,
      { cause }
    );
    this.name = 'AcceptedCommitNotMergedError';
  }
}

/**
 * NOTHING WAS STAGED: `groupId` still holds an EARLIER commit whose outcome is unknown, and no commit
 * is built on top of one (`runCommitTransaction`). A {@link CommitOutcomeUnknownError} for every
 * caller that only needs "retry when the server answers"; its own type for the one that must tell a
 * member whether THEIR gesture is kept - this one is not, the earlier commit is.
 */
export class PreviousCommitUnresolvedError extends CommitOutcomeUnknownError {
  constructor(groupId: string, epoch: number) {
    super(groupId, epoch, undefined, 'the previous commit of this group is still unresolved');
    this.name = 'PreviousCommitUnresolvedError';
  }
}

/**
 * The platform REFUSED to seal a frame in `groupId`: the state it would seal with holds a staged
 * commit nobody has settled. Read natively, under the manager lock, from the state itself - the
 * session's index of unresolved groups can lag a state that a resume reload swapped under it, so the
 * refusal is the state's answer, typed at the throw. `sendMessage` answers it with the settle a
 * known unresolved group gets, never as a failed send.
 */
export class StagedCommitPendingError extends Error {
  constructor(readonly groupId: string) {
    super(
      `the state refused to seal in ${groupId.slice(0, 8)}...: it holds a staged commit not yet ` +
        'settled - nothing was sealed'
    );
    this.name = 'StagedCommitPendingError';
  }
}

/**
 * A commit of `groupId` staged on `baseEpoch` was CLEARED before anything was sent: the checkpoint
 * that must carry its stage to disk first failed in a way that stored nothing (`checkpointWroteNothing`
 * - a refused write, or one that failed before anything was stored). Definitive, unlike
 * {@link CommitOutcomeUnknownError}: the commit never left, so the group is free for the next one,
 * and a checkpoint that keeps failing (a full quota) costs each commit, not every send of the session.
 */
export class CommitStageNotSavedError extends Error {
  constructor(
    readonly groupId: string,
    readonly baseEpoch: number,
    readonly cause: unknown
  ) {
    super(
      `the commit of ${groupId.slice(0, 8)}... staged on epoch ${baseEpoch} was cleared unsent: its ` +
        `checkpoint stored nothing (${String(cause).slice(0, 120)})`
    );
    this.name = 'CommitStageNotSavedError';
  }
}

/**
 * A commit of `groupId` was asked of a FOLLOWER tab, and refused before anything was staged.
 *
 * Only the leader tab runs this device's MLS state (`tabLeader.ts`): a follower holds a copy loaded
 * once, which it cannot make durable (the version guard refuses its writes once the leader has
 * written) and which the leader never learns from - the leader cannot read a commit of its own leaf
 * back (`OwnPrivateMessage`), so a commit sent from a follower moved the group past the state the
 * leader keeps. Known from leadership, which is a fact here, rather than learnt from a checkpoint
 * that fails.
 */
export class FollowerTabCommitError extends Error {
  constructor(readonly groupId: string) {
    super(
      `a commit of ${groupId.slice(0, 8)}... was asked of a follower tab - only the leader tab ` +
        'commits, so nothing was staged'
    );
    this.name = 'FollowerTabCommitError';
  }
}

/**
 * A commit, an external join or a group creation was asked of a service whose commits are FENCED
 * ({@link BaseMlsService.fenceCommits}): it is closing - the browser-wide worker is handing the state
 * over, or the client was destroyed - and a commit granted now would land after the final checkpoint,
 * so the successor would load a state without that epoch. Refused before anything is staged. A TYPE,
 * apart from {@link FollowerTabCommitError}, whose consumer tells the user to use the main tab: this
 * refusal has nothing to do with another tab.
 */
export class CommitsFencedError extends Error {
  constructor(readonly groupId: string) {
    super(
      `a commit of ${groupId.slice(0, 8)}... was asked of a client whose commits are fenced - it is closing, so nothing was staged`
    );
    this.name = 'CommitsFencedError';
  }
}

/**
 * A key package was asked of a tab whose copy of the MLS state is not the leader's (a follower, or
 * a leader promoted in place before its reload), and refused before anything was minted: a key
 * package's private half would live only in that copy, so a peer's Welcome to it could never be
 * opened by the state that is kept. Same fact as {@link FollowerTabCommitError} (`refusesCommitsHere`).
 */
export class FollowerTabKeyPackageError extends Error {
  constructor() {
    super(
      'a key package was asked of a tab whose MLS copy is not the leader copy - only that copy may ' +
        'mint one, so nothing was minted or published'
    );
    this.name = 'FollowerTabKeyPackageError';
  }
}

/**
 * An MLS frame of `groupId` was asked of a tab whose copy of the MLS state is not the leader's (a
 * follower, or a leader promoted in place before its reload), and refused before anything was
 * encrypted. Same fact as {@link FollowerTabCommitError} (`refusesCommitsHere`): a frame sealed on a
 * copy spends a send generation the leader's state never learns of, and the shared send ledger it
 * bumps then describes neither. A follower hands a frame to the leader instead
 * (`mls-client/frameFromAnyTab.ts`), so reaching this is a caller that was not routed there.
 */
export class FollowerTabSendError extends Error {
  /**
   * @param refusal `follower`: the tab follows - its caller was not routed to the leader (a defect);
   *   `reload-owed`: the tab was promoted in place and reloads - an expected refusal, the gesture is
   *   refused rather than lost; `lead-lost`: a send begun while this document led found that the
   *   lead had left it (a leader suspended by the browser, or one that handed the lead to a visible
   *   tab, releases the lock - `tabLeader.ts`) - expected, nothing was posted and the leader sends it.
   *   Raised at every point of `BaseMlsService.sendMessage` the loss can be met before the post: at
   *   its entry (`lostLeadSinceLoad`), after the settlement of a kept commit the loss left unfinished,
   *   at the last synchronous step before the encrypt (nothing sealed), and after the send's count is
   *   durable (sealed and counted, so no reload re-issues its generation). A loss met during the post
   *   is a frame on the wire: sent.
   */
  constructor(
    readonly groupId: string,
    readonly refusal: 'follower' | 'reload-owed' | 'lead-lost' = 'follower'
  ) {
    super(
      refusal === 'reload-owed'
        ? `an MLS frame of ${groupId.slice(0, 8)}... was asked of a tab that has just become the ` +
            'leader and reloads - nothing was encrypted'
        : refusal === 'lead-lost'
          ? `an MLS frame of ${groupId.slice(0, 8)}... was not posted: the lead left this tab ` +
            'during the send - the leader sends it'
          : `an MLS frame of ${groupId.slice(0, 8)}... was asked of a follower tab - only the leader tab ` +
            'sends, so nothing was encrypted'
    );
    this.name = 'FollowerTabSendError';
  }
}

/**
 * Whether a THROWN FIRST submission is a definitive refusal: the server answered with a 4xx, which
 * it sends only before the epoch gate is reached (a malformed commit, a committer not allowed, an
 * expired token, a rate limit) - so the commit did not land, and no earlier request of it exists.
 * A 5xx, a gateway error or a transport failure is NOT one: the advance may have committed before
 * the answer was lost. A RESUBMISSION reads some of these 4xx differently
 * ({@link refusesOnlyThisRequest}).
 *
 * A {@link SessionExpiredError} is one too: the refresh cookie proven dead, either before anything
 * was sent (no token to send with) or by the renewal after the request's 401 (`renewOn401.ts`) - in
 * every case no request of these bytes reached the gate. A renewed token refused too arrives as a
 * 401 `ApiRefusalError` (`DeliveryRefusedRenewedTokenError`) and is read by the status above.
 */
export function isDefinitiveCommitRefusal(error: unknown): boolean {
  return (
    error instanceof SessionExpiredError ||
    (error instanceof ApiRefusalError && error.status >= 400 && error.status < 500)
  );
}

/**
 * Whether a 4xx answers THIS REQUEST rather than the commit's bytes: a 401 or a 403 from the auth
 * guard (a session that expired, a device revoked since, a committer no longer a member) or a 429
 * from the throttler, all given before the gate. On a resubmission they say nothing of the EARLIER
 * request of the same bytes, which may have landed - an expired session after an accepted but
 * unanswered commit is exactly that - so the outcome stays UNKNOWN, never refused. So is a
 * {@link SessionExpiredError}: the dead cookie it reports says nothing of an earlier request either.
 */
export function refusesOnlyThisRequest(error: unknown): boolean {
  return (
    error instanceof SessionExpiredError ||
    (error instanceof ApiRefusalError &&
      (error.status === 401 || error.status === 403 || error.status === 429))
  );
}

/**
 * The longest one commit transaction - or one settlement - holds the global MLS lock with requests
 * to the commit gate, each under the `write` head deadline: the resubmission that settles the
 * group's previous commit, then this commit's first request and the resubmission an unanswered one
 * owes. Three deadlines, derived from that deadline and never tuned apart from it. Each request's
 * own deadline adds the time its body needs to leave (`deadlineFor`), so a first request that ran to
 * its deadline leaves room for its resubmission only when no settlement request ran before it;
 * after one, the resubmission that no longer fits is not sent and the outcome stays unknown.
 *
 * A BOUND, NOT A DECISION: a resubmission the budget does not let start leaves the outcome UNKNOWN
 * (the stage kept, the next settlement decides); a first request it does not let start is never
 * sent, so its stage is cleared and the commit refused.
 */
export const COMMIT_LOCK_HOLD_BUDGET_MS = 3 * DEADLINE_MS.write;

/** The instant the lock-hold budget of a transaction entered at `now` runs out. */
export function commitLockHoldEndsAt(now: number = Date.now()): number {
  return now + COMMIT_LOCK_HOLD_BUDGET_MS;
}

/** Whether a commit-gate request, under the `write` deadline, may still start before `holdEndsAt`. */
export function mayStartCommitRequest(holdEndsAt: number, now: number = Date.now()): boolean {
  return now + DEADLINE_MS.write <= holdEndsAt;
}

/** What the gate answered a resubmission, read the one way every caller reads it. */
export type ResubmissionVerdict = 'accepted' | 'refused' | 'unknown';

/**
 * Reads the gate's ANSWER to a resubmission.
 *
 * `concurrent_commit` is UNKNOWN on a resubmission, never a refusal: the commit lock it reports may
 * be held by this device's own original request, still being validated.
 *
 * `epoch_mismatch` IS DEFINITIVE, WHATEVER EPOCH IT NAMES, because the gate answers it nowhere
 * without first asking its commit log whether THESE bytes from THIS device already landed at the
 * base (`answerIfAlreadyAccepted`, `messaging.service.ts`): at its admits pre-check, at the strict
 * gate, and when the advance was lost to another commit. That last one is the overlap the server's
 * 5 s commit lock against this client's 30 s deadline allows - our own first request, still inside
 * its transaction, taking the advance from its resubmission - and its log row is committed by the
 * time the update finds nothing to move, so the overlap is answered `duplicate`.
 */
export function resubmissionVerdict(answer: {
  accepted: boolean;
  reason?: string;
  currentEpoch?: number;
}): ResubmissionVerdict {
  if (answer.accepted) return 'accepted';
  return answer.reason === 'concurrent_commit' ? 'unknown' : 'refused';
}
