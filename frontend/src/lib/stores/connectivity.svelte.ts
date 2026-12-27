/**
 * Reactive connectivity state for the whole app.
 *
 * Two facts are tracked, because neither one alone is the truth:
 *
 * - `isOnline` mirrors `navigator.onLine`. It is *optimistic*: a captive portal, a Wi-Fi network
 *   with no route out, or a backend that is simply down all report `true`. It is a fast negative
 *   signal ("definitely no network") and nothing more.
 * - `serverReachable` records whether the last call that actually left the device succeeded. That
 *   is the only positive evidence we ever get.
 *
 * `isOffline` derives from both, so a device that believes it is online but cannot reach the
 * backend is still treated as offline.
 *
 * Only a *transport* failure may clear `serverReachable`. An HTTP answer - any status, including
 * 401 or 502 - proves the server was reached, and must be handled by the caller as an answer, not
 * as a connectivity problem. Conflating the two is how a logged-in user gets signed out by a
 * flaky link.
 */

import { RequestDeadlineError } from '$lib/utils/requestDeadline';
import {
  TransportFailureError,
  transportFailureEvidence,
  type NetworkStack,
} from '$lib/utils/transportFailure';
import { isAppOnScreen, onAppScreenChange } from '$lib/utils/appForeground';
import { createChangeLatch } from '$lib/utils/changeLatch';

/** Callback invoked when connectivity is regained (offline -> online). */
export type ReconnectListener = () => void;

/**
 * The `slow` state is DERIVED FROM WHAT ANSWERS ACTUALLY TOOK, not from a guess about the link
 * (WP-OFF-5), and it must measure THE LINK, not the server. Two readings feed it:
 *
 * - **The latency FLOOR of the last few answers.** The time to the response head of a call is
 *   link RTT plus server processing; processing only ever ADDS. So the smallest of the last
 *   {@link LATENCY_WINDOW} samples is the closest reading of the link, and one heavy feed, list or
 *   MLS call cannot lift it while any cheap call (a presence poll, the version probe) answers fast.
 *   The first version averaged every call (EWMA) and accused the link for server work: the Mi 9T
 *   bench phone showed the strip at a smoothed 784 ms with NOTHING in flight on a good link
 *   (2026-10-11). Measured on this estate, a good link answers a small GET in ~16 ms, the Slow 3G
 *   profile (400 ms RTT) in ~440 ms and the 2G-like profile (800 ms RTT) in ~960 ms (CDP,
 *   2026-10-09). Entered at 700 ms (between Slow 3G and the 2G-like profile), left at 350 ms: the
 *   gap is hysteresis, so a link hovering at the threshold does not make the hint flicker.
 * - **A request still unanswered after 5 s, while NOTHING ELSE answered meanwhile.** If any other
 *   call was answered since it started, the link is alive and the delay is that route's own server
 *   time, so it raises nothing. (No call in the app is a long poll or a stream - audited
 *   2026-10-11, the socket is separate - so a legitimately open request needs no exemption.)
 *
 * Neither can cause load, only a hint: if either were wrong, a small icon would be wrong.
 */
export const SLOW_ENTER_MS = 700;
export const SLOW_EXIT_MS = 350;
export const SLOW_IN_FLIGHT_MS = 5_000;
/**
 * How late the in-flight timer may fire before the delay is blamed on THIS DEVICE rather than the
 * link. The timer measures wall time, and a renderer whose single thread is busy (decoding a queued
 * 13 MB attachment, 2026-10-10, Pixel 6a) fires it seconds late and delays every response handler by
 * as much - a "slow link" that is only a slow phone. A timer that ran this far behind its own
 * schedule proves nothing about the network, so it raises no hint.
 */
export const LOOP_LAG_TOLERANCE_MS = 1_000;
/** How many recent answers the latency floor is taken over. */
const LATENCY_WINDOW = 5;
/** Samples needed before the floor may enter `slow` - one answer is not a link. */
const MIN_SAMPLES = 3;
/**
 * Consecutive deadline expiries (with no answer in between) after which the server is treated as
 * unreachable. One expiry is a slow or lossy moment; two in a row with nothing answered is the
 * black-holed link that raises no error at all.
 */
