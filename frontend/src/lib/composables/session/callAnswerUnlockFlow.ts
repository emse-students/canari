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
  /** The estate's switch from a LIVE `/api/version` answer (the caller awaits a fresh check). */
  readMode: () => Promise<CallAnswerUnlockMode>;
  /** This account's key is hardware-held. */
  keyHardwareHeld: (userId: string) => Promise<boolean>;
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
  // The cheap fact first: no answer held, nothing to ask the server about and no line to write -
  // this is every ordinary launch.
  if (!deps.nativeAnswerHeld()) return 'refused';
  const mode = deps.phone ? await deps.readMode() : 'off';
  const verdict = decideCallAnswerUnlock({
    mode,
    phone: deps.phone,
    // Read AGAIN after the await: an answer can expire or be taken while the check ran.
    nativeAnswerHeld: deps.nativeAnswerHeld(),
    keyHardwareHeld: deps.phone && mode === 'on' ? await deps.keyHardwareHeld(deps.userId) : false,
  });
  if (!verdict.open) {
    deps.log(
      `[CALL_UNLOCK] an answer from the ring is held (${deps.why}) - the app lock is asked first: ${verdict.refusal}`
    );
    return 'refused';
  }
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
