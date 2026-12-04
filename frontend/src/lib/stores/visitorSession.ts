/**
 * A sign-in on a PASSING COMPUTER ("ordinateur de passage", owner decision of 2026-12-03,
 * docs/wiki/visitor-sign-in.md).
 *
 * Two facts, two stores, and neither is a guess:
 *
 * - THE CHOICE, made on the login page and needed only across the MiConnect redirect, which happens in
 *   the same tab: `sessionStorage`, read ONCE by the OIDC callback and removed by that read. It is
 *   what the client ASKS for; it decides nothing on its own.
 * - THE ACCOUNT, recorded only when the server's sign-in answer says the session IS a visitor one
 *   (`visitor: true`): `localStorage`, because it must outlive the tab - it is what the next visit to
 *   this browser reads to know that whatever this account left here is to be erased once its session
 *   is gone (`settleSessionEndByRevocationImpl`).
 *
 * Every read and write is guarded: a storage that throws (a private window, blocked site data) reads
 * as "no choice" / "not a visitor", and says so at warn - never a silent default.
 */

/** `sessionStorage` key of the box ticked on the login page, consumed by the OIDC callback. */
export const VISITOR_CHOICE_KEY = 'canari.visitor.choice';

/** `localStorage` key of the account whose session on this browser is a passing one. */
export const VISITOR_ACCOUNT_KEY = 'canari.visitor.account';

/**
 * Records, before leaving for MiConnect, whether the person ticked "ordinateur de passage". An
 * unticked box REMOVES any earlier choice, so a sign-in abandoned half-way cannot leak its choice into
 * the next one.
 */
export function rememberVisitorChoice(visitor: boolean): void {
  try {
    if (visitor) sessionStorage.setItem(VISITOR_CHOICE_KEY, '1');
    else sessionStorage.removeItem(VISITOR_CHOICE_KEY);
    console.debug(
      `[VISITOR] sign-in choice recorded: ${visitor ? 'passing computer' : 'ordinary'}`
    );
  } catch (e) {
    console.warn(
      '[VISITOR] the sign-in choice could not be recorded - an ordinary sign-in follows',
      e
    );
  }
}

/**
 * The choice the login page recorded, READ ONCE: the callback consumes it so a later sign-in in the
 * same tab starts from the box again.
 */
export function takeVisitorChoice(): boolean {
  try {
    const chosen = sessionStorage.getItem(VISITOR_CHOICE_KEY) === '1';
    sessionStorage.removeItem(VISITOR_CHOICE_KEY);
    return chosen;
  } catch (e) {
    console.warn('[VISITOR] the sign-in choice could not be read - an ordinary sign-in', e);
    return false;
  }
}

/**
 * Adopts what the SERVER said about the session just minted for `userId`: a visitor session marks the
 * account, an ordinary one clears a mark this account left (its earlier visitor session's local copy
 * was erased when that session ended, or will be bound to this durable session from now on).
 */
export function adoptVisitorAnswer(userId: string, visitor: boolean): void {
  try {
    if (visitor) {
      localStorage.setItem(VISITOR_ACCOUNT_KEY, userId);
      console.log(
        `[VISITOR] passing-computer session for ${userId.slice(0, 8)} - nothing of it stays on this browser once it ends`
      );
    } else if (localStorage.getItem(VISITOR_ACCOUNT_KEY) === userId) {
      localStorage.removeItem(VISITOR_ACCOUNT_KEY);
      console.log(
        `[VISITOR] ordinary sign-in for ${userId.slice(0, 8)} - its passing mark is cleared`
      );
    }
  } catch (e) {
    console.warn('[VISITOR] the session kind could not be recorded on this browser', e);
  }
}

/** Whether `userId`'s session on this browser is a passing-computer one. */
export function isVisitorAccount(userId: string | null | undefined): boolean {
  if (!userId) return false;
  try {
    return localStorage.getItem(VISITOR_ACCOUNT_KEY) === userId;
  } catch (e) {
    console.warn('[VISITOR] the passing mark could not be read - read as an ordinary session', e);
    return false;
  }
}

/** Forgets the mark once the account's local copy has been erased. */
export function forgetVisitorAccount(userId: string): void {
  try {
    if (localStorage.getItem(VISITOR_ACCOUNT_KEY) === userId) {
      localStorage.removeItem(VISITOR_ACCOUNT_KEY);
      console.log(`[VISITOR] passing mark of ${userId.slice(0, 8)} removed`);
    }
  } catch (e) {
    console.warn('[VISITOR] the passing mark could not be removed', e);
  }
}