export const STALLS_BEFORE_UNREACHABLE = 2;

/**
 * Asks the server whether it is there. Resolves true when ANY answer came back, false when none did.
 * Supplied from outside (`reachabilityProbe.ts`) so this store imports no URL and no network code.
 */
export type ReachabilityProbe = (stack?: NetworkStack) => Promise<boolean>;

/**
 * Pauses (ms) between the probes of one resume, and so also how many there are. BOUNDED ON PURPOSE:
 * a resume sends at most four tiny GETs per event, doubling apart, each jittered by +-25 % so two
 * devices coming back together do not probe in lockstep. After the last one the store stops asking
 * and waits for the browser's next `online` event or any request that succeeds - it never polls.
 * `online` probes at once; a transition to unreachable waits a second first, because the failure it
 * follows is the best evidence the link is still down.
 */
export const PROBE_DELAYS_AFTER_ONLINE_MS = [0, 1_000, 2_000, 4_000];
export const PROBE_DELAYS_AFTER_FAILURE_MS = [1_000, 2_000, 4_000, 8_000];

/** Options of {@link ConnectivityStore.trackRequest}. */
export interface TrackRequestOptions {
  /** A body big enough that its time is mostly upload: never arms the in-flight hint. */
  transfer?: boolean;
}

/** A request counted by {@link ConnectivityStore.trackRequest}; settle it exactly once. */
export interface TrackedRequest {
  /**
   * OUR API answered (any status, its JSON - see `responseOrigin`). `latencyMs` is excluded from the
   * average when `measured` is false. `stack` is the HTTP stack that delivered the answer, when the
   * routing knows it: an unreachable verdict earned on the OTHER stack is not lifted by it.
   */
  answered(measured?: boolean, stack?: NetworkStack): void;
  /**
   * Something answered that is not proven to be our API (no JSON type): a captive portal's `511`, a
   * WAF's HTML `403`, an edge's 5xx page - and equally our own non-JSON answers, which the header
   * cannot tell apart (a binary live segment, a `204`, a void handler, nginx's HTML `401` from
   * `auth_request`). So it says nothing about REACHABILITY, which it leaves where it was, and no
   * latency sample is taken. It does say the LINK delivered an answer: the stall count restarts and
   * `lastAnswerAt` moves, so slow / not-JSON / slow is never two stalls in a row, and a slow route
   * beside it is not read as a quiet link by the in-flight hint.
   *
   * @param what The request and what answered it, for the debug line.
   */
  unproven(what: string): void;
  /** The request failed before an answer: a transport failure, a deadline expiry or a cancellation. */
  failed(error: unknown): void;
  /**
   * The request was cut by the app's SUSPENSION (it was in flight when the app left the screen,
   * `suspensionEpoch.ts`): the OS stopped it, so it says nothing about the link or the server. Settled
   * with no verdict - no stall counted, no answer noted, reachability untouched.
   */
  suspended(): void;
}

class ConnectivityStore {
  /** `navigator.onLine`, kept in sync with the `online`/`offline` events. Optimistic by nature. */
  isOnline = $state(true);

  /**
   * True until a request fails at transport level, then again once any request succeeds.
   * Starts optimistic: nothing has failed yet, so nothing justifies degrading the UI.
   */
  serverReachable = $state(true);

  /**
   * True while answers are arriving but slowly (see {@link SLOW_ENTER_MS}). Never set while
   * offline: a link that reaches nothing is `isOffline`, and the two hints must not stack.
   */
  slow = $state(false);

