/**
 * A CALL ANSWERED ON THE NATIVE RING JOINS BEFORE THE APP LOCK, AND NOTHING ELSE DOES (owner decision
 * of 2026-12-05, docs/wiki/decisions/owner-decisions-of-2026-12-05.md; calls-answer-without-app-lock.md, "Answering without
 * the app lock").
 *
 * On a phone the at-rest key has an UNATTENDED copy (decision of 2026-10-22: the push, the quick reply
 * and the native Decline read it on a locked phone), so the PIN or the fingerprint is a screen in front
 * of the messages, not a key. An answer the person gave on Canari's own ring - the Android call screen
 * or CallStyle notification, the iPhone's CallKit - may therefore open the session with that read and
 * join the call, while THIS STORE holds the app lock: the root layout draws no page, no navigation
 * and no feed while {@link appLockHeldForCall} is true, and the keypad stays up over everything but
 * the call's own bar. The hold ends only when the PIN is accepted by the server or the fingerprint is
 * proven ({@link releaseAppLockHold}), or when the account signs out.
 *
 * WHAT MAY OPEN IT IS DECIDED ONCE, FROM FACTS ({@link decideCallAnswerUnlock}), never from a URL:
 * - the estate's switch is `on` in a LIVE `/api/version` answer made for this decision
 *   (`confirmCallAnswerUnlockLive`, asked only when the device's hint says `on`: an emergency `off`
 *   must hold, and a switch that is off costs nothing);
 * - the PHONE is unlocked and the app active, read natively (`deviceUnlockedAndActive`);
 * - no other unlock is under way (`sessionIdle`, read last, synchronously before the hold);
 * - a phone app (`isMobileTauriRuntime`): the web and the desktop derive the key from the PIN;
 * - a FRESH answer from the native ring is held (`hasFreshNativeCallAnswer`): the only writer of that
 *   intent is the native answer file, so a deep link or a notification tap can never be one;
 * - this account's key is hardware-held (`hardware` marker): a phone still on the PIN-derived key, or
 *   mid-migration, has no unattended copy to read, and waits for the lock as before.
 *
 * No clock and no proof is written by the call-only unlock: the biometric window
 * (`biometricCadence.ts`) is renewed only by a PROMPTED unlock, so a call never extends it.
 */
import type { CallAnswerUnlockMode } from '$lib/utils/appVersion';

/** Why a held answer did NOT open the session without the lock - each one a fact, logged. */
type CallAnswerUnlockRefusal =
  | 'no-native-answer'
  | 'not-a-phone'
  | 'switch-off'
  | 'phone-locked'
  | 'key-not-hardware-held'
  | 'session-busy';

/** The facts {@link decideCallAnswerUnlock} reads, gathered by the shell. */
export interface CallAnswerUnlockFacts {
  /** A fresh answer from the native ring is held (`hasFreshNativeCallAnswer`). */
  nativeAnswerHeld: boolean;
  /** A phone app (Android or iOS). */
  phone: boolean;
  /** The estate's switch, confirmed by a LIVE `/api/version` answer made for this decision. */
  mode: CallAnswerUnlockMode;
  /**
   * The PHONE is unlocked and the app active, read natively now (`deviceUnlockedAndActive`): the
   * owner's condition, "téléphone déverrouillé". A background launch or a lock screen is not.
   */
  deviceUnlockedAndActive: boolean;
  /** This account's at-rest scheme is `hardware` (settled, `settledAtRestScheme`). */
  keyHardwareHeld: boolean;
  /**
   * No other unlock is under way and no session is up: no PIN submit in flight, no login the
   * flow does not own, not logged in. Read LAST, synchronously before the hold.
   */
  sessionIdle: boolean;
}

/** The verdict: open the session for the call with the lock held, or wait for the lock. */
export type CallAnswerUnlockVerdict =
  | { open: true }
  | { open: false; refusal: CallAnswerUnlockRefusal };

/**
 * Whether a held answer may open the session before the app lock. Pure: every input is a fact the
 * caller read. The order is the cheapest refusal first, and each refusal names its fact.
 */
export function decideCallAnswerUnlock(facts: CallAnswerUnlockFacts): CallAnswerUnlockVerdict {
  if (!facts.nativeAnswerHeld) return { open: false, refusal: 'no-native-answer' };
  if (!facts.phone) return { open: false, refusal: 'not-a-phone' };
  if (facts.mode !== 'on') return { open: false, refusal: 'switch-off' };
  if (!facts.deviceUnlockedAndActive) return { open: false, refusal: 'phone-locked' };
  if (!facts.keyHardwareHeld) return { open: false, refusal: 'key-not-hardware-held' };
  if (!facts.sessionIdle) return { open: false, refusal: 'session-busy' };
  return { open: true };
}

let heldFor = $state<string | null>(null);

/**
 * True while a session opened for a call still owes the app lock: the root layout draws no page and
 * no navigation, and the shell keeps the keypad up. THE ONE READER OF THE BOUNDARY is the layout; the
 * shell reads it to know what a PIN submit or a fingerprint is for.
 */
export function appLockHeldForCall(): boolean {
  return heldFor !== null;
}

/** The account whose lock is held for a call, or `null`. */
export function appLockHeldFor(): string | null {
  return heldFor;
}

/**
 * The session is being opened for a call answered on the ring: from now on nothing of the account is
 * drawn until {@link releaseAppLockHold}. Set BEFORE the login starts, so no frame of a page can paint
 * between the session coming up and the hold.
 */
export function holdAppLockForCall(userId: string, log: (msg: string) => void): void {
  heldFor = userId;
  log(
    `[CALL_UNLOCK] the session opens for the call answered on the ring - the app lock is held for user=${userId.slice(0, 8)}`
  );
}

/**
 * The lock was passed (the PIN accepted by the server, the fingerprint proven), the call-only login
 * failed, or the account signed out: the hold ends. A no-op when nothing is held.
 */
export function releaseAppLockHold(reason: string, log: (msg: string) => void): void {
  if (heldFor === null) return;
  log(`[CALL_UNLOCK] app lock hold released for user=${heldFor.slice(0, 8)} - ${reason}`);
  heldFor = null;
}
