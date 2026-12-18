import { Log } from '$lib/utils/Log';
import { classifyMailFailure, MailError, type MailErrorKind } from './mailErrors';
import { refusalBackoffMs } from './relayRefusalGate';
import { isReactionNotice } from './mailReaction';
import type { MailSession, MailSoap } from './mailSession';
import type { ShownMailNotices } from './mailShownNotices';
import { mailShownCheckOf } from './mailShownRules';
import type { MessageSummary } from './mailTypes';
import {
  itemNumber,
  platformCursorStore,
  readMailWatchCursor,
  writeMailWatchCursor,
  type MailCursorStore,
  type MailWatchCursor,
} from './mailWatchCursor';
import {
  parseCreatedWaitSet,
  parseMessagePage,
  parseWaitSetAnswer,
  type WaitSetHandle,
} from './zimbraParse';
import {
  createWaitSetRequest,
  destroyWaitSetRequest,
  searchRequest,
  shownCheckRequest,
  waitSetRequest,
} from './zimbraRequests';

/**
 * THE NEW-MAIL WATCHER (docs/wiki/mail-client.md D11, docs/wiki/mail-client-transport.md#as-built---lot-4).
 *
 * TWO QUESTIONS, TWO ANSWERERS, AND NEITHER IS A CLOCK:
 *
 * - **"Has anything changed?"** is the SERVER's answer: a wait set (`CreateWaitSetRequest`) on the
 *   account's messages, and a `WaitSetRequest` that blocks on the server until they change. Measured
 *   on Partage 2026-11-27: `NoOpRequest wait=1` is refused there (no SOAP session is ever created),
 *   the wait set is accepted, blocks until its timeout (twenty empty 60 s waits in a row, each
 *   answered in 63 s), and wakes on ANY change of the mailbox (measured 2026-11-28: a mail sent to
 *   oneself woke it twice, ~0.1 s for the Sent copy - an empty inbox delta - and ~0.4 s for the
 *   delivery, whose delta held exactly that mail).
 * - **"What is new to me?"** is the DEVICE's durable answer: the cursor (`mailWatchCursor.ts`), the
 *   highest inbox item id already considered. The inbox read by id, newest first, stops at the first
 *   id at or below it - the ids are handed out in increasing order, so that id is the PROOF that
 *   nothing older is new, whatever a page size says.
 *
 * The wait's `timeout` ({@link WAIT_TIMEOUT_SECONDS}) is not a decision: it keeps an idle connection
 * under the web relay's idle close. If it were wrong, a wait would end with nothing (one more empty
 * round trip) or the relay would cut it (a transport failure, retried) - never a mail missed, never one
 * notified twice, because neither question reads it.
 *
 * THE ORDER IS THE PROOF THAT NO CHANGE FALLS IN A GAP: the wait set is created FIRST, then the
 * inbox is read up to the cursor, then the wait starts from the wait set's first sequence - so a mail
 * arriving while the inbox is being read is still a change the wait set holds, and the wait answers
 * at once.
 *
 * "NEVER TWICE" IS THE CURSOR, WRITTEN BEFORE THE NOTIFICATION IS POSTED: a process killed between
 * the two loses that notification, never doubles it (and the notification's id is the message's, so
 * a repost would replace, not add). A mail read elsewhere before this device reads the inbox is past
 * the cursor too, and is not notified: a change that only reads, flags or moves a mail wakes the wait
 * and finds nothing above the cursor.
 *
 * It runs ONLY while its session is `ready`; a session that ends (signed out, password asked, account
 * closed) ends the run, and the controller (`mailWatch.svelte.ts`) starts a new one at the next
 * `ready`. A transport failure is retried - unbounded in count, bounded in rate, one rung at a time
 * ({@link retryDelayMs}); the pause also ends early on the controller's events (back online, back on
 * screen).
 */

