import { swallowed } from '$lib/utils/swallowed';
import type { SignOutCause } from '$lib/stores/signOutCause';
import type { SessionExpiredOutcome } from './sessionTypes';

/** What {@link endExpiredSession} needs, injected so the sign-out count can be driven by a test. */
export interface EndExpiredSessionDeps {
  /** What the caller of `onSessionExpired` already knows about the sign-out. */
  outcome?: SessionExpiredOutcome;
  /** The revoked-device reaction: answers `true` when it ran the reset, whose own `clearAuth` signed out. */
  settleRevocation: () => Promise<boolean>;
  /** The ordinary sign-out (`clearAuth`), told it is a dead session's - see `SignOutCause`. */
  signOut: (cause: SignOutCause) => Promise<void>;
  /** The page the user is sent to, for the log line only. */
  loginPath: string;
  log: (msg: string) => void;
}

/**
 * The sign-out half of a dead session: settles a device revocation first, then signs out UNLESS the
 * revoked-device reset has already done it. Returns whether THIS call ran the sign-out.
 *
 * THE RESET'S OWN `clearAuth` IS THE SIGN-OUT, so a second one was a second `POST /api/auth/logout`
 * and a second round of sign-out handlers. The fact comes from where it is known, never from a timing
 * argument: the reset answering `true` (refusal path), or the frame path saying `alreadySignedOut`.
 *
 * A reset that THROWS answers nothing, so the sign-out still runs: a reset that failed before its
 * `clearAuth` must never leave a dead session unsigned (0 logouts). One that failed AFTER its
 * `clearAuth` costs a second logout - the accepted case, a harmless write on an already-gone session.
 */
export async function endExpiredSession(deps: EndExpiredSessionDeps): Promise<boolean> {
  let signedOut = deps.outcome?.alreadySignedOut === true;
  try {
    if (await deps.settleRevocation()) signedOut = true;
  } catch (e) {
    // ACCUSED, never swallowed: the stores of a disowned device may remain.
    console.error('[SECURITY] The revoked-device reset FAILED - local data may remain:', e);
    deps.log(`[SECURITY] The revoked-device reset FAILED - local data may remain: ${e}`);
  }
  if (signedOut) {
    deps.log(
      `[AUTH] Session expired - the revoked-device reset already signed out; redirecting to ${deps.loginPath}.`
    );
    return false;
  }
  deps.log(`[AUTH] Session expired - logging out and redirecting to ${deps.loginPath}.`);
  await deps
    .signOut('session-expired')
    .catch(swallowed('AUTH', 'signing out of an expired session'));
  return true;
}

/** What {@link leaveEndedSession} needs, injected so both ways out can be driven by a test. */
export interface LeaveEndedSessionDeps {
  /** The passing computer's owed leave (`leaveAfterPassingEnding`): `true` when it sent the document. */
  leavePassing: () => boolean;
  /** The usual way out of a dead session: `/login`, carrying where the user was going. */
  goToLogin: () => void;
  log: (msg: string) => void;
}

/**
 * Where the page goes once a dead session is signed out: a PASSING COMPUTER's owed leave first
 * (MiConnect's end-session, then the school CAS - docs/wiki/visitor-sign-in.md), because their
 * sessions left behind would answer the next person's "Se connecter" with the account that left;
 * otherwise `/login`. Never both: a `goto` after the document navigation started would race it.
 */
export function leaveEndedSession(deps: LeaveEndedSessionDeps): 'passing-leave' | 'login' {
  if (deps.leavePassing()) {
    deps.log(
      '[AUTH] Session expired on a passing computer - leaving through its identity providers.'
    );
    return 'passing-leave';
  }
  deps.goToLogin();
  return 'login';
}

/**
 * THE WHOLE REACTION TO A DEAD SESSION, in its one order: {@link endExpiredSession} (the revoked-device
 * reset, then the sign-out unless the reset did it), then {@link leaveEndedSession} (a passing
 * computer's owed leave, or `/login`). `ChatBackgroundService`'s `handleSessionExpired` runs it after
 * releasing its gate, and the tests drive the same function - so the order a test proves is the
 * order the app runs.
 */
export async function endExpiredSessionAndLeave(
  deps: EndExpiredSessionDeps & LeaveEndedSessionDeps
): Promise<'passing-leave' | 'login'> {
  await endExpiredSession(deps);
  return leaveEndedSession(deps);
}