  /** Floor of the recent time-to-response-head samples in ms, 0 until the first answer. Diagnostics and tests. */
  latencyMs = 0;
  private recent: number[] = [];
  private lastAnswerAt = 0;
  /**
   * THE LINK EPOCH: counts every offline transition. An answer is evidence about the link only in
   * the epoch it arrived in - one from before a Wi-Fi cut says nothing about the link after it, and
   * no wall-clock freshness window is needed (a 6-10 s narrow link is slow, not unreachable).
   */
  private linkEpoch = 0;
  /** The {@link linkEpoch} in force when `lastAnswerAt` was written. */
  private lastAnswerEpoch = 0;
  private latencySlow = false;
  private inFlightSlow = false;
  private consecutiveStalls = 0;
  /**
   * THE UNREACHABLE SPELL: counts every entry into "unreachable". It is the value the
   * "already unreachable" latch is keyed on, so that line is said ONCE per spell, not once per
   * deadline that expires inside it (a burst of stalled requests printed a burst of identical lines).
   */
  private unreachableSpell = 0;
  /** Deadlines that expired AFTER the first one of the current spell was said; reported when it ends. */
  private deadlinesWhileUnreachable = 0;
  /** The stack the standing "unreachable" verdict was earned on; `null` when it names none. */
  private unreachableStack: NetworkStack | null = null;
  /** Answers from the other stack since the verdict, reported once when the spell closes. */
  private answersFromOtherStack = 0;
  /** Whether a spent probe run was already said at warn in the current unreachable spell. */
  private spentRunSaidThisSpell = false;
  private readonly spellLatch = createChangeLatch();
  private nextRequestId = 0;
  private readonly inFlight = new Map<number, ReturnType<typeof setTimeout>>();

  /** True when the app should behave as offline: no network, or a network that reaches nothing. */
  get isOffline(): boolean {
    return !this.isOnline || !this.serverReachable;
  }

  private probe: ReachabilityProbe | null = null;
  private probing = false;
  /**
   * A resume's probing stopped because the app left the screen, and is owed when it comes back.
   * DURABLE STATE, not a timer: the return to the screen is the event that settles it.
   */
  private probeOwedOnScreen = false;
  /**
   * Whether probing pauses while the app is off screen: the native mobile runtimes only, where the
   * OS pauses the app and starves its requests. A web or desktop tab in the background keeps its
   * network, and its probes keep restoring a link it may need. Set by `installReachabilityProbe`.
   */
  private probePausesOffScreen = false;
  private listeners = new Set<ReconnectListener>();
  private listenersInstalled = false;
  /**
   * An `online` hint arrived and no answer has proven the link since: the one reconnect of this
   * episode is owed and is emitted by the first answer ({@link notifyServerReachable}), never by
   * the hint itself.
   */
  private reconnectOwed = false;
  /** How many times {@link onReconnect} fired in this document - see {@link reconnectCount}. */
  private reconnects = 0;

  /**
   * How many times connectivity was regained in this document, counted whether or not anyone was
   * listening. Monotonic (even across {@link reset}): a reader records it before a request and
   * compares after, so a return that happened while it waited is not missed - the seed answer's
   * park (`parkAskUntilNextLink`) is that reader.
   */
  get reconnectCount(): number {
    return this.reconnects;
  }

  /**
   * Installs the `online`/`offline` window listeners once. Called from every mutator so a store
   * imported by a non-UI module (the outbox, the session) still tracks the browser events without
   * needing an explicit init call from a component.
   */
  private ensureGlobalListeners(): void {
    if (this.listenersInstalled || typeof window === 'undefined') return;
    this.listenersInstalled = true;
    this.isOnline = navigator.onLine;
    window.addEventListener('online', () => {
      console.log('[CONNECTIVITY] browser reports online');
      this.isOnline = true;
      // The browser regaining a link says nothing about the backend: an `online` event is a HINT,
      // never proof (measured on the Mi 9T, 1.9.0-alpha.7, 2026-12-07: listeners fired at once ran
      // against a link still dead, gated on `isOffline`, and healed only on the second emit ~1.4 s
      // later). So no listener runs here. The return is OWED, and the probe sent in the same
      // breath (WP-OFF-6) earns it: its answer, or any other request's, emits ONCE.
      this.reconnectOwed = true;
      void this.probeUntilReachable(PROBE_DELAYS_AFTER_ONLINE_MS, 'online event');
    });
    window.addEventListener('offline', () => {
      console.log('[CONNECTIVITY] browser reports offline');
      this.isOnline = false;
      this.linkEpoch++;
    });
    // The probing a pause stopped resumes with the app, from its first attempt: what was learned
    // before the pause says nothing about the link now.
    onAppScreenChange((onScreen) => {
      if (!onScreen || !this.probeOwedOnScreen) return;
      this.probeOwedOnScreen = false;
      if ((this.serverReachable && !this.reconnectOwed) || !this.isOnline) return;
      void this.probeUntilReachable(PROBE_DELAYS_AFTER_ONLINE_MS, 'app back on screen');
    });
  }