/**
 * THE BOUND CHAIN (docs/wiki/mail-client-transport.md#the-bound-chain), one ordering from one
 * constant: the wait the server is asked for ({@link WAIT_TIMEOUT_SECONDS}, with its measured
 * overshoot) ends BELOW {@link HOP_IDLE_FLOOR_S}, the smallest idle bound any hop between this page
 * and the mailbox may hold, which is below the relay's idle close (90 s), the Cloudflare edge's
 * (100 s) and nginx's (120 s). So a `WaitSetRequest` always ends with the server's own answer ("no
 * change"), never with a transport cut. `mailWatcher.test.ts` holds the order, reading the relay's
 * constants from `mail_relay.rs`.
 */
export const HOP_IDLE_FLOOR_S = 60;

/**
 * How long one `WaitSetRequest` may block on the server, in seconds. Measured on Partage 2026-11-27:
 * 60 answered after 63 s, 1 after 33 s (the server's floor is about 30 s), and with none given the
 * wait blocked past five minutes. 60 was CUT at exactly 60 s on the production web path (2026-12-16:
 * a hop outside this repository bounds a silent connection at 60 s, nginx's default), so the wait
 * asks for the floor, 30 s: it answers after ~33 s, 27 s under {@link HOP_IDLE_FLOOR_S}.
 */
export const WAIT_TIMEOUT_SECONDS = 30;

/** The server's measured overshoot of the wait it was asked for (60 s answered after 63 s). */
export const WAIT_OVERSHOOT_S = 3;

/**
 * A wait that was cut after blocking at least this long, on a run whose last wait answered, is the
 * NORMAL cycle (a hop ended a silent connection), not a server that is down: see the catch in `loop`.
 */
export const NORMAL_CYCLE_MIN_BLOCK_MS = 10_000;

/** How many inbox messages one read of the delta asks for (the next page only if the proof is not met). */
export const DELTA_PAGE_SIZE = 50;

/** Zimbra's fixed id of the inbox. */
const INBOX_FOLDER_ID = '2';

/** A new unread inbox message: what a notification is made of. */
export type NewMail = Pick<MessageSummary, 'id' | 'conversationId' | 'from' | 'subject' | 'date'>;

/** What one read of the delta found. */
export interface DeltaRead {
  /** True when there was no cursor for this mailbox: one was taken, nothing is notified. */
  baseline: boolean;
  /** The new UNREAD inbox messages, newest first. */
  fresh: NewMail[];
  /** The cursor now written. */
  cursor: MailWatchCursor;
}

/** One Zimbra SOAP call with the session's token, over whichever connection the reader holds. */
export type MailCall = (body: Record<string, unknown>) => Promise<Record<string, unknown>>;

/** The search of one page of the inbox, newest id first, after `after` when given. */
function inboxPage(limit: number, after?: string): Record<string, unknown> {
  return searchRequest('message', {
    folderId: INBOX_FOLDER_ID,
    query: '',
    offset: 0,
    limit,
    sortBy: 'idDesc',
    ...(after !== undefined ? { after } : {}),
  });
}

/** Thrown when the session moved (signed out, closed, signed in again) while a delta was read. */
function superseded(): MailError {
  return new MailError('not_signed_in', 'session-moved-during-delta');
}

/**
 * Reads what is new in the inbox since the cursor, and WRITES THE NEW CURSOR before it returns. No
 * cursor for this mailbox takes a baseline - the newest numeric inbox id - and notifies nothing: mail
 * that was there before the watcher is not news.
 *
 * Pages follow the ids (`after`, Zimbra's cursor), never an offset: a mail arriving or deleted
 * mid-read cannot shift a page. `current` is checked before the cursor is written: a session that
 * moved meanwhile (another sign-in, a sign-out) writes nothing and throws `not_signed_in`.
 *
 * @returns `fresh` empty and nothing written when the cursor could not be written (logged): the
 * mail is then announced by the next read rather than twice.
 */
