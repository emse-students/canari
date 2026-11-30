/**
 * HOW MANY DISTINCT SCHOOL SENDERS ONE ACCOUNT HAS ASKED ABOUT TODAY, so an account that walks the
 * school directory through `POST /users/mail-senders` is SAID, once
 * (docs/wiki/mail-client.md#d13---a-senders-canari-face-lead-2026-11-30).
 *
 * The route is throttled (50 addresses a request, 20 requests a minute: up to 1,000 addresses a
 * minute), which bounds the cost but not the use: at that pace one account can test every school
 * address in minutes. What it would learn is already open to it by name (the Canari directory, C1),
 * but a reader's inbox shows tens of distinct school senders a day, a shared mailbox a few hundred -
 * an account far past that is doing something else, and nothing would say so.
 *
 * KEYED BY THE UTC DAY OF THE REQUEST, NEVER A TIMER: the first request of a new day empties the
 * ledger. IN THIS PROCESS ONLY, by decision: the ledger decides a log line and nothing else, so a
 * restart that forgets it can at worst say an account a second time that day - a duplicate line,
 * never a missed one for the day after; a durable row would be a database write on every lookup for
 * a report. Bounded: an account holds at most {@link MAIL_SENDER_DAILY_WARN} short digest prefixes,
 * and none once it has been said.
 */

/** Distinct school senders asked by one account in one UTC day above which it is said at warn. */
export const MAIL_SENDER_DAILY_WARN = 500;

/** The digest prefix kept per address: enough to count distinct ones, too short to be one. */
const PREFIX_LENGTH = 16;

/** One account's day: the prefixes seen, or `'said'` once it crossed the bound. */
type AccountDay = Set<string> | 'said';

/** The per-process ledger. One instance per `UsersService`. */
export class MailSenderVolume {
  private day = '';
  private readonly accounts = new Map<string, AccountDay>();

  /**
   * Records the digests `requesterId` asked about at `now`, and answers the account's distinct count
   * the ONE time it first exceeds {@link MAIL_SENDER_DAILY_WARN} today - `null` every other time.
   */
  record(requesterId: string, digests: Iterable<string>, now: Date = new Date()): number | null {
    const today = now.toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.accounts.clear();
    }
    let seen = this.accounts.get(requesterId);
    if (seen === 'said') return null;
    if (!seen) {
      seen = new Set();
      this.accounts.set(requesterId, seen);
    }
    for (const digest of digests) seen.add(digest.slice(0, PREFIX_LENGTH));
    if (seen.size <= MAIL_SENDER_DAILY_WARN) return null;
    const count = seen.size;
    this.accounts.set(requesterId, 'said');
    return count;
  }
}
