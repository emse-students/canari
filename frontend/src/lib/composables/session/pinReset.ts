import type { AtRestKeyScheme } from '$lib/crypto/hardwareHeldKey';
import { pinServerRequest, type PinTransport } from './pinServer';
import { restartsAsNewDevice, type LoginErrorCode } from './loginErrors';

/**
 * The "forgot PIN" reset's ORDER, which is its whole mechanism (rounds 6 to 10 of the review of #2919).
 *
 * 0. `serverSaltFingerprint` - the server's salt NOW. No answer: nothing is moved and the server is
 *    not asked. No PIN on the server: there is nothing to reset there, so the local state is reset
 *    alone - staged and committed at once, logged (round 10). Otherwise the ATTEMPT is minted from it
 *    ({@link newPinResetAttempt}): the salt's fingerprint prefix and a random nonce, one per reset.
 * 1. `stage` - the account's local MLS state is SET APART under the attempt, never removed, once a
 *    signed-out session's final checkpoint has landed. Refused: nothing moved, the server NOT asked.
 * 2. `askServer` - the server resets the PIN for this attempt, ONLY if its salt is still the one the
 *    attempt names, and once. A DEFINITE REFUSAL (a 4xx, {@link PinResetRefusedError}) or `fenced`:
 *    `rollback` puts the state back, so the old PIN still opens it. `superseded` - another device
 *    reset the PIN first: the old PIN opens nothing any more, so the reset goes on to its commit.
 *    ANYTHING ELSE - a transport failure, a 5xx - is NO ANSWER, never read as a refusal: the server
 *    may have reset the PIN and lost its reply. It is decided like a page that is gone
 *    ({@link decideStagedReset}): the attempt is FENCED first, so it can never land after the
 *    decision, then read by its fate and the salt; a server that will not say hands the reset over
 *    to the settle every sign-in attempt runs (`handOver`), the failure propagated.
 * 3. `enterFirstSetup` - the moment the server has reset the PIN, before anything else can fail: the
 *    old PIN opens nothing any more, so the next PIN typed must be read as a NEW one, never as an
 *    unlock - which would meet no state and be misread as a PIN rotated elsewhere.
 * 4. `commit` - what was set apart is removed with the account's local session. A failure here
 *    propagates with the gate already in first setup.
 *
 * Before, the server was asked first and the local state removed after, its refusal checked earlier
 * still - with a sign-out's final checkpoint free to land between the check and the removal.
 */
export interface PinResetSteps {
  /** {@link serverPinSaltFingerprint} for the account; throws when the server does not answer. */
  serverSaltFingerprint: () => Promise<string | null>;
  /** {@link fencePinResetAttempt} for the account; throws when the server does not answer. */
  fence: (attempt: string) => Promise<PinResetAttemptFate>;
  stage: (attempt: string) => Promise<void>;
  /** `pin-reset` for the attempt ({@link pinResetAnswerOf}); throws when there is no answer. */
  askServer: (attempt: string) => Promise<PinResetAnswer>;
  rollback: () => Promise<void>;
  /** Hands this page's staged reset over to the settle of the next sign-in attempt. */
  handOver: () => Promise<void>;
  enterFirstSetup: () => void;
  commit: () => Promise<void>;
  log: (msg: string) => void;
}

/**
 * The server REFUSED the reset - a 4xx: it answered, and it did nothing. The only failure of
 * `askServer` that may roll the stage back on its own; every other one is no answer.
 */
export class PinResetRefusedError extends Error {
  constructor(readonly status: number) {
    super(`Server-side PIN reset refused (${status}).`);
    this.name = 'PinResetRefusedError';
  }
}

/**
 * The server answered that this attempt was FENCED by a settle before it arrived: nothing was reset,
 * and the state is put back. Only a settle fences, so meeting it on a live reset is a defect upstream.
 */
export class PinResetFencedError extends Error {
  constructor() {
    super('Server-side PIN reset: this attempt was fenced before it arrived - nothing was reset.');
    this.name = 'PinResetFencedError';
  }
}

/**
 * What `pin-reset` did with an attempt (`security.controller.ts`, `PinResetOutcome`): `applied` - the
 * PIN is reset; `superseded` - the PIN it was asked against was already reset by another device,
 * nothing done; `fenced` - a settle closed the attempt before it arrived, nothing done.
 */