export async function readNewInboxMail(
  call: MailCall,
  userId: string,
  account: string,
  store: MailCursorStore,
  current: () => boolean = () => true
): Promise<DeltaRead> {
  const cursor = await readMailWatchCursor(userId, account, store);
  if (cursor === null) {
    const newest = parseMessagePage(await call(inboxPage(DELTA_PAGE_SIZE)), 0);
    const top = newest.items.map((m) => itemNumber(m.id)).find((n) => n !== null) ?? 0;
    const taken = { account: account.toLowerCase(), highest: top };
    if (!current()) throw superseded();
    const written = await writeMailWatchCursor(userId, taken, store);
    Log.i('MAIL-WATCH', `baseline taken at item ${top} (written: ${written}) - nothing notified`);
    return { baseline: true, fresh: [], cursor: taken };
  }
  const above: MessageSummary[] = [];
  let after: string | undefined;
  let proven = false;
  for (;;) {
    const page = parseMessagePage(await call(inboxPage(DELTA_PAGE_SIZE, after)), 0);
    for (const item of page.items) {
      const n = itemNumber(item.id);
      if (n === null) continue;
      if (n <= cursor.highest) {
        proven = true;
        break;
      }
      above.push(item);
    }
    if (proven || !page.hasMore) break;
    const last = page.items[page.items.length - 1];
    if (!last) {
      // A page that says "more" and holds nothing gives no id to read after: the read stops here
      // rather than ask the same page forever, and says so.
      Log.w('MAIL-WATCH', 'ERROR: an inbox page said more and held nothing - the read stops there');
      break;
    }
    after = last.id;
  }
  const highest = above.reduce((top, m) => Math.max(top, itemNumber(m.id) ?? 0), cursor.highest);
  const next = { account: cursor.account, highest };
  if (!current()) throw superseded();
  if (highest !== cursor.highest && !(await writeMailWatchCursor(userId, next, store))) {
    Log.w(
      'MAIL-WATCH',
      'ERROR: the cursor was not written - nothing notified, the next read retries'
    );
    return { baseline: false, fresh: [], cursor };
  }
  const unread = above.filter((m) => m.flags.unread);
  // A REACTION IS A NOD, NOT A MAIL TO OPEN (principle 3): its notice is not posted. The cursor has
  // moved past it either way, so it is never reconsidered, and it stays in the list, unread.
  const reactions = unread.filter((m) => isReactionNotice(m.fragment));
  if (reactions.length > 0) {
    Log.i('MAIL-WATCH', `${reactions.length} new mail(s) are reactions - not notified`);
  }
  const fresh = unread
    .filter((m) => !reactions.includes(m))
    .map(({ id, conversationId, from, subject, date }) => ({
      id,
      conversationId,
      from,
      subject,
      date,
    }));
  // An empty delta is ORDINARY: every change of the mailbox wakes the wait (a mail sent lands in
  // Sent and wakes it first, measured 2026-11-28), so this line stays at debug.
  Log.d(
    'MAIL-WATCH',
    `delta: ${above.length} above the cursor, ${fresh.length} unread, cursor ${cursor.highest} -> ${highest}`
  );
  return { baseline: false, fresh, cursor: next };
}

/** The cap of {@link emptyWaitDelayMs}: the longest an idle mailbox's next wait is held back. */
export const EMPTY_WAIT_CAP_MS = 30_000;

/**
 * The pause after the `streak`-th EMPTY wait answer in a row (no change listed, the same `seq`):
 * 2 s, doubling, at most {@link EMPTY_WAIT_CAP_MS}. A RATE bound, never a heal: an ordinary idle
 * wait (63 s on Partage) and a `block="1"` the server did not honour answer exactly alike, so the
 * answer cannot tell them apart - and if this bound were wrong for an idle mailbox, the cost is at
 * most 30 s of latency and no mail missed, since the next wait from the stored `seq` returns any
 * change made meanwhile at once (docs/wiki/mail-client-transport.md#an-empty-answer-is-a-rate-bound).
 */
