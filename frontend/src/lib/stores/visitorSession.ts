/**
 * A sign-in on a PASSING COMPUTER ("ordinateur de passage", owner decision of 2026-12-03,
 * docs/wiki/visitor-sign-in.md).
 *
 * Three facts, and none of them is a guess:
 *
 * - THE CHOICE, made on the login page and needed only across the MiConnect redirect, which happens in
 *   the same tab: `sessionStorage`, read ONCE by the OIDC callback and removed by that read. It is
 *   what the client ASKS for; it decides nothing on its own.
 * - THE ACCOUNT, recorded only when the server's sign-in answer says the session IS a passing one
 *   (`visitor: true`): in memory for this run (the answer itself, review of #4427) AND in
 *   `localStorage`, ONE KEY PER ACCOUNT so a second passing account never overwrites the first one's
 *   mark - it must outlive the tab, because it is what the next visit to this browser reads to know that
 *   whatever this account left here is to be erased once its session is gone
 *   (`settleSessionEndByRevocationImpl`).
 * - THE TAKE-OVER, recorded when an ORDINARY sign-in lands on a browser where the account was a passing
 *   one: the device the passing session named becomes durable, so its binding to the new session must
 *   be written before the device publishes anything (`bindMustPrecedePublishing`) - else the passing
 *   session, still bound to it, would retire it at its deadline. Durable, so a reload before the binding
 *   still waits for it; removed once the binding is written (`noteDeviceBound`).
 *
 * Every read and write is guarded: a storage that throws (a private window, blocked site data) reads
 * as "no choice" / "not a passing one", and says so at warn - never a silent default.
 */

import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/** `sessionStorage` key of the box ticked on the login page, consumed by the OIDC callback. */
export const VISITOR_CHOICE_KEY = 'canari.visitor.choice';

/** `localStorage` key marking `userId`'s session on this browser as a passing one. */
export const visitorAccountKey = ACCOUNT_KEY.visitorAccount;

/** `localStorage` key of a passing device an ordinary sign-in of `userId` took over, until bound. */
export const visitorTakeoverKey = ACCOUNT_KEY.visitorTakeover;

/** What the server answered about each session adopted in THIS run - the fact, before any storage. */
const answeredPassing = new Set<string>();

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
 * Whether this browser keeps `userId`'s account DURABLY: a device identity of the account recorded
 * here (`mls_device_id_<userId>`) that is not a passing one. A passing sign-in of that account is then
 * REFUSED (review of #4427, owner-decisions-of-2026-12-03 item 6): nothing is taken over or wiped, the
 * person is told to sign the durable account out first.
 */
export function hasDurableLocalState(userId: string): boolean {
  try {
    const durable =
      localStorage.getItem(ACCOUNT_KEY.deviceId(userId)) !== null &&
      localStorage.getItem(visitorAccountKey(userId)) === null;
    return durable;
  } catch (e) {
    // Unreadable is not "absent": refusing a passing sign-in costs one more click, erasing a durable
    // account would cost its owner everything this browser keeps.
    console.warn(
      '[VISITOR] whether this browser keeps the account could not be read - read as kept',
      e
    );
    return true;
  }
}

/**
 * Adopts what the SERVER said about the session just minted for `userId`: a passing session marks the
 * account; an ordinary one on a browser where the account was a passing one clears the mark and records
 * the take-over, so the device's binding to the new session is written before it publishes.
 */
export function adoptVisitorAnswer(userId: string, visitor: boolean): void {
  if (visitor) answeredPassing.add(userId);
  else answeredPassing.delete(userId);
  try {
    if (visitor) {
      localStorage.setItem(visitorAccountKey(userId), '1');
      console.log(
        `[VISITOR] passing-computer session for ${userId.slice(0, 8)} - nothing of it stays on this browser once it ends`
      );
    } else if (localStorage.getItem(visitorAccountKey(userId)) !== null) {
      localStorage.removeItem(visitorAccountKey(userId));
      localStorage.setItem(visitorTakeoverKey(userId), '1');
      console.log(
        `[VISITOR] ordinary sign-in for ${userId.slice(0, 8)} - its passing device becomes durable, bound before it publishes`
      );
    }
  } catch (e) {
    console.warn('[VISITOR] the session kind could not be recorded on this browser', e);
  }
}

/** Whether `userId`'s session on this browser is a passing-computer one: the answer, then the mark. */
export function isVisitorAccount(userId: string | null | undefined): boolean {
  if (!userId) return false;
  if (answeredPassing.has(userId)) return true;
  try {
    return localStorage.getItem(visitorAccountKey(userId)) !== null;
  } catch (e) {
    console.warn('[VISITOR] the passing mark could not be read - read as an ordinary session', e);
    return false;
  }
}

/**
 * Whether the device must be named to its session BEFORE it publishes anything: a passing session
 * (its ending retires the device it names), or an ordinary one that took a passing device over (the
 * passing session still names it until this binding ends it, `bindDevice`).
 */
export function bindMustPrecedePublishing(userId: string | null | undefined): boolean {
  if (!userId) return false;
  if (isVisitorAccount(userId)) return true;
  try {
    return localStorage.getItem(visitorTakeoverKey(userId)) !== null;
  } catch (e) {
    console.warn('[VISITOR] the take-over mark could not be read - the binding is awaited', e);
    return true;
  }
}

/** The device is named to its session: a take-over is complete. */
export function noteDeviceBound(userId: string): void {
  try {
    if (localStorage.getItem(visitorTakeoverKey(userId)) !== null) {
      localStorage.removeItem(visitorTakeoverKey(userId));
      console.log(
        `[VISITOR] the taken-over device of ${userId.slice(0, 8)} is bound - durable now`
      );
    }
  } catch (e) {
    console.warn('[VISITOR] the take-over mark could not be removed', e);
  }
}

/** Forgets the account's marks once its local copy has been erased. */
export function forgetVisitorAccount(userId: string): void {
  answeredPassing.delete(userId);
  try {
    if (localStorage.getItem(visitorAccountKey(userId)) !== null) {
      localStorage.removeItem(visitorAccountKey(userId));
      console.log(`[VISITOR] passing mark of ${userId.slice(0, 8)} removed`);
    }
    localStorage.removeItem(visitorTakeoverKey(userId));
  } catch (e) {
    console.warn('[VISITOR] the passing mark could not be removed', e);
  }
}