  /**
   * True when the BROWSER says there is no network at all (`navigator.onLine` false, kept by the
   * `online`/`offline` events). The one negative it gives is reliable - no interface, airplane
   * mode - and its return is announced by an `online` event, which starts the probe, and the first answer
   * then runs every reconnect listener once. So a request that needs the server may be refused on this fact without being
   * sent: it could only fail, and the event that ends the condition is guaranteed to be heard.
   *
   * A NEGATIVE ONLY: `false` here proves nothing about reachability (captive portal, server down).
   * Measured on the Mi 9T, airplane mode, `v1.2.9-alpha.1` (2026-10-15): the cold start's refresh
   * failed and no failure probe ran, so `isOnline` was already false; the `online` event came when
   * the radio did.
   */
  browserReportsNoNetwork(): boolean {
    this.ensureGlobalListeners();
    return !this.isOnline;
  }

  /**
   * Records that a request reached the server (whatever it answered).
   *
   * @param stack The HTTP stack that delivered the answer. A verdict earned on one stack is lifted
   *   only by an answer from THAT stack: the WebView's resolver can answer reads while the plugin's
   *   cannot resolve the host (owner's Android log, 2026-11-25: four flaps in four seconds), and a
   *   lift by the wrong stack flushed the outbox into the same failure. Absent = unknown, which
   *   lifts as it always did (one stack).
   */
  notifyServerReachable(stack?: NetworkStack): void {
    this.ensureGlobalListeners();
    if (this.serverReachable && this.isOnline && !this.reconnectOwed) return;
    if (
      !this.serverReachable &&
      this.isOnline &&
      this.unreachableStack !== null &&
      stack !== undefined &&
      stack !== this.unreachableStack
    ) {
      // Counted, said once on the line that closes the spell: an answer that proves nothing about
      // the stack that failed is expected here, and one line each would be the noise.
      this.answersFromOtherStack++;
      // BUT IT IS THE REASON TO ASK THE FAILED STACK AGAIN. The probe run the verdict started is
      // bounded and may be spent, and the requests that would otherwise lift the verdict - the
      // outbox's writes - wait on this very verdict (`isOffline`): without this, a plugin outage
      // longer than one run left the app offline while every read answered, until an `online`
      // event. An event, not a clock: SINGLE-FLIGHT, so a run in progress is joined and this adds
      // nothing while one runs.
      void this.probeUntilReachable(PROBE_DELAYS_AFTER_FAILURE_MS, 'an answer on the other stack');
      return;
    }
    const extra = this.deadlinesWhileUnreachable;
    const other = this.answersFromOtherStack;
    const notes = [
      extra > 0 ? `${extra} more request deadline(s) expired while it was unreachable` : '',
      other > 0
        ? `${other} answer(s) from the ${this.unreachableStack === 'plugin' ? 'webview' : 'plugin'} stack did not lift it`
        : '',
    ].filter(Boolean);
    console.log(
      notes.length > 0
        ? `[CONNECTIVITY] server reachable again (${notes.join('; ')})`
        : '[CONNECTIVITY] server reachable again'
    );
    this.deadlinesWhileUnreachable = 0;
    this.unreachableStack = null;
    const wasOffline = this.isOffline || this.reconnectOwed;
    this.reconnectOwed = false;
    // A new count starts with the server back, whichever answer brought it back.
    this.consecutiveStalls = 0;
    this.serverReachable = true;
    this.isOnline = true;
    if (wasOffline) this.emitReconnect();
  }

