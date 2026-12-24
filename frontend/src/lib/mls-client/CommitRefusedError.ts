/**
 * The server's epoch gate refused a staged commit, which was then rolled back without a merge.
 *
 * A TYPE, BECAUSE A CALLER HAS TO TELL "SOMEBODY ELSE'S COMMIT WON" FROM "THIS FAILED". Until
 * 2026-09-28 the refusal was a plain `Error` whose only discriminator was its text, and the one
 * caller that needed the difference - the admitter of channel-encryption section 20 - gave up on
 * every refusal alike. Measured by NOTIF-21 that day: the newcomer's two live web clients joined
 * the key group by their own external commits in the same second the admitter's Add was built, the
 * Add was refused `epoch_mismatch`, and the newcomer's dead phone - the one device that could not
 * act for itself - was never added.
 *
 * The message keeps its historical spelling so a log reader and older assertions read it the same.
 */
/**
 * The reason a commit carries when the server answered 409 `SEAT_CLAIM_OVERTAKEN` on every one of
 * its {@link SEAT_CLAIM_OVERTAKEN_MAX_ATTEMPTS} submissions: each time, an unrelated eviction moved
 * the group's seat generation while a seat the commit writes was being decided, so the WHOLE commit
 * was refused and nothing advanced. The epoch did not move, so a caller that retries only past a
 * moved epoch must retry on this reason too - each refusal proves an eviction.
 */
export const SEAT_CLAIM_OVERTAKEN_REASON = 'seat_claim_overtaken';

/**
 * How many times `runCommitTransaction` submits one commit the server refuses `SEAT_CLAIM_OVERTAKEN`,
 * rebuilding it in between. A BOUND, NOT THE TERMINATION CONDITION: each refusal proves an eviction
 * landed in that window, and evictions are rare; this only keeps a group evicting without pause
 * from holding the MLS lock.
 */
export const SEAT_CLAIM_OVERTAKEN_MAX_ATTEMPTS = 3;

/**
 * The reason a commit carries when it was not even staged because its transaction had spent the
 * MLS lock budget (`COMMIT_LOCK_HOLD_BUDGET_MS`, `commitSubmission.ts`) settling an earlier commit
 * of the group. Nothing was sent; the settlement moved the group, so a retry builds on its result.
 */
export const COMMIT_LOCK_BUDGET_SPENT_REASON = 'lock_budget_spent';

export class CommitRefusedError extends Error {
  /**
   * @param reason - the server's refusal reason (`epoch_mismatch`, `concurrent_commit`, ...).
   * @param baseEpoch - the epoch the refused commit was built on.
   * @param currentEpoch - the server's epoch at the refusal, when it reported one.
   * @param retryAfterMs - `rate_limited` only: how long the server asked this account to wait
   *   before its next commit (`commitRateLimit.ts`); null for every other reason, or
   *   when the server named no wait.
   * @param userIds - `admit_refused` only: the people the gate may not admit, whom the commit is
   *   rebuilt without ({@link refusedAdmits}); null for every other reason.
   * @param devices - `admit_redundant` only: the devices whose seat already holds the Add's answer,
   *   whom a bulk Add is rebuilt without ({@link redundantAdmits}); null for every other reason.
   * @param refused - `admit_refused` from a key group only: why each person is refused
   *   ({@link refusedAdmitReasons}); null from a conversation's gate and from an older server.
   */
  constructor(
    readonly reason: string,
    readonly baseEpoch: number,
    readonly currentEpoch: number | undefined,
    readonly retryAfterMs: number | null = null,
    readonly userIds: string[] | null = null,
    readonly devices: ReadonlyArray<{ userId: string; deviceId: string }> | null = null,
    readonly refused: ReadonlyArray<{ userId: string; reason: string }> | null = null
  ) {
    super(`Staged commit rejected: ${reason}`);
    this.name = 'CommitRefusedError';
  }
}

/**
 * Whether `error` is the gate refusing a commit because ANOTHER commit took, or was taking, the same
 * epoch: `epoch_mismatch` (it landed) or `concurrent_commit` (it held the gate's lock). Both are the
 * same race seen at two instants, and every caller reads them alike - by the TYPE and its `reason`
 * field, never the message.
 */
export function isCommitRaceRefusal(error: unknown): error is CommitRefusedError {
  return (
    error instanceof CommitRefusedError &&
    (error.reason === 'epoch_mismatch' || error.reason === 'concurrent_commit')
  );
}

/**
 * Why a commit the server REFUSED may be rebuilt and submitted again, or `null` when it may not.
 *
 * THE ONE RULE FOR EVERY CALLER THAT REBUILDS A MEMBER'S GESTURE (an admission, a removal), so a
 * lost race ends the same way whoever lost it. TERMINATION IS A PROOF, NEVER A COUNT:
 *
 * - `epoch-moved`: the refusal's catch-up (`catchUpOnRefusedCommit`) took the local epoch past the
 *   one the commit was built on, so one foreign commit was consumed - a rebuild reads the tree that
 *   commit left. A refusal that moved nothing proves nothing, and ends the gesture;
 * - `seat-claim-overtaken`: the whole commit was refused because an unrelated eviction moved the
 *   group's seat generation on every submission `runCommitTransaction` made - each refusal proves
 *   an eviction landed, and the epoch stood still, so the rebuild stages on the same tree.
 *
 * NEVER A REFUSAL ABOUT WHO THE COMMIT ADMITS (`admit_refused`, `committer_not_on_roster`,
 * `admit_redundant`): the same commit is refused again at any epoch - an Add is rebuilt WITHOUT the
 * people instead, and a redundant one is not rebuilt at all (its ask is already answered).
 *
 * NEVER A REFUSAL THE CLIENT ITSELF DECIDED: `rate_limited` (the server asked this account to wait)
 * and `lock_budget_spent` (nothing was even staged) are not races, and a rebuild would only meet them
 * again - whatever the epoch did meanwhile.
 *
 * Read from the TYPE and its fields, never from the message. The epoch is compared with the one the
 * refused commit RECORDED (`baseEpoch`), not one read before the call: a frame processed between that
 * read and the stage would otherwise count as progress the refusal did not make.
 *
 * @param error - what the commit threw.
 * @param epochNow - the local epoch after the refusal.
 */