export type PinResetAnswer = 'applied' | 'superseded' | 'fenced';

/**
 * The fate of an attempt `pin-reset-fence` answers: `applied` - it reset the PIN; `fenced` - it did
 * not and never will. `unfenced`: the server predates the fence (a `404`, the store build ahead of
 * its server - legacy-compatibility.md), so an attempt still in flight may yet land.
 */
export type PinResetAttemptFate = 'applied' | 'fenced' | 'unfenced';

/** Lowercase hex of `bytes`. */
function hexOf(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * MINTS THE ID OF ONE RESET ATTEMPT from the fingerprint of the salt it is asked against: that
 * fingerprint's first 32 hex, then 32 hex of randomness. 64 lowercase hex, the shape the native
 * journal already keeps as the reset's basis - so a page that is gone hands the attempt over with no
 * new field. The prefix lets the server reset only the PIN the attempt was asked against, and a later
 * settle compare the server's salt; the nonce makes two resets asked against one salt two attempts.
 */
export function newPinResetAttempt(saltFingerprint: string): string {
  return saltFingerprint.slice(0, 32) + hexOf(crypto.getRandomValues(new Uint8Array(16)));
}

/**
 * Whether two values name the SAME salt: a salt fingerprint, an attempt, or a basis journalled by an
 * older build (the whole fingerprint) - all compared on their first 32 hex.
 */
export function namesSameSalt(a: string, b: string): boolean {
  return a.slice(0, 32) === b.slice(0, 32);
}

/**
 * The basis a reset staged with NO PIN on the server journals: the fingerprint of an empty salt, which
 * no salt the server mints ever has. A settle of it reads "no PIN" or "another salt" - a commit, as
 * the stage meant.
 */
export async function noServerPinBasis(): Promise<string> {
  return pinSaltFingerprint('');
}

/** Rolls the stage back, a failure said and left to the next sign-in's settle. */
async function rollBack(steps: PinResetSteps): Promise<void> {
  try {
    await steps.rollback();
  } catch (r) {
    // Not lost: the reset stays journalled, and the next sign-in settles it from the server's
    // answer - which says the PIN was not reset, so it is put back ({@link settleUnsettledPinReset}).
    steps.log(
      `[PIN_RESET] ERROR: the local state could not be put back now - the next sign-in puts it back: ${String(r)}`
    );
  }
}

/** Runs the reset's steps in their order - see {@link PinResetSteps}. */
export async function runPinReset(steps: PinResetSteps): Promise<void> {
  const salt = await steps.serverSaltFingerprint();
  if (salt === null) {
    steps.log(
      '[PIN_RESET] the server holds no PIN for this account - nothing to reset there, the local state is reset alone'
    );
    await steps.stage(await noServerPinBasis());
    steps.enterFirstSetup();
    await steps.commit();
    steps.log('[PIN_RESET] MLS state wiped - choose a new PIN.');
    return;
  }
  const attempt = newPinResetAttempt(salt);
  steps.log('[PIN_RESET] setting the local MLS state apart');
  await steps.stage(attempt);
  let answer: PinResetAnswer | null = null;
  try {
    answer = await steps.askServer(attempt);
  } catch (e) {
    if (e instanceof PinResetRefusedError) {
      steps.log(
        `[PIN_RESET] the server refused the reset - the local state is put back: ${e.message}`
      );
      await rollBack(steps);
      throw e;
    }
    // NO ANSWER IS NOT A REFUSAL: decided as a page that is gone is.
    steps.log(
      `[PIN_RESET] the server did not answer the reset - whether it reset the PIN is asked: ${String(e)}`
    );
    let decision: StagedResetDecision;
    try {
      decision = await decideStagedReset(attempt, steps);
    } catch (f) {
      steps.log(
        `[PIN_RESET] ERROR: the server does not say whether it reset the PIN - the reset stays unsettled, settled at the next sign-in attempt online: ${String(f)}`
      );
      await steps.handOver();
      throw e;
    }
    if (decision.action === 'rollback') {
      await rollBack(steps);
      throw e;
    }
  }
  if (answer === 'fenced') {
    // Only a settle fences, and this page settles only after its own ask failed: accused.
    steps.log('[PIN_RESET] ERROR: the server says this attempt was fenced - nothing was reset');
    await rollBack(steps);
    throw new PinResetFencedError();
  }
  if (answer === 'superseded') {
    steps.log(
      '[PIN_RESET] the PIN was reset by another device first - the old PIN opens nothing, the reset goes on'
    );
  }
  steps.enterFirstSetup();
  steps.log('[PIN_RESET] the server reset the PIN - the gate now asks for a new one');
  await steps.commit();
  steps.log('[PIN_RESET] MLS state wiped - choose a new PIN.');
}

/** What {@link decideStagedReset} decided, and whether the server holds a PIN now. */
export interface StagedResetDecision {
  action: 'commit' | 'rollback';
  serverHoldsPin: boolean;
}

/** The server facts {@link decideStagedReset} reads. */
export interface StagedResetFacts {
  fence: (attempt: string) => Promise<PinResetAttemptFate>;
  serverSaltFingerprint: () => Promise<string | null>;
  log: (msg: string) => void;
}

/**
 * DECIDES A STAGED RESET WHOSE ANSWER WAS LOST, from the server's durable facts - never from a guess,
 * and never from the salt alone (2026-12-02, backlog "PIN salt between two devices").
 *
 * 1. The attempt is FENCED first: from then on it is `applied` or it never will be, so nothing can
 *    land after the decision - the salt alone could not say whether a request was still in flight,
 *    and a reset arriving after a rollback deleted the PIN under the state just put back.
 * 2. `applied`: this attempt reset the PIN - commit.
 * 3. `fenced`: the salt is read. The SAME salt is the PIN the attempt was asked against, intact -
 *    roll back. Another or none: ANOTHER device's reset (the old PIN opens nothing and this device's
 *    footprint was purged by it) - commit, said as such.
 * 4. `unfenced` (an older server): the salt alone decides, as before the fence, accused.
 *
 * A basis staged with no PIN on the server ({@link noServerPinBasis}) was never asked of the server:
 * commit, nothing fenced. Throws when the server does not answer - "unknown" is never either answer.
 */
export async function decideStagedReset(
  basis: string,
  facts: StagedResetFacts
): Promise<StagedResetDecision> {
  if (basis === (await noServerPinBasis())) {
    const now = await facts.serverSaltFingerprint();
    facts.log('[PIN_RESET] the reset was staged with no PIN on the server - it is committed');
    return { action: 'commit', serverHoldsPin: now !== null };
  }
  const fate = await facts.fence(basis);
  const now = await facts.serverSaltFingerprint();
  const serverHoldsPin = now !== null;
  if (fate === 'applied') {
    facts.log('[PIN_RESET] the server says this attempt reset the PIN - committed');
    return { action: 'commit', serverHoldsPin };
  }
  if (fate === 'unfenced') {
    // ACCUSED: the primary path (the fence) is missing, so the decision below can be undone by a
    // request still in flight. Its rate tells when every estate runs the fence.
    const line =
      '[PIN_RESET] ERROR: the server does not fence reset attempts (an older server) - decided by the salt alone, and a request still in flight may yet land';
    console.error(line);
    facts.log(line);
  }
  if (now !== null && namesSameSalt(now, basis)) {
    facts.log('[PIN_RESET] the salt is unchanged - the server did not reset the PIN, rolled back');
    return { action: 'rollback', serverHoldsPin };
  }
  // `fenced` with another salt is ANOTHER reset - another device's, or, for a basis journalled by a
  // build before the fence (the bare salt fingerprint, never sent as an attempt), possibly this very
  // reset sent without one. Either way the PIN this state was asked against is gone.
  facts.log(
    fate === 'fenced'
      ? '[PIN_RESET] this attempt is not recorded as having reset the PIN, yet the salt changed - another reset (another device, or a request from before the fence) - the old PIN opens nothing, committed'
      : '[PIN_RESET] the salt is gone or changed - the PIN was reset, committed'
  );
  return { action: 'commit', serverHoldsPin };
}

/**
 * The fingerprint of a PIN salt as a staged reset journals it: SHA-256, 64 lowercase hex digits. The
 * salt is the SERVER'S fact the reset changes - `pin-reset` deletes the row that holds it, and a new
 * PIN chosen since writes a new one - so its fingerprint before the ask, compared with the server's
 * salt later, says whether the PIN was reset.
 */
export async function pinSaltFingerprint(salt: string): Promise<string> {
  return hexOf(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt)))
  );
}

