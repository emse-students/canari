import { Log } from '$lib/utils/Log';
import { MailTransportError, type RelayRefusal } from './transport';

/**
 * WHAT A RELAY REFUSAL MEANS FOR THE NEXT OPEN (docs/wiki/mail-client-transport.md, lot 2).
 *
 * The relay admits an account or refuses it AFTER the upgrade with a typed close code
 * (`MailTransportError` `refused`, lot 1). Opening again at once is never the answer:
 *
 * - `not_eligible` (4005): the account holds no school mail class - NEVER reopened by this client
 *   (a new sign-in builds a new one, after the facts changed);
 * - `cap` (4006): a cap of the account (20 new connections per rolling minute, connections held,
 *   bytes per hour) - reopened only after a back-off that doubles from 60 s to 10 min, counted;
 * - `unavailable` (4007): the relay could not read the account's eligibility - OUR fault, said at
 *   error level, retried after a back-off from 5 s to 5 min.
 *
 * While held, an open is refused HERE, with the same typed error, without a byte sent. A successful
 * open resets the count. The clock bounds a RATE only: what is refused, and why, is the relay's typed
 * answer.
 */

/** The first wait after a `cap` refusal, doubled at each one, up to {@link CAP_MAX_MS}. */
export const CAP_FIRST_MS = 60_000;
export const CAP_MAX_MS = 600_000;
/** The first wait after an `unavailable` refusal, doubled at each one, up to {@link UNAVAILABLE_MAX_MS}. */
export const UNAVAILABLE_FIRST_MS = 5_000;
export const UNAVAILABLE_MAX_MS = 300_000;

/** The wait after the `count`-th refusal in a row of `refusal` (`Infinity` for `not_eligible`). */
export function refusalBackoffMs(refusal: RelayRefusal, count: number): number {
  const exp = Math.min(Math.max(count - 1, 0), 20);
  switch (refusal) {
    case 'not_eligible':
      return Infinity;
    case 'cap':
      return Math.min(CAP_MAX_MS, CAP_FIRST_MS * 2 ** exp);
    case 'unavailable':
      return Math.min(UNAVAILABLE_MAX_MS, UNAVAILABLE_FIRST_MS * 2 ** exp);
  }
}

/** The refusal an error carries, or `null` when it is not a relay refusal. */
export function relayRefusalOf(err: unknown): RelayRefusal | null {
  return err instanceof MailTransportError && err.kind === 'refused' && err.refusal
    ? err.refusal
    : null;
}

/** Holds the opens of ONE mail client after a relay refusal. */
export class RelayRefusalGate {
  private held: { refusal: RelayRefusal; until: number; count: number } | null = null;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** The error to throw instead of opening, or `null` when an open may go. */
  check(): MailTransportError | null {
    const held = this.held;
    if (!held || this.now() >= held.until) return null;
    Log.d('MAIL-SOAP', `open held after a relay refusal (${held.refusal}, ${held.count} in a row)`);
    return new MailTransportError('refused', 'held after a relay refusal', held.refusal);
  }

  /** Records `err` when it is a relay refusal; `true` when it was one. */
  record(err: unknown): boolean {
    const refusal = relayRefusalOf(err);
    if (!refusal) return false;
    const count = this.held?.refusal === refusal ? this.held.count + 1 : 1;
    const wait = refusalBackoffMs(refusal, count);
    this.held = { refusal, until: this.now() + wait, count };
    if (refusal === 'not_eligible') {
      Log.i('MAIL-SOAP', 'the relay refuses this account (not eligible) - no reopen');
    } else if (refusal === 'cap') {
      Log.w('MAIL-SOAP', `the relay cap was reached (${count} in a row) - next open in ${wait} ms`);
    } else {
      Log.w(
        'MAIL-SOAP',
        `ERROR: the relay could not read the account's eligibility (${count} in a row) - our fault, next open in ${wait} ms`
      );
    }
    return true;
  }

  /** An open succeeded: the account is admitted, the count starts again. */
  opened(): void {
    this.held = null;
  }
}