export function rebuildableRefusal(
  error: unknown,
  epochNow: number
): 'epoch-moved' | 'seat-claim-overtaken' | null {
  if (!(error instanceof CommitRefusedError)) return null;
  if (error.reason === 'rate_limited' || error.reason === COMMIT_LOCK_BUDGET_SPENT_REASON)
    return null;
  // Refused for WHO it admits, not for when: the same commit meets the same answer at any epoch.
  if (
    error.reason === ADMIT_REFUSED_REASON ||
    error.reason === COMMITTER_NOT_ON_ROSTER_REASON ||
    error.reason === ADMIT_REDUNDANT_REASON
  )
    return null;
  if (epochNow > error.baseEpoch) return 'epoch-moved';
  if (error.reason === SEAT_CLAIM_OVERTAKEN_REASON) return 'seat-claim-overtaken';
  return null;
}

/**
 * The reason the gate answers (`{accepted: false, reason, currentEpoch}`) when a member commit would
 * strand THIS device's own undelivered frames: committing moves the device to `baseEpoch + 1`, which
 * opens only the last two past epochs, so a frame still queued for it from further back would be
 * lost by its own gesture. Nothing advanced and the epoch stands: the committer DRAINS its queue
 * (the frames are read and acknowledged, so none is left to strand) and submits again, once
 * ({@link isQueueStrandRefusal}; `BaseMlsService.runCommitTransaction`).
 */
export const QUEUED_FRAME_WOULD_STRAND_REASON = 'queued_frame_would_strand';

/**
 * Whether `error` is the gate's `queued_frame_would_strand` refusal
 * ({@link QUEUED_FRAME_WOULD_STRAND_REASON}), read off the typed {@link CommitRefusedError}, never
 * the message.
 */
export function isQueueStrandRefusal(error: unknown): error is CommitRefusedError {
  return error instanceof CommitRefusedError && error.reason === QUEUED_FRAME_WOULD_STRAND_REASON;
}

/**
 * The reason the gate answers (`{accepted: false, reason, userIds}`) when a commit would give a leaf
 * to a person it may not admit - a departure or a Decline recorded after the Add was decided, a
 * block. Nothing advanced; a commit rebuilt WITHOUT the named people may be submitted again.
 */
export const ADMIT_REFUSED_REASON = 'admit_refused';

/**
 * The reason the gate answers (`{accepted: false, reason, devices}`) when a commit would admit a
 * device whose seat ALREADY HOLDS the answer: it reported its join (`active`), or the Welcome of the
 * commit that admitted it is still queued for it. Judged by the server under the seat lock, from
 * durable state - the ask that led to the Add may be a copy stored before the device was admitted
 * and drained minutes later. Nothing advanced, and the ask is ANSWERED: never rebuilt, never retried
 * ({@link isRedundantAdmit}).
 */
export const ADMIT_REDUNDANT_REASON = 'admit_redundant';

/**
 * Whether `error` is the gate's `admit_redundant` refusal ({@link ADMIT_REDUNDANT_REASON}), read off
 * the typed {@link CommitRefusedError}, never the message.
 */
export function isRedundantAdmit(error: unknown): error is CommitRefusedError {
  return error instanceof CommitRefusedError && error.reason === ADMIT_REDUNDANT_REASON;
}

/**
 * The devices an `admit_redundant` refusal names ({@link isRedundantAdmit}), or `null` when `error`
 * is not that refusal. Nothing advanced; a bulk Add rebuilt WITHOUT them may be submitted again, as
 * for {@link refusedAdmits}. An empty list names nobody, so it proves nothing a rebuild could drop.
 */
export function redundantAdmits(
  error: unknown
): ReadonlyArray<{ userId: string; deviceId: string }> | null {
  return isRedundantAdmit(error) ? (error.devices ?? []) : null;
}

/**
 * The reason the gate answers when the COMMITTER of an Add holds no admitted seat: the refusal is
 * about this member, never about the people it adds, so nothing is rebuilt.
 */
export const COMMITTER_NOT_ON_ROSTER_REASON = 'committer_not_on_roster';

/**
 * Why each person a KEY GROUP's gate refused to admit was refused (`not_entitled`, or
 * `departure_in_progress` - a departure that may yet be cancelled), or `null` when `error` is not
 * that refusal or the answer carried no reasons (a conversation's gate, an older server). Read off
 * the typed {@link CommitRefusedError}, never the message.
 */
export function refusedAdmitReasons(
  error: unknown
): ReadonlyArray<{ userId: string; reason: string }> | null {
  return error instanceof CommitRefusedError && error.reason === ADMIT_REFUSED_REASON
    ? error.refused
    : null;
}

/**
 * The people a commit was refused WHOLE for, or `null` when `error` is not that refusal: the gate's
 * `admit_refused` answer, read off the typed {@link CommitRefusedError} and the list it carries,
 * never the message. Answered as a refusal in the body - the shape every client rolls its stage
 * back on - so nothing advanced and nobody got a leaf. An empty list names nobody, so it proves
 * nothing a rebuild could drop.
 */
export function refusedAdmits(error: unknown): string[] | null {
  return error instanceof CommitRefusedError && error.reason === ADMIT_REFUSED_REASON
    ? (error.userIds ?? [])
    : null;
}