  /**
   * Records the verdict "the server is unreachable" and starts the probe back. Callers are the transport
   * failures (DNS failure, no route, refused socket), the two-deadline stall, and the session paths that
   * end with no token ('login without a token', 'token still unavailable') - never an HTTP status, which
   * is an answer, not a disconnection.
   *
   * @param evidence WHAT proved it, printed on the verdict line so a log tells a black-holed link
   *   (`2 request deadlines in a row`) from a refused socket (`transport failure: <error type>`) -
   *   the distinction the stall counter exists for. The caller states it; this never guesses.
   */
  notifyServerUnreachable(evidence: string, stack?: NetworkStack): void {
    this.ensureGlobalListeners();
    if (!this.serverReachable) return;
    console.log(
      `[CONNECTIVITY] server unreachable (${evidence}${stack ? `, ${stack} stack` : ''})`
    );
    this.unreachableStack = stack ?? null;
    this.answersFromOtherStack = 0;
    this.spentRunSaidThisSpell = false;
    this.serverReachable = false;
    this.unreachableSpell++;
    this.deadlinesWhileUnreachable = 0;
    this.recomputeSlow();
    // The browser still believes it has a link, so no `online` event will ever announce its return:
    // something has to ask. Only when the browser does not already say it is offline - then the
    // `online` event is the trigger and this would be a probe into a known-dead link.
    if (this.isOnline) {
      void this.probeUntilReachable(PROBE_DELAYS_AFTER_FAILURE_MS, 'transport failure');
    }
  }

  /** Registers the reachability probe. `null` removes it (tests). */
  setReachabilityProbe(probe: ReachabilityProbe | null): void {
    this.probe = probe;
  }

  /** Whether probing pauses off screen ({@link probePausesOffScreen}); the native mobile runtimes. */
  setProbePausesOffScreen(pauses: boolean): void {
    this.probePausesOffScreen = pauses;
  }

  /**
   * ASKS FOR ONE PROBE RUN on behalf of a control disabled BECAUSE of the unreachable verdict (a
   * payment, a booking, a call). The tap that used to be the request lifting the verdict is now
   * withheld, so something else must be able to re-prove reachability, or the user is stuck behind a
   * verdict nobody can lift. It is the existing run through the existing API: SINGLE-FLIGHT (a run in
   * progress is joined), bounded by its delays, and a no-op unless the device has a link and the
   * verdict is "unreachable". No timer and no loop of its own; an answer lifts the verdict exactly
   * as any successful request does.
   *
   * @param reason Short name of who asked, for the log line.
   */
  requestReachabilityProbe(reason: string): void {
    if (!this.isOnline || this.serverReachable) return;
    console.debug(`[CONNECTIVITY] a gated control asked for a probe (${reason})`);
    void this.probeUntilReachable(PROBE_DELAYS_AFTER_ONLINE_MS, reason);
  }

  /**
   * ASKS FOR ONE PROBE RUN ALTHOUGH THE BROWSER SAYS "NO NETWORK", for a caller refused on the
   * browser's word alone (the auth gate's no-network spell, `auth.ts`). `navigator.onLine === false`
   * proves nothing: a WebView that missed its `online` event keeps it false after the link is back, and
   * then NOTHING sends a request, so nothing could ever answer to lift it (cold-start item d). The
   * answer of this probe is that proof: `notifyServerReachable` sets `isOnline` and emits the
   * reconnect, which ends the spell. Same bounds as every probe run (single-flight, a fixed ladder of
   * attempts, never while the app is off screen on a phone); no timer and no loop of its own.
   *
   * @param reason Short name of who asked, for the log line.
   */
  requestProbeDespiteBrowser(reason: string): void {
    this.ensureGlobalListeners();
    if (this.isOnline) {
      this.requestReachabilityProbe(reason);
      return;
    }
    console.debug(
      `[CONNECTIVITY] a refused caller asked for a probe despite the browser (${reason})`
    );
    void this.probeUntilReachable(PROBE_DELAYS_AFTER_ONLINE_MS, reason, true);
  }