/** How the server is reached for {@link serverPinSaltFingerprint}. */
export interface PinServer {
  /** The chat-delivery base URL (`deliveryUrl()`). */
  baseUrl: string;
  /** A live access token. */
  token: string;
  /** A test's transport; absent, {@link pinServerRequest}'s own, under the request deadline. */
  fetchFn?: PinTransport;
}

/**
 * The fingerprint of `userId`'s PIN salt on the server NOW ({@link pinSaltFingerprint}), or `null`
 * when the server holds no PIN for it. THROWS when the server does not answer - "unknown" is never
 * read as either answer.
 *
 * `pin-status` FIRST: `GET pin-salt` WRITES for a user with no salt (it creates the placeholder row),
 * so it is asked only of a user the server says has one.
 */
export async function serverPinSaltFingerprint(
  userId: string,
  { baseUrl, token, fetchFn }: PinServer
): Promise<string | null> {
  // Under the request deadline (`pinServerRequest`, PIN audit row 11): no answer is "unknown".
  const init = { headers: { Authorization: `Bearer ${token}` } };
  const status = await pinServerRequest({ baseUrl, route: 'pin-status', userId, init }, fetchFn);
  if (!status.ok) throw new Error(`pin-status answered ${status.status}`);
  const { registered } = (await status.json()) as { registered: unknown };
  if (typeof registered !== 'boolean') throw new Error('pin-status answered no registered flag');
  if (!registered) return null;
  const res = await pinServerRequest({ baseUrl, route: 'pin-salt', userId, init }, fetchFn);
  if (!res.ok) throw new Error(`pin-salt answered ${res.status}`);
  const { salt } = (await res.json()) as { salt: unknown };
  if (typeof salt !== 'string' || salt.length === 0) throw new Error('pin-salt answered no salt');
  return pinSaltFingerprint(salt);
}

