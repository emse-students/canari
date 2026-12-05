/**
 * HOW MANY DISTINCT SCHOOL SENDERS ONE ACCOUNT HAS ASKED ABOUT TODAY, so an account that walks the
 * school directory through `POST /users/mail-senders` is SAID, once, and then STOPPED
 * (docs/wiki/mail-client.md#d13---a-senders-canari-face-lead-2026-11-30).
 *
 * The route is throttled (50 addresses a request, 20 requests a minute: up to 1,000 addresses a
 * minute), which bounds the cost but not the use: at that pace one account can test every school
 * address in minutes. What it would learn is already open to it by name (the Canari directory, C1),
 * but a reader's inbox shows tens of distinct school senders a day, a shared mailbox a few hundred -
 * an account far past that is doing something else, and nothing would say so. Past
 * {@link MAIL_SENDER_DAILY_WARN} it is said; past {@link MAIL_SENDER_DAILY_CAP} a request naming a
 * NEW sender is refused (429 `MAIL_SENDERS_DAILY_CAP`, review of #4289): the senders already
 * answered today stay answerable, so a reader's screen keeps its faces.
 *
 * KEYED BY THE UTC DAY OF THE REQUEST, NEVER A TIMER: the first request of a new day empties the
 * ledger. IN THIS PROCESS ONLY, by decision: a durable row would be a database write on every lookup.
 * What a restart costs is stated, not hidden: the line can be said a second time that day, and the
 * cap starts over - so the cap bounds a walk to {@link MAIL_SENDER_DAILY_CAP} senders per account per
 * day AND per process life (core-service restarts only with a deploy). Bounded: an account holds at
 * most {@link MAIL_SENDER_DAILY_CAP} short digest prefixes.
 */

import { HttpException, HttpStatus } from '@nestjs/common';
import { RefusalCode, refusalBody } from '../common/refusal-codes';

/** Distinct school senders asked by one account in one UTC day above which it is said at warn. */
export const MAIL_SENDER_DAILY_WARN = 500;

/**
 * Distinct school senders one account may ask about in one UTC day: a request that would take it past
 * this is refused. Four times the warning: a busy association mailbox shows a few hundred.
 */
export const MAIL_SENDER_DAILY_CAP = 2000;

/** The digest prefix kept per address: enough to count distinct ones, too short to be one. */
const PREFIX_LENGTH = 16;

/** One account's day: the prefixes seen, and whether the warning was said. */
interface AccountDay {
  seen: Set<string>;
  said: boolean;
}

/** What one request does to its account's day. */
export interface VolumeVerdict {
  /** The request would take the account past {@link MAIL_SENDER_DAILY_CAP}: refuse it, nothing recorded. */
  refused: boolean;
  /** The distinct count, the ONE time the account first exceeds the warning today; `null` otherwise. */
  warnAt: number | null;
}

/** The per-process ledger. One instance per `UsersService`. */
export class MailSenderVolume {
  private day = '';
  private readonly accounts = new Map<string, AccountDay>();

  /**
   * Records the digests `requesterId` asks about at `now` - unless they would take the account past
   * {@link MAIL_SENDER_DAILY_CAP}, in which case nothing is recorded and the request is `refused`.
   */
  record(requesterId: string, digests: Iterable<string>, now: Date = new Date()): VolumeVerdict {
    const today = now.toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.accounts.clear();
    }
    let day = this.accounts.get(requesterId);
    if (!day) {
      day = { seen: new Set(), said: false };
      this.accounts.set(requesterId, day);
    }
    const fresh = new Set<string>();
    for (const digest of digests) {
      const prefix = digest.slice(0, PREFIX_LENGTH);
      if (!day.seen.has(prefix)) fresh.add(prefix);
    }
    if (day.seen.size + fresh.size > MAIL_SENDER_DAILY_CAP) return { refused: true, warnAt: null };
    for (const prefix of fresh) day.seen.add(prefix);
    if (day.said || day.seen.size <= MAIL_SENDER_DAILY_WARN)
      return { refused: false, warnAt: null };
    day.said = true;
    return { refused: false, warnAt: day.seen.size };
  }
}

/** The refusal of a request past {@link MAIL_SENDER_DAILY_CAP}: 429, coded `MAIL_SENDERS_DAILY_CAP`. */
export class MailSendersDailyCapException extends HttpException {
  constructor() {
    super(
      refusalBody(
        RefusalCode.MAIL_SENDERS_DAILY_CAP,
        'too many distinct mail senders asked today - the faces stay initials until tomorrow',
        { max: MAIL_SENDER_DAILY_CAP }
      ),
      HttpStatus.TOO_MANY_REQUESTS
    );
  }
}