export function emptyWaitDelayMs(streak: number): number {
  return Math.min(EMPTY_WAIT_CAP_MS, 2_000 * 2 ** Math.max(0, streak - 1));
}

/** The pause before the `failures`-th retry: 2 s, doubling, at most 5 min. A RATE bound only. */
export function retryDelayMs(failures: number): number {
  return Math.min(300_000, 2_000 * 2 ** Math.max(0, failures - 1));
}

/**
 * The pause before the `failures`-th retry after a failure of `kind`. A relay refusal is NEVER
 * retried at the ladder's first rungs: a cap (4006: 20 new connections per minute per account) waits
 * the relay gate's own back-off (60 s doubling to 10 min) and an unreadable eligibility (4007) at
 * least its 5 s doubling - so the watcher never drives an open the client's gate would refuse
 * (`relayRefusalGate.ts`). A RATE bound only.
 */
export function retryDelayFor(kind: MailErrorKind, failures: number): number {
  if (kind === 'relay_cap') return refusalBackoffMs('cap', failures);
  if (kind === 'relay_unavailable') {
    return Math.max(retryDelayMs(failures), refusalBackoffMs('unavailable', failures));
  }
  return retryDelayMs(failures);
}

/**
 * The failures after which the run ENDS rather than retries: the session itself is gone or refused
 * (its state machine owns what happens next, and the controller starts a new run at `ready`), or the
 * mailbox is not one this account may watch.
 */
const ENDS_THE_RUN: ReadonlySet<MailErrorKind> = new Set<MailErrorKind>([
  'session_expired',
  'not_signed_in',
  'bad_credentials',
  'password_change_required',
  'account_closed',
  'account_unavailable',
  'not_eligible',
  // The relay refuses the account (4005): no reopen will change it, the facts must change first.
  'relay_not_eligible',
  'incompatible',
]);

/** What the watcher needs, injected so a test drives it with `FakeZimbra`. */
export interface MailWatcherDeps {
  userId: string;
  session: Pick<MailSession, 'call' | 'callOver' | 'state' | 'generation'>;
  /** A NEW connection for the run: its wait AND its delta reads (see `MailSession.callOver`). */
  openWaitChannel(): Pick<MailSoap, 'call' | 'close'>;
  /** Posts the notifications of new unread messages. Never throws (it logs its own failures). */
  notify(fresh: NewMail[]): Promise<void>;
  /**
   * Whether the account still wants new-mail notifications (its switch, read now): asked again right
   * before a notice is posted, so a switch turned off while a delta was read posts nothing.
   */
  wanted(): boolean;
  /**
   * THE LIVE LIST: told once a change the wait set reported has been read (and its notices handled).
   * The open Mail tab reloads its listed folder from it, wherever the mail went (a new mail, a flag, a
   * deletion). Never throws into the loop. The wait set is the only event source - nothing here is a
   * timer.
   */
  onChanged?(): void;
  /** The clock, in ms (`Date.now` by default): injected so a test never waits a real wait. */
  now?(): number;
  /** Resolves after `ms`, or earlier when `signal` aborts or the controller's events say "retry now". */
  pause(ms: number, signal: AbortSignal): Promise<void>;
  /**
   * Told when a run ends BY ITSELF - its session ended, the mailbox refused - never after
   * {@link MailWatcher.stop}: the controller releases what it held for the run (the Web Lock, the
   * Android service) and starts a new one only when its facts say so.
   */
  onRunEnded?(reason: string): void;
  /** Where the cursor is kept (the platform's by default). */
  store?: MailCursorStore;
  /**
   * The notices this page shows, rechecked at every read of the delta and taken down once their mail
   * is read, deleted or moved (iOS, `mailShownNotices.ts`). Absent where the page cannot take its
   * notices down (the web, a desktop) and on Android, whose native watch keeps its own list.
   */
  shown?: ShownMailNotices;
}