  /**
   * Probes the server until it answers, over a bounded number of attempts (see
   * {@link PROBE_DELAYS_AFTER_ONLINE_MS}). SINGLE-FLIGHT: a second trigger while one runs joins it
   * rather than starting another, so a flapping link cannot multiply probes. The answer itself is
   * recorded by the probe's own `trackedFetch` - `notifyServerReachable` fires reconnect listeners
   * (the outbox flush) exactly as any successful request would, with no second path.
   *
   * ON A PHONE, NEVER WHILE THE APP IS OFF SCREEN. A paused app's requests are the OS's to starve,
   * so a probe then measures the pause, not the link - and was seen probing on after the pause
   * (Android 1.5.3, 2026-10-31). The loop stops at the next attempt and is owed to the return to
   * the screen (`probeOwedOnScreen`), which starts it afresh. A web or desktop tab is not paused by
   * its OS and keeps probing ({@link probePausesOffScreen}).
   */
  private async probeUntilReachable(
    delaysMs: readonly number[],
    reason: string,
    despiteBrowser = false
  ): Promise<void> {
    if (!this.probe || this.probing) return;
    this.probing = true;
    try {
      for (let attempt = 0; attempt < delaysMs.length; attempt++) {
        if (this.stopProbingOffScreen(reason)) return;
        const pause = delaysMs[attempt] * (0.75 + Math.random() * 0.5);
        if (pause > 0) await new Promise((resolve) => setTimeout(resolve, pause));
        // Someone else answered, or the link left again: nothing left to find out.
        if ((this.serverReachable && !this.reconnectOwed) || (!this.isOnline && !despiteBrowser))
          return;
        if (this.stopProbingOffScreen(reason)) return;
        // THROUGH THE STACK THAT EARNED THE VERDICT: only its answer can lift it.
        const answered = await this.probe(this.unreachableStack ?? undefined).catch(() => false);
        if (answered) {
          console.log(`[CONNECTIVITY] probe answered (${reason}, attempt ${attempt + 1})`);
          return;
        }
      }
      // Said at warn ONCE per spell: the runs an answer on the other stack re-arms (above) would
      // otherwise repeat the same accusation for as long as the failed stack stays down.
      const line = `[CONNECTIVITY] ${delaysMs.length} probe(s) after ${reason} got no answer - waiting for the next online event or any successful request${this.unreachableStack ? ` on the ${this.unreachableStack} stack` : ''}`;
      if (this.spentRunSaidThisSpell) console.debug(line);
      else console.warn(line);
      this.spentRunSaidThisSpell = true;
    } finally {
      this.probing = false;
    }
  }

  /** True (and the probing owed to the screen's return, said once) when the app is off screen. */
  private stopProbingOffScreen(reason: string): boolean {
    if (!this.probePausesOffScreen || isAppOnScreen()) return false;
    this.probeOwedOnScreen = true;
    console.log(
      `[CONNECTIVITY] app off screen - probing after ${reason} stops until it is back on screen`
    );
    return true;
  }

  /**
   * Whether the link demonstrably delivered an answer WHILE a request that left at `startedAt`
   * waited: one that came after it left AND in the current link epoch ({@link linkEpoch}). An
   * answer from before a Wi-Fi cut is not evidence about the link as it is now - read on the Mi 9T
   * (2026-11-14), a read that left before the cut was labelled "answers arrived meanwhile - slow, not
   * unreachable" when its deadline expired seconds after the radio went down. The epoch, not a clock,
   * draws that line: a narrow link answering every 6-10 s stays slow. ONE predicate, used by the
   * in-flight timer and by the deadline verdict.
   */
  private answeredSince(startedAt: number): boolean {
    return this.lastAnswerAt > startedAt && this.lastAnswerEpoch === this.linkEpoch;
  }

