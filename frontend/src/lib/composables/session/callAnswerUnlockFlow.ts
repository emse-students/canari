/**
 * THE ORDER OF THE CALL-ONLY UNLOCK AND OF ITS RELEASE (owner decision of 2026-12-05; the boundary
 * itself is `stores/callAnswerUnlock.svelte.ts`, read by the root layout).
 *
 * The shell (`ChatBackgroundService`) gathers the facts and the session calls; this module owns the
 * order, which is the security of it, so a test can drive every branch without the shell:
 * 1. the facts are read and {@link decideCallAnswerUnlock} answers - a refusal changes nothing;
 * 2. the lock is HELD before the login starts, so no frame of a page can paint between the session
 *    coming up and the hold;
 * 3. the login runs with the unattended key read; if it fails the hold is released and the ordinary
 *    gate takes over, as it would have without the answer.
 * The release is the other half: ONLY a PIN the server accepted or a fingerprint proven ends the hold.
 */
import {
  decideCallAnswerUnlock,
  holdAppLockForCall,
  releaseAppLockHold,
} from '$lib/stores/callAnswerUnlock.svelte';
import type { CallAnswerUnlockMode } from '$lib/utils/appVersion';

/** What the call-only unlock reads and calls - injected. */
export interface CallAnswerUnlockFlowDeps {
  userId: string;
  /** Why the flow runs now (a cold start, an answer recorded at the keypad), for its lines. */
  why: string;
  /** A fresh answer from the native ring is held. Read first: without one nothing else is asked. */
  nativeAnswerHeld: () => boolean;
  /** A phone app. */
  phone: boolean;
  /**
   * The switch as this device last heard it (`callAnswerUnlockHint`), read with no network: only an
   * `on` is worth confirming, so a switch that is off costs a cold start nothing.
   */
  modeHint: () => CallAnswerUnlockMode;
  /** The switch confirmed by ONE live `/api/version` answer (`confirmCallAnswerUnlockLive`). */
  confirmModeLive: () => Promise<CallAnswerUnlockMode>;
  /** The phone is unlocked and the app active, read natively now (`deviceUnlockedAndActive`). */
  deviceUnlockedAndActive: () => Promise<boolean>;
  /** This account's key is hardware-held. */
  keyHardwareHeld: (userId: string) => Promise<boolean>;
  /**
   * No other unlock is under way and no session is up. Read SYNCHRONOUSLY right before the hold:
   * a PIN typed during the awaits above wins, and the call waits for it.
   */
  sessionIdle: () => boolean;
  /** The call-only login; resolves whether the session is up. */
  login: () => Promise<boolean>;
  log: (msg: string) => void;
}

/** What the flow did: the session is up with the lock held, it was not opened, or the login failed. */
export type CallAnswerUnlockOutcome = 'opened' | 'refused' | 'failed';

/**
 * Opens the session for a call answered on the native ring, the app lock held, when the facts allow
 * it. Never throws: a failed login releases the hold and answers `failed`, said.
 */
export async function openSessionForAnsweredCall(
  deps: CallAnswerUnlockFlowDeps
): Promise<CallAnswerUnlockOutcome> {
  // The cheap facts first: no answer held, nothing to ask and no line to write - this is every
  // ordinary launch. Then the hint: a switch this device heard as off costs no round trip.
  if (!deps.nativeAnswerHeld()) return 'refused';
  const refuse = (refusal: string): CallAnswerUnlockOutcome => {
    deps.log(
      `[CALL_UNLOCK] an answer from the ring is held (${deps.why}) - the app lock is asked first: ${refusal}`
    );
    return 'refused';
  };
  if (!deps.phone) return refuse('not-a-phone');
  if (deps.modeHint() !== 'on') return refuse('switch-off (hint)');
  const deviceUnlockedAndActive = await deps.deviceUnlockedAndActive();
  if (!deviceUnlockedAndActive) return refuse('phone-locked');
  const mode = await deps.confirmModeLive();
  const keyHardwareHeld = mode === 'on' ? await deps.keyHardwareHeld(deps.userId) : false;
  // The phone is read AGAIN, as the LAST await before the hold: the confirmation can take seconds,
  // and a phone locked meanwhile must not get a session. Nothing is awaited between this read and
  // the hold below, so it is the state the hold is taken in.
  const stillUnlockedAndActive = mode === 'on' ? await deps.deviceUnlockedAndActive() : false;
  const verdict = decideCallAnswerUnlock({
    // Read AGAIN after the awaits: an answer can expire or be taken while they ran.
    nativeAnswerHeld: deps.nativeAnswerHeld(),
    phone: deps.phone,
    mode,
    deviceUnlockedAndActive: deviceUnlockedAndActive && stillUnlockedAndActive,
    keyHardwareHeld,
    // LAST, and synchronous up to the hold below: nothing can start between the read and the hold.
    sessionIdle: deps.sessionIdle(),
  });
  if (!verdict.open) return refuse(verdict.refusal);
  holdAppLockForCall(deps.userId, deps.log);
  let up = false;
  try {
    up = await deps.login();
  } catch (e) {
    deps.log(`[CALL_UNLOCK] ERROR the call-only login threw (${deps.why}): ${String(e)}`);
  }
  if (!up) {
    releaseAppLockHold(
      'the call-only login did not open the session - the app lock is asked',
      deps.log
    );
    return 'failed';
  }
  deps.log(`[CALL_UNLOCK] the session is up for the call (${deps.why}) - the keypad stays over it`);
  return 'opened';
}

/** How the person passed the held lock. */
export type HeldLockProof = 'pin' | 'biometric';

/**
 * Releases the hold once `prove` resolved: the server accepted the PIN, or the fingerprint was
 * proven. A refusal (it throws) keeps the hold and is rethrown for the keypad to word.
 */
export async function passHeldLock(
  proof: HeldLockProof,
  prove: () => Promise<void>,
  log: (msg: string) => void
): Promise<void> {
  await prove();
  releaseAppLockHold(
    proof === 'pin' ? 'the PIN was accepted by the server' : 'the fingerprint was proven',
    log
  );
}