/**
 * The recheck's failures that take nothing down and end nothing: a fault of no other meaning (were
 * Partage to refuse the `item:` form) or an unreadable answer. Said at ERROR; the next read asks
 * again. Every other failure is the run's, as for any call.
 */
const RECHECK_FAILS_ALONE: ReadonlySet<MailErrorKind> = new Set<MailErrorKind>([
  'server',
  'invalid_query',
  'not_found',
]);

/** How one {@link MailWatcher.checkOnce} ended (the iOS background refresh reports it to the system). */
export type CheckOutcome = 'done' | 'not_ready' | 'failed';

/** The account a `ready` session is signed in to, or `null`. */
function readyAccount(session: Pick<MailSession, 'state'>): string | null {
  const state = session.state;
  return state.kind === 'ready' ? state.account.address : null;
}

/** One run's connection, and whether {@link MailWatcher.stop} closed it. */
interface RunChannel {
  soap: Pick<MailSoap, 'call' | 'close'>;
  closed: boolean;
}

export class MailWatcher {
  private run: AbortController | null = null;
  /** The run's own connection, closed by {@link stop} to end a wait or a read in flight. */
  private channel: RunChannel | null = null;
  private running: Promise<void> | null = null;
  /** The delta in flight: the loop and a background check never read and write the cursor at once. */
  private delta: Promise<unknown> = Promise.resolve();
  private readonly store: MailCursorStore;

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  constructor(private readonly deps: MailWatcherDeps) {
    this.store = deps.store ?? platformCursorStore();
  }

  /** Whether a run is going on. */
  get active(): boolean {
    return this.run !== null;
  }

  /** Starts a run if none is going on. Idempotent. */
  start(): void {
    if (this.run) return;
    const run = new AbortController();
    const channel: RunChannel = { soap: this.deps.openWaitChannel(), closed: false };
    this.run = run;
    this.channel = channel;
    Log.i('MAIL-WATCH', 'watching for new mail');
    const settle = (ended: string) => {
      if (this.run === run) {
        this.run = null;
        this.channel = null;
      }
      if (!run.signal.aborted) this.deps.onRunEnded?.(ended);
    };
    this.running = this.loop(run.signal, channel).then(settle, (err: unknown) => {
      // The loop catches every failure it can classify; reaching here is a defect, said as one.
      Log.w('MAIL-WATCH', `ERROR: the run ended on an unexpected throw (${String(err)})`);
      settle('an unexpected throw');
    });
  }

  /** Ends the run (closing its connection ends a wait or a read in flight) and waits until it has. */
  async stop(reason: string): Promise<void> {
    const run = this.run;
    if (!run) return;
    Log.i('MAIL-WATCH', `stop: ${reason}`);
    const channel = this.channel;
    this.run = null;
    this.channel = null;
    run.abort();
    if (channel) {
      channel.closed = true;
      channel.soap.close();
    }
    await this.running;
  }

  /**
   * ONE read of the delta and its notifications, no wait - the iOS background refresh. `not_ready`
   * when the session is not signed in (nothing was asked of the server).
   *
   * OVER ITS OWN CONNECTION, which `signal` CLOSES: an abort (the native budget that asked for the
   * check ended) ends the read in flight - its call fails `closed` - instead of only racing its answer.
   * A read frozen across a suspension therefore never holds {@link readAndNotify}'s chain, which every
   * later check and the waiting loop queue behind. A call not yet sent when the abort lands is never
   * sent: a closed client would otherwise open a new connection for it.
   */
  async checkOnce(signal?: AbortSignal): Promise<CheckOutcome> {
    const account = readyAccount(this.deps.session);
    if (!account) {
      Log.i('MAIL-WATCH', 'check: the mailbox is not open - nothing read');
      return 'not_ready';
    }
    if (signal?.aborted) {
      Log.i('MAIL-WATCH', 'check: abandoned before it began - nothing read');
      return 'failed';
    }
    const channel = this.deps.openWaitChannel();
    const close = () => {
      Log.i('MAIL-WATCH', 'check: abandoned - its connection is closed');
      channel.close();
    };
    signal?.addEventListener('abort', close, { once: true });
    const call: MailCall = (body) => {
      if (signal?.aborted) {
        return Promise.reject(new MailError('not_sent', 'check-abandoned'));
      }
      return this.deps.session.callOver(channel, body);
    };
    try {
      await this.readAndNotify(call, account);
      return 'done';
    } catch (err) {
      const failure = classifyMailFailure(err);
      // Closed by its own abandon: the expected end of an abort, said once above when it closed.
      if (signal?.aborted || failure.kind === 'cancelled')
        Log.i('MAIL-WATCH', `check abandoned (${failure.kind}, ${failure.code})`);
      else Log.w('MAIL-WATCH', `check failed (${failure.kind}, ${failure.code})`);
      return 'failed';
    } finally {
      signal?.removeEventListener('abort', close);
      channel.close();
    }
  }