  /** Records that the link delivered an answer now, in the current epoch. */
  private noteAnswer(): void {
    this.lastAnswerAt = Date.now();
    this.lastAnswerEpoch = this.linkEpoch;
  }

  /**
   * Starts counting a request that left the device. Every REST call goes through here (via
   * `trackedFetch`), so the store sees the whole population rather than the calls that happen to
   * be interesting. Settle the returned handle exactly once.
   */
  trackRequest(opts: TrackRequestOptions = {}): TrackedRequest {
    this.ensureGlobalListeners();
    const id = this.nextRequestId++;
    const startedAt = Date.now();
    // A TRANSFER (a body big enough that its time is mostly upload) is not a probe of the link: it
    // is unanswered for as long as the bytes take to leave, which is the bandwidth, not the latency.
    // It is still counted for reachability and stalls; it just never arms the in-flight hint.
    // Re-armed after a late fire: the busy spell is forgiven ONCE, but a request that is still
    // unanswered a full threshold later is measured again, so a really stalled one still raises it.
    const arm = (): void => {
      const armedAt = Date.now();
      this.inFlight.set(
        id,
        setTimeout(() => {
          if (!this.inFlight.has(id) || opts.transfer) return;
          const lagMs = Date.now() - armedAt - SLOW_IN_FLIGHT_MS;
          if (lagMs > LOOP_LAG_TOLERANCE_MS) {
            console.debug(
              `[CONNECTIVITY] in-flight timer ran ${Math.round(lagMs)} ms late - this device was busy, not the link; re-armed`
            );
            arm();
            return;
          }
          // Something else was answered since this one left: the link works, this route is just slow
          // server-side. Looked at again a threshold later, so a link that then goes quiet is caught.
          if (this.answeredSince(startedAt)) {
            arm();
            return;
          }
          this.inFlightSlow = true;
          this.recomputeSlow();
        }, SLOW_IN_FLIGHT_MS)
      );
    };
    arm();
    const settle = (): void => {
      const timer = this.inFlight.get(id);
      if (timer === undefined) return;
      clearTimeout(timer);
      this.inFlight.delete(id);
      // Nothing is left waiting past the threshold once the last slow request has settled.
      if (this.inFlight.size === 0) this.inFlightSlow = false;
    };
    return {
      answered: (measured = true, stack) => {
        if (!this.inFlight.has(id)) return;
        settle();
        this.consecutiveStalls = 0;
        this.noteAnswer();
        this.notifyServerReachable(stack);
        if (measured) this.observeLatency(Date.now() - startedAt);
        this.recomputeSlow();
      },
      unproven: (what) => {
        if (!this.inFlight.has(id)) return;
        settle();
        this.consecutiveStalls = 0;
        this.noteAnswer();
        console.debug(`[CONNECTIVITY] ${what} - not proven to be the API, reachability unchanged`);
        this.recomputeSlow();
      },
      suspended: () => {
        if (!this.inFlight.has(id)) return;
        settle();
        this.recomputeSlow();
      },
      failed: (error) => {
        if (!this.inFlight.has(id)) return;
        settle();
        if (error instanceof RequestDeadlineError && this.answeredSince(startedAt)) {
          // SLOW IS NOT GONE. Something else was answered while this request waited, so the link
          // delivers: this one is queued behind other transfers on a narrow link, or its route is
          // slow server-side. Counting it is how a 250 kbps link was declared "Hors connexion" while
          // answers were still arriving (production 1.6.10, 2026-11-11): two deadlines in a row, each
          // with answers in between, reached `STALLS_BEFORE_UNREACHABLE`. The same test as the
          // in-flight hint above; the count is left where it is (an answer already reset it).
          console.warn(
            `[CONNECTIVITY] ${error.message} (answers arrived meanwhile - slow, not unreachable)`
          );
        } else if (error instanceof RequestDeadlineError) {
          // The count leads to ONE verdict, and once that verdict holds a stall is not a step
          // towards it: counting on read "3/2", "4/2" (2026-10-31). Said as what it is.
          if (!this.serverReachable) {
            // ONE LINE PER SPELL: the verdict is a single transition, so the first deadline after it
            // says what the evidence was and the rest are counted, then reported on the line that
            // closes the spell ("server reachable again"). A latch on durable state, never a timer.
            if (this.spellLatch.changed('already-unreachable', String(this.unreachableSpell))) {
              console.warn(`[CONNECTIVITY] ${error.message} (server already unreachable)`);
            } else {
              this.deadlinesWhileUnreachable++;
            }
          } else {
            this.consecutiveStalls++;
            console.warn(
              `[CONNECTIVITY] ${error.message} (stall ${this.consecutiveStalls}/${STALLS_BEFORE_UNREACHABLE})`
            );
            if (this.consecutiveStalls >= STALLS_BEFORE_UNREACHABLE) {
              this.notifyServerUnreachable(
                `${STALLS_BEFORE_UNREACHABLE} request deadlines in a row`
              );
            }
          }
        } else if (error instanceof TransportFailureError) {
          this.notifyServerUnreachable(transportFailureEvidence(error), error.networkStack);
        }
        this.recomputeSlow();
      },
    };
  }