/**
 * Fences reset `attempt` of `userId` on the server (`POST pin-reset-fence`) and returns its fate.
 * A `404` FROM THE SERVICE is an older server with no fence (`unfenced`): NestJS answers an unknown
 * route as JSON carrying `statusCode: 404`. A 404 without that body (a proxy's page, a route the
 * edge does not pass) is not the service's answer and THROWS, like any other failure - "unknown" is
 * never read as a fate.
 */
export async function fencePinResetAttempt(
  userId: string,
  attempt: string,
  { baseUrl, token, fetchFn }: PinServer
): Promise<PinResetAttemptFate> {
  const res = await pinServerRequest(
    {
      baseUrl,
      route: 'pin-reset-fence',
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ userId, attempt }),
      },
    },
    fetchFn
  );
  if (res.status === 404 && (await isServiceNotFound(res))) return 'unfenced';
  if (!res.ok) throw new Error(`pin-reset-fence answered ${res.status}`);
  const { state } = (await res.json()) as { state: unknown };
  if (state !== 'applied' && state !== 'fenced')
    throw new Error('pin-reset-fence answered no state');
  return state;
}

/** Whether a 404 is the NestJS service's own "no such route" (JSON, `statusCode: 404`). */
async function isServiceNotFound(res: Response): Promise<boolean> {
  try {
    const body = (await res.json()) as { statusCode?: unknown };
    return body?.statusCode === 404;
  } catch {
    // Not JSON: a proxy's page, not the service - the caller throws on it.
    return false;
  }
}

/**
 * Reads what `pin-reset` answered: a 4xx is a {@link PinResetRefusedError}, a 5xx no answer (thrown),
 * and a 2xx its `outcome`. A 2xx with none is a server older than the attempt, which resets
 * unconditionally - `applied`.
 */
export async function pinResetAnswerOf(res: Response): Promise<PinResetAnswer> {
  if (res.status >= 400 && res.status < 500) throw new PinResetRefusedError(res.status);
  if (!res.ok) throw new Error(`Server-side PIN reset answered ${res.status}.`);
  const { outcome } = (await res.json()) as { outcome?: unknown };
  if (outcome === undefined) return 'applied';
  if (outcome !== 'applied' && outcome !== 'superseded' && outcome !== 'fenced') {
    throw new Error(`Server-side PIN reset answered an unknown outcome.`);
  }
  return outcome;
}