  /**
   * The delta, then its notifications - one at a time (see {@link delta}). Nothing is written or
   * notified once the session's generation moved, or its mailbox changed, since the read began.
   */
  private readAndNotify(call: MailCall, account: string): Promise<void> {
    const { session } = this.deps;
    const generation = session.generation;
    const current = () => session.generation === generation && readyAccount(session) === account;
    const next = this.delta.then(async () => {
      // THE CURSOR AND THE NOTICES BELONG TO THE SWITCH: with it off (a run that only feeds the live
      // list) nothing is read or written, so turned on later the watch takes its baseline as ever.
      if (!this.deps.wanted()) {
        Log.d('MAIL-WATCH', 'notifications are off - the delta is not read (the live list only)');
        return;
      }
      if (this.deps.shown) await this.recheckShown(call, this.deps.shown, current);
      const read = await readNewInboxMail(call, this.deps.userId, account, this.store, current);
      if (read.fresh.length === 0) return;
      if (!current()) {
        Log.i('MAIL-WATCH', 'the session moved after the read - nothing notified');
        return;
      }
      if (!this.deps.wanted()) {
        Log.i('MAIL-WATCH', 'the switch was turned off during the read - nothing notified');
        return;
      }
      await this.deps.notify(read.fresh);
    });
    this.delta = next.catch(() => undefined);
    return next;
  }

  /**
   * THE RECHECK OF THE NOTICES SHOWN (docs/wiki/mail-client-transport.md#a-notice-goes-when-its-mail-is-read-2026-12-01):
   * ONE search for exactly the listed ids, before the delta; every one no longer unread in the inbox
   * (read, deleted, moved) has its notice taken down and leaves the list. A transport failure or a
   * lapsed session throws, as any call of the read does; a fault of no other meaning, or an answer
   * that cannot prove which are read, takes nothing down and says so at ERROR.
   */
  private async recheckShown(
    call: MailCall,
    shown: ShownMailNotices,
    current: () => boolean
  ): Promise<void> {
    const listed = await shown.listed();
    if (listed.length === 0) {
      Log.d('MAIL-WATCH', 'recheck: no notice shown - nothing asked');
      return;
    }
    let gone: number[] | null;
    try {
      gone = mailShownCheckOf(listed, parseMessagePage(await call(shownCheckRequest(listed)), 0));
    } catch (err) {
      const failure = classifyMailFailure(err);
      if (!RECHECK_FAILS_ALONE.has(failure.kind)) throw err;
      Log.w(
        'MAIL-WATCH',
        `ERROR: recheck of ${listed.length} shown notice(s) refused (${failure.kind}, ${failure.code}) - nothing taken down`
      );
      return;
    }
    if (gone === null) {
      Log.w(
        'MAIL-WATCH',
        `ERROR: recheck of ${listed.length} shown notice(s) answered a partial page - nothing taken down`
      );
      return;
    }
    if (gone.length === 0) {
      Log.d('MAIL-WATCH', `recheck: checked ${listed.length}, all still unread in the inbox`);
      return;
    }
    if (!current()) throw superseded();
    const outcome = await shown.clear(gone);
    // Said on the outcome: a take-down that failed is said by the list at ERROR, never as done here.
    if (outcome.kind === 'cleared') {
      Log.i(
        'MAIL-WATCH',
        `recheck: checked ${listed.length}, ${gone.length} (${gone.join(',')}) read, deleted or moved - ${outcome.notices} notice(s) taken down`
      );
    }
  }

