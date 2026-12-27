/**
 * THE END OF A ROTATION THAT FAILS EVERY TIME (backlog entry of 2026-10-28).
 *
 * A device identity rotation that fails on every attempt - a disk refusing every checkpoint - looped:
 * PIN gate -> unlock -> the key-package round answered "revoked" -> the rotation fails -> the session
 * is lost (`reportMlsSessionLost`, ERROR) -> PIN gate. Each lap cost one PIN entry and fixed nothing;
 * nothing was revoked or erased.
 *
 * THE LOOP ENDS FROM A DURABLE COUNT, NEVER A CLOCK: the failures in a row are counted per account in
 * `localStorage` (a separate store from the one whose write fails, and gone with the account's keys),
 * past {@link MAX_CONSECUTIVE_ROTATION_FAILURES} the next init refuses with
 * {@link IdentityRenewalFailingError} - the gate says this device cannot renew its identity and offers
 * the sign-out - and the count resets on the first rotation that succeeds or on a sign-out at the
 * gate (the one human gesture that earns another try). A count of another account is never read.
 */
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/** Failed rotations in a row after which the unlock stops looping. Three laps cost three PINs. */
export const MAX_CONSECUTIVE_ROTATION_FAILURES = 3;

/** Thrown by an init that finds the bound reached: nothing was opened, rotated or written. */
export class IdentityRenewalFailingError extends Error {
  constructor(readonly failures: number) {
    super(`device identity rotation failed ${failures} times in a row`);
    this.name = 'IdentityRenewalFailingError';
  }
}

/** The failures in a row recorded for `userId` (0 when none, unreadable or malformed - said). */
export function rotationFailureCount(userId: string): number {
  try {
    const raw = localStorage.getItem(ACCOUNT_KEY.rotationFailures(userId));
    if (raw === null) return 0;
    const n = Number.parseInt(raw, 10);
    if (Number.isInteger(n) && n >= 0) return n;
    console.warn('[MLS] the rotation-failure count is malformed - read as 0');
    return 0;
  } catch (e) {
    console.warn(`[MLS] the rotation-failure count could not be read - read as 0: ${String(e)}`);
    return 0;
  }
}

/** Records one more failed rotation for `userId`; returns the new count. */
export function noteRotationFailed(userId: string): number {
  const next = rotationFailureCount(userId) + 1;
  try {
    localStorage.setItem(ACCOUNT_KEY.rotationFailures(userId), String(next));
  } catch (e) {
    console.error(
      `[MLS] the failed rotation could not be counted (${String(e)}) - a loop of failures will not stop on its own`
    );
  }
  console.warn(
    `[MLS] identity rotation failed (${next} in a row, the unlock stops looping at ${MAX_CONSECUTIVE_ROTATION_FAILURES})`
  );
  return next;
}

/** Forgets the count of `userId`: a rotation succeeded, or the person signed out at the gate. */
export function resetRotationFailures(userId: string, why: string): void {
  try {
    if (localStorage.getItem(ACCOUNT_KEY.rotationFailures(userId)) === null) return;
    localStorage.removeItem(ACCOUNT_KEY.rotationFailures(userId));
    console.log(`[MLS] the rotation-failure count is cleared (${why})`);
  } catch (e) {
    console.warn(`[MLS] the rotation-failure count could not be cleared: ${String(e)}`);
  }
}

/**
 * Refuses an init (typed) once the bound is reached, BEFORE anything is opened.
 *
 * @throws {IdentityRenewalFailingError}
 */
export function assertIdentityRenewalNotFailing(userId: string): void {
  const failures = rotationFailureCount(userId);
  if (failures < MAX_CONSECUTIVE_ROTATION_FAILURES) return;
  console.error(
    `[MLS] this device's identity rotation failed ${failures} times in a row - the unlock stops here instead of another lap through the PIN gate`
  );
  throw new IdentityRenewalFailingError(failures);
}