/**
 * The steps of {@link settleUnsettledPinReset}, injected so the decision is tested on its own.
 */
export interface UnsettledPinResetSteps {
  /** Adopts the account's unsettled reset for this page: its server basis, `null` for none. */
  adopt: () => Promise<string | null>;
  /** {@link serverPinSaltFingerprint} for the account; throws when the server does not answer. */
  serverSaltFingerprint: () => Promise<string | null>;
  /** {@link fencePinResetAttempt} for the account; throws when the server does not answer. */
  fence: (attempt: string) => Promise<PinResetAttemptFate>;
  /** The server reset the PIN: what was set apart is removed, as the reset's own commit does. */
  commit: () => Promise<void>;
  /** The server did not: the stage is undone, so the old PIN still opens the state. */
  rollback: () => Promise<void>;
  log: (msg: string) => void;
}

/**
 * What {@link settleUnsettledPinReset} did. A commit says what the server holds now (round 10): no
 * PIN (`committed`) - the gate opens in first setup, as after the reset's own commit - or ANOTHER one
 * (`committed_pin_chosen`), chosen since on another device - the gate asks for it as an unlock.
 */
export type UnsettledPinResetOutcome =
  | 'none'
  | 'committed'
  | 'committed_pin_chosen'
  | 'rolled_back'
  | 'unanswered';

/**
 * ONE SETTLE PER ACCOUNT AT A TIME, in one page (round 11 of the review of #2919): the sign-in flow
 * settles before any unlock, and the gate's failure handler settles again on `pin_reset_unsettled` -
 * two settles of one reset would race their commit and rollback. A call while one runs for the same
 * account JOINS it (same promise, logged); the next call after it ends starts a new one, so a retry
 * once the network is back still asks the server.
 */
export function oneSettlePerAccount<T>(
  log: (msg: string) => void
): (account: string, settle: () => Promise<T>) => Promise<T> {
  const inFlight = new Map<string, Promise<T>>();
  return (account, settle) => {
    const running = inFlight.get(account);
    if (running) {
      log('[PIN_RESET] a settle of this account already runs - this call joins it');
      return running;
    }
    const started = settle().finally(() => inFlight.delete(account));
    inFlight.set(account, started);
    return started;
  };
}

/**
 * SETTLES A "FORGOT PIN" RESET A PAGE THAT IS GONE LEFT UNSETTLED, FROM THE SERVER'S ANSWER (round 9
 * of the review of #2919), at the start of every sign-in flow. Round 8 undid every such reset - and a
 * reload AFTER the server reset the PIN sent the account back to an old PIN that opens nothing, the
 * loop the reset exists to leave.
 *
 * - Decided by {@link decideStagedReset}: the attempt FENCED, then its fate and the salt - this
 *   attempt or another device's reset COMMITS (and a new PIN may have been chosen since), the same
 *   salt with the attempt fenced ROLLS BACK, and nothing can land after the decision.
 * - No answer: nothing is guessed. The reset stays ADOPTED, the account's sign-in stays refused
 *   natively (`RESET_UNSETTLED`), and the next attempt - of this page too: an adopted reset is
 *   adopted again - asks again (round 10).
 */
export async function settleUnsettledPinReset(
  steps: UnsettledPinResetSteps
): Promise<UnsettledPinResetOutcome> {
  const basis = await steps.adopt();
  if (basis === null) return 'none';
  steps.log("[PIN_RESET] a reset left by a page that is gone is settled from the server's answer");
  let decision: StagedResetDecision;
  try {
    decision = await decideStagedReset(basis, steps);
  } catch (e) {
    steps.log(
      `[PIN_RESET] ERROR: the server did not say whether the PIN was reset - the reset stays unsettled, and this account's sign-in refused until it answers: ${String(e)}`
    );
    return 'unanswered';
  }
  if (decision.action === 'rollback') {
    await steps.rollback();
    steps.log('[PIN_RESET] the server did not reset the PIN - the local state is put back');
    return 'rolled_back';
  }
  await steps.commit();
  steps.log(
    `[PIN_RESET] the PIN was reset (${decision.serverHoldsPin ? 'a PIN chosen since' : 'no PIN registered'}) - the reset is committed`
  );
  return decision.serverHoldsPin ? 'committed_pin_chosen' : 'committed';
}