  /** One run; resolves with why it ended. */
  private async loop(signal: AbortSignal, channel: RunChannel): Promise<string> {
    const { session } = this.deps;
    const call: MailCall = (body) => session.callOver(channel.soap, body);
    let handle: WaitSetHandle | null = null;
    let readDelta = true;
    let failures = 0;
    // Whether a wait on the CURRENT wait set has blocked and answered normally: a wait set lost or
    // cancelled before that is a failure of the ladder, never a free re-creation (a server that
    // cancels every new wait set would otherwise be asked again with no bound on the rate).
    let healthy = false;
    // Empty answers in a row (no change, the same `seq`): their own short ladder, see emptyWaitDelayMs.
    let emptyStreak = 0;
    // A change the wait reported, whose delta is not yet read: the live list is told after it is.
    let changePending = false;
    // When the wait now in flight was sent; null outside a wait.
    let waitingSince: number | null = null;
    try {
      while (!signal.aborted) {
        const account = readyAccount(session);
        if (!account) {
          Log.i('MAIL-WATCH', `the mailbox is ${session.state.kind} - the run ends`);
          return `the mailbox is ${session.state.kind}`;
        }
        try {
          if (!handle) {
            handle = parseCreatedWaitSet(await call(createWaitSetRequest(account)));
            healthy = false;
            Log.d('MAIL-WATCH', 'wait set created');
            readDelta = true;
          }
          if (readDelta) {
            await this.readAndNotify(call, account);
            readDelta = false;
            if (changePending) {
              changePending = false;
              this.tellChanged();
            }
          }
          if (signal.aborted) break;
          waitingSince = this.now();
          const answer = parseWaitSetAnswer(
            await call(waitSetRequest(handle.waitSet, handle.seq, WAIT_TIMEOUT_SECONDS))
          );
          waitingSince = null;
          if (signal.aborted) break;
          if (answer.canceled) {
            handle = null;
            failures = await this.lostWaitSet('cancelled by the server', healthy, failures, signal);
            readDelta = true;
            continue;
          }
          failures = 0;
          healthy = true;
          const empty = !answer.changed && answer.seq === handle.seq;
          handle = { waitSet: handle.waitSet, seq: answer.seq };
          if (answer.changed) {
            Log.d('MAIL-WATCH', 'the mailbox changed - reading the delta');
            readDelta = true;
            changePending = true;
          }
          if (!empty) {
            emptyStreak = 0;
            continue;
          }
          emptyStreak++;
          const delay = emptyWaitDelayMs(emptyStreak);
          // Said ONCE per streak, when it reaches the cap - never per empty answer.
          if (
            delay === EMPTY_WAIT_CAP_MS &&
            emptyWaitDelayMs(emptyStreak - 1) < EMPTY_WAIT_CAP_MS
          ) {
            Log.d(
              'MAIL-WATCH',
              `${emptyStreak} empty waits in a row - the next ones are ${delay} ms apart`
            );
          }
          await this.deps.pause(delay, signal);
        } catch (err) {
          if (signal.aborted) break;
          const failure = classifyMailFailure(err);
          const blockedMs = waitingSince === null ? 0 : this.now() - waitingSince;
          waitingSince = null;
          if (failure.kind === 'transport' && handle && blockedMs >= NORMAL_CYCLE_MIN_BLOCK_MS) {
            // A wait that had blocked a long time and is cut by the path is a silent
            // connection a hop ended: the server was reachable throughout. It
            // is the normal cycle, never a rung of the ladder (the next attempt that fails to even
            // connect IS counted), so the next wait is opened at once.
            Log.i(
              'MAIL-WATCH',
              `the wait was cut by the path after ${blockedMs} ms (${failure.code}) - normal cycle, reopening`
            );
            failures = 0;
            readDelta = true;
            continue;
          }
          if (failure.kind === 'wait_lost') {
            handle = null;
            failures = await this.lostWaitSet('lapsed on the server', healthy, failures, signal);
            readDelta = true;
            continue;
          }
          if (failure.kind === 'cancelled') {
            // The signal is live (an abort broke out above), so the cut was SOMEONE ELSE's: a Retry
            // press restarting the connection, the iOS background cut. Not a failure and not the end
            // of the run: the wait is opened again, with the usual bounded backoff.
            Log.i(
              'MAIL-WATCH',
              `the wait was cut by this device while the watch is live (${failure.code}) - reopening`
            );
            failures++;
            readDelta = true;
            await this.deps.pause(retryDelayFor(failure.kind, failures), signal);
            continue;
          }
          if (ENDS_THE_RUN.has(failure.kind)) {
            Log.i('MAIL-WATCH', `the run ends: ${failure.kind} (${failure.code})`);
            return `${failure.kind} (${failure.code})`;
          }
          failures++;
          // The delta is read again after any failure: the wait set may have lapsed meanwhile.
          readDelta = true;
          const delay = retryDelayFor(failure.kind, failures);
          Log.w(
            'MAIL-WATCH',
            `${failure.kind === 'relay_unavailable' ? 'ERROR: ' : ''}${failure.kind} (${failure.code}) - retry ${failures} in at most ${delay} ms`
          );
          await this.deps.pause(delay, signal);
        }
      }
      return 'stopped';
    } finally {
      await this.release(channel, handle);
    }
  }