  /** Folds one answer's time-to-head into the window and re-reads the floor. */
  private observeLatency(ms: number): void {
    this.recent.push(ms);
    if (this.recent.length > LATENCY_WINDOW) this.recent.shift();
    this.latencyMs = Math.min(...this.recent);
    if (this.recent.length >= MIN_SAMPLES && this.latencyMs >= SLOW_ENTER_MS)
      this.latencySlow = true;
    else if (this.latencyMs <= SLOW_EXIT_MS) this.latencySlow = false;
  }

  /** Derives `slow` from its two readings; logged only on a change so a flapping link stays one line each way. */
  private recomputeSlow(): void {
    const next = !this.isOffline && (this.latencySlow || this.inFlightSlow);
    if (next === this.slow) return;
    this.slow = next;
    console.log(
      next
        ? `[CONNECTIVITY] slow link (latency floor ${Math.round(this.latencyMs)} ms, ${this.inFlight.size} request(s) in flight)`
        : `[CONNECTIVITY] link no longer slow (latency floor ${Math.round(this.latencyMs)} ms)`
    );
  }

  /**
   * Subscribes to connectivity being regained. Returns an unsubscribe function.
   * A reconnect is emitted once per episode and only on PROOF: the first answered request after an
   * unreachable spell, or after an `online` hint (which alone emits nothing and owes the reconnect
   * until an answer). Listeners must be idempotent and cheap to re-enter: a flapping link fires this repeatedly.
   */
  onReconnect(listener: ReconnectListener): () => void {
    this.ensureGlobalListeners();
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Runs every reconnect listener, isolating failures so one bad listener cannot starve the rest. */
  private emitReconnect(): void {
    this.reconnects += 1;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (e) {
        console.warn('[CONNECTIVITY] reconnect listener failed:', e);
      }
    }
  }

  /** Test seam: restores the initial state and drops every listener. */
  reset(): void {
    this.isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
    this.serverReachable = true;
    this.reconnectOwed = false;
    this.listeners.clear();
    this.probe = null;
    this.probing = false;
    this.probeOwedOnScreen = false;
    this.probePausesOffScreen = false;
    for (const timer of this.inFlight.values()) clearTimeout(timer);
    this.inFlight.clear();
    this.slow = false;
    this.latencyMs = 0;
    this.recent = [];
    this.lastAnswerAt = 0;
    this.linkEpoch = 0;
    this.lastAnswerEpoch = 0;
    this.latencySlow = false;
    this.inFlightSlow = false;
    this.consecutiveStalls = 0;
    this.unreachableSpell = 0;
    this.deadlinesWhileUnreachable = 0;
    this.unreachableStack = null;
    this.answersFromOtherStack = 0;
    this.spentRunSaidThisSpell = false;
    this.spellLatch.reset();
  }
}

/** Singleton connectivity state. Read `connectivity.isOffline` in components. */
export const connectivity = new ConnectivityStore();