/**
 * Whether a failed unlock restarts THIS DEVICE as a new device of the account, and why not when it
 * does not. `automatic` is the owner's decision of 2026-11-20 for a hardware-held key PROVEN gone
 * (`restartsAsNewDevice`): no error, no button. `none` covers every other code, the unreadable key
 * above all - it may still exist. `withheld_other_account`: this install's state is proven to be
 * another account's, and nothing of that account is ever deleted from this one's session.
 * `already_restarted`: this page restarted the account once already and met the same refusal again,
 * so a second restart could only loop - the proof that ends it, accused by the caller.
 */
export type DeviceRestartDecision =
  | 'automatic'
  | 'none'
  | 'withheld_other_account'
  | 'already_restarted';

/** Decides {@link DeviceRestartDecision} from the typed code and the two facts that withhold it. */
export function decideAutomaticRestart(
  code: LoginErrorCode | undefined,
  facts: { otherAccountState: boolean; alreadyRestarted: boolean }
): DeviceRestartDecision {
  if (!restartsAsNewDevice(code)) return 'none';
  if (facts.otherAccountState) return 'withheld_other_account';
  if (facts.alreadyRestarted) return 'already_restarted';
  return 'automatic';
}

/** The local half of the "forgot PIN" reset, which {@link runDeviceRestart} reuses. */
export interface DeviceRestartSteps {
  /** The forgot-PIN reset's `stage`: sets the account's local MLS state apart. */
  stage: (serverBasis: string) => Promise<void>;
  /** The forgot-PIN reset's `commit`: removes what was set apart, with the account's local records. */
  commit: () => Promise<void>;
  /**
   * This account's at-rest scheme as the DISK holds it now (`cle_au_repos_schema`), read once the
   * commit returned; `pin-derived` on a build with no hardware-held key.
   */
  atRestScheme: () => Promise<AtRestKeyScheme>;
  log: (msg: string) => void;
}

/**
 * A restart whose commit returned while the disk still names a hardware-held key: the erase it
 * reports did not happen (a database that would not clear keeps the marker, and a marker that would
 * not be forgotten stays). Unlocking again would meet the same lost key, so nothing is retried.
 */
export class DeviceRestartUnfinishedError extends Error {
  constructor(readonly scheme: AtRestKeyScheme) {
    super(`the device restart did not complete - the at-rest marker still reads "${scheme}"`);
    this.name = 'DeviceRestartUnfinishedError';
  }
}

/**
 * RESTARTS THIS DEVICE AS A NEW DEVICE OF THE ACCOUNT: the forgot-PIN reset's local half, and ONLY
 * that half. The server is never asked to reset the PIN - `pin-reset` deletes the account's verifier
 * and purges EVERY device, the ones that still hold the history this device gets back from. The PIN
 * the person holds stays the account's, and the next unlock enrols this device afresh.
 *
 * Staged under {@link noServerPinBasis}, as a reset with no PIN on the server is: a page cut between
 * the stage and the commit leaves a journalled reset that the next sign-in's settle COMMITS (no salt
 * the server mints has that fingerprint), never one it puts back - the state set apart opens under no
 * key, so putting it back would only meet the same refusal again.
 *
 * THE END STATE IS READ FROM THE DISK, NEVER TAKEN FROM THE COMMIT. The commit swallows a database
 * that would not clear and a marker that would not be forgotten (each logged), so "it returned" is
 * not "it erased". Anything but `pin-derived` afterwards throws {@link DeviceRestartUnfinishedError}.
 */
export async function runDeviceRestart(steps: DeviceRestartSteps): Promise<void> {
  steps.log(
    '[DEVICE_RESTART] setting the local MLS state apart - the server PIN is left untouched'
  );
  await steps.stage(await noServerPinBasis());
  await steps.commit();
  const scheme = await steps.atRestScheme();
  if (scheme !== 'pin-derived') throw new DeviceRestartUnfinishedError(scheme);
  steps.log('[DEVICE_RESTART] local MLS state removed - the next unlock enrols a new device');
}