  /** Tells the live list a change was read; its failure is logged, never the run's. */
  private tellChanged(): void {
    try {
      this.deps.onChanged?.();
    } catch (err) {
      Log.w('MAIL-WATCH', `ERROR: the live list's change handler threw (${String(err)})`);
    }
  }

  /**
   * A wait set the server dropped (`wait_lost`, or `canceled`): another at once when the last one
   * had blocked normally - the server's own answer, a proof - or after the ladder's next rung when it
   * had not. Returns the failure count to carry on with.
   */
  private async lostWaitSet(
    why: string,
    healthy: boolean,
    failures: number,
    signal: AbortSignal
  ): Promise<number> {
    if (healthy) {
      Log.i('MAIL-WATCH', `the wait set was ${why} - another is created`);
      return failures;
    }
    const count = failures + 1;
    const delay = retryDelayMs(count);
    Log.w(
      'MAIL-WATCH',
      `the wait set was ${why} before any wait blocked - retry ${count} in at most ${delay} ms`
    );
    await this.deps.pause(delay, signal);
    return count;
  }

  /**
   * Releases the wait set on the server while the session still can, then closes the connection. A
   * connection {@link stop} closed cannot carry it: a spare one does, closed after.
   */
  private async release(channel: RunChannel, handle: WaitSetHandle | null): Promise<void> {
    if (!handle || !readyAccount(this.deps.session)) {
      channel.soap.close();
      return;
    }
    const via = channel.closed ? this.deps.openWaitChannel() : channel.soap;
    try {
      await this.deps.session.callOver(via, destroyWaitSetRequest(handle.waitSet));
      Log.d('MAIL-WATCH', 'wait set released');
    } catch (err) {
      // It lapses on the server by itself; the line says it was not released.
      Log.d('MAIL-WATCH', `the wait set was not released (${classifyMailFailure(err).kind})`);
    } finally {
      via.close();
      channel.soap.close();
    }
  }
}
