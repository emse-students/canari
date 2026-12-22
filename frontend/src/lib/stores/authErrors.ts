import type { RevokedDeviceIdentity } from '$lib/utils/refusalCodes';
import type { TokenVerdict } from '$lib/utils/tokenVerdict';

/**
 * Thrown when the HttpOnly refresh cookie has expired or been revoked (HTTP 401).
 * Callers must distinguish this from transient network errors to avoid retrying
 * a definitively dead session.
 */
export class SessionExpiredError extends Error {
  /** What this says instead of a token, for a reader that cannot import this type (`tokenVerdict.ts`). */
  readonly tokenVerdict: TokenVerdict;

  constructor(
    verdict: Extract<TokenVerdict, 'session-expired' | 'device-revoked'> = 'session-expired'
  ) {
    super('Session expired - please log in again');
    this.name = 'SessionExpiredError';
    this.tokenVerdict = verdict;
  }
}

/**
 * The refresh endpoint said WHY the session is dead: its OWNER REVOKED THIS DEVICE
 * (`DEVICE_REVOKED_BY_OWNER` on the 401, core-service `device_revoked_sessions`).
 *
 * A {@link SessionExpiredError}, so every consumer that stops on a dead session still stops - and a
 * distinct type, because this one dead session is answered with a full local reset rather than a
 * sign-out that keeps the stores (`wipeRevokedDevice`). It is the device's ONLY way to learn its
 * revocation once the revocation has ended its session: the revocation check is asked with an access
 * token that died with that session, so it can only be answered here (DEV-2, 2026-10-25).
 */
export class SessionEndedByDeviceRevocationError extends SessionExpiredError {
  /**
   * @param revoked The device and account the refusal names - the device the session was bound to,
   *   which is not necessarily the device asking (its id may have rotated since the session opened).
   */
  constructor(readonly revoked: RevokedDeviceIdentity) {
    super('device-revoked');
    this.message = 'A device was revoked by its owner - this session has ended';
    this.name = 'SessionEndedByDeviceRevocationError';
  }

  /** Whether the revoked device is `userId:deviceId` - the only case a reset may follow. */
  names(userId: string, deviceId: string): boolean {
    return this.revoked.userId === userId && this.revoked.deviceId === deviceId;
  }
}

/**
 * A refresh refused or dropped because the USER is signing out (see `_signOutGeneration`).
 *
 * NOT a {@link SessionExpiredError}, deliberately, and not a subtype of it: that type says "the
 * server proved the session dead", and its consumers answer with a logout and a redirect - a SECOND
 * sign-out, the very thing the refusal exists to prevent. Nobody proved anything here: the sign-out
 * already under way IS the outcome, so a consumer stops the work it was doing, quietly, and does
 * nothing else - no logout, no redirect, no retry, no error shown.
 */
export class SignOutInProgressError extends Error {
  /** What this says instead of a token, for a reader that cannot import this type (`tokenVerdict.ts`). */
  readonly tokenVerdict: TokenVerdict = 'signing-out';

  constructor(stage: string) {
    super(`refresh ${stage} dropped - a sign-out is in progress`);
    this.name = 'SignOutInProgressError';
  }
}

/**
 * A refresh or sign-in the server refused because the ACCOUNT IS SUSPENDED (`403 ACCOUNT_SUSPENDED`).
 * Typed, and deliberately NOT a {@link SessionExpiredError}: the answer is about the account, not the
 * credential, so nothing is latched dead and the stored identity stays (a lift needs no re-enrolment).
 */
export class AccountSuspendedError extends Error {
  constructor() {
    super('Account suspended');
    this.name = 'AccountSuspendedError';
  }
}
