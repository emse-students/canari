/**
 * WORK THE OS CUT, TOLD APART FROM A SERVER THAT FAILED (backlog, 1.6.8 logs 2026-11-09, 1.8.4).
 *
 * About 5 s after `App in background - connection paused`, requests still in flight are cut by the
 * suspension and fail in transport. Each was then reported as if the server had been the problem -
 * `[CONNECTIVITY] server unreachable` (33), `[PENDING] ... UNDRAINED` (28), `[SYNC] user group list
 * got no answer` (40), `[ROSTER] batch ... Failed to fetch` (12), `[KP] Publication failed` (6), in one
 * log. Nothing failed: the app was asleep.
 *
 * WHAT IS CAPTURED, AND WHERE. A request notes a {@link SuspensionStamp} when it STARTS: the epoch
 * (the number of foreground -> background edges so far) and whether the app was then off screen. It is
 * EXPOSED to a suspension when an edge passed since (it straddled one) or when it started off screen
 * (a push wake, a background task: the OS may stop it at any moment).
 *
 * WHEN A FAILURE IS THE SUSPENSION'S. A transport failure ({@link TransportFailureError}) or a deadline
 * expiry ({@link RequestDeadlineError}) of an EXPOSED request is the suspension's while NO successful
 * answer has arrived since the last screen edge. That is durable state, never a clock: the first answer
 * after the return proves the link and ends the window, and the next edge opens a new one. The ERROR
 * ITSELF is marked ({@link isSuspendedFailure}; a `WeakSet`, so its class - `UploadNetworkError`,
 * `DeliveryUnreachableError`, whatever extends the transport failure - is untouched and every retry,
 * hold and queue that asks `isTransportFailure` behaves as before). A wrapper that carries it as its
 * `cause` is seen as suspended too. A suspended failure never feeds the connectivity store, and each
 * catch site reads the mark, never a message.
 *
 * WHERE IT IS CLASSIFIED. At the two throw points every request passes through: `trackRequestOutcome`
 * (every `trackedFetch`, the delivery POST, the upload transport) and {@link guardFetchAcrossSuspension}
 * (the delivery API's own `fetch`, which carries the raw routes: the user group list, the roster, the
 * history batch, the pending pull, key packages).
 *
 * THE LIMITS, STATED. (1) A request that is exposed and fails after the return but before any
 * answer is still read as the suspension's: if the outage is real, the first request that starts
 * after the return and is not exposed says so (its failure keeps its verdict), and the first answer
 * ends the window. (2) A body read cut mid-stream (`BodyInterruptedError`) is not classified here.
 * (3) The suspension is the page's: the native push service has its own lines.
 *
 * THE SUMMARY. The first cut of a suspension is one INFO line; the others are counted, and the count is
 * said ONCE at the first stable point - the first answer after the return, or the next edge if none
 * comes - so a cut landing after the return is counted into the suspension it belongs to. A suspension
 * that cut at most one request adds nothing more.
 */
import { onAppScreenChange, isAppOnScreen } from './appForeground';
import { RequestDeadlineError } from './requestDeadline';
import { TransportFailureError, typeBareFetchRejection } from './transportFailure';
import { responseOrigin } from './apiJson';

/** What a request noted when it started. */
export interface SuspensionStamp {
  /** Foreground -> background edges so far. */
  readonly epoch: number;
  /** The app was off screen when the request started. */
  readonly offScreen: boolean;
}

let epoch = 0;
let onScreen = true;
let installed = false;
/** True once a successful answer arrived since the last screen edge (or when none has happened yet). */
let answeredSinceEdge = true;
/** Requests cut by the current suspension, for the one summary line. */
let cutsThisSuspension = 0;
let summarySaid = false;
/** The failures that are the suspension's. Marked on the ORIGINAL error: its class stays its own. */
const suspendedFailures = new WeakSet<object>();

/** Says the summary once, when more than one request was cut. */
function sayDeferredSummary(): void {
  if (summarySaid || cutsThisSuspension <= 1) return;
  summarySaid = true;
  console.info(
    `[SUSPENSION] ${cutsThisSuspension} request(s) were cut across this suspension - not a server failure`
  );
}

/** Registers the edge listener on first use, reading the screen state as it stands. */
function install(): void {
  if (installed) return;
  installed = true;
  onScreen = isAppOnScreen();
  // Born off screen (a push wake): nothing has answered yet in this window.
  answeredSinceEdge = onScreen;
  onAppScreenChange((nowOnScreen) => {
    // The return does NOT close the suspension (a straggler may still be cut before the first answer);
    // only the NEXT departure does, if no answer came.
    if (!nowOnScreen) sayDeferredSummary();
    onScreen = nowOnScreen;
    answeredSinceEdge = false;
    if (!nowOnScreen) {
      epoch++;
      cutsThisSuspension = 0;
      summarySaid = false;
    }
  });
}

/** The number of times the app left the screen since this page loaded. */
export function currentSuspensionEpoch(): number {
  install();
  return epoch;
}

/**
 * True from a screen edge until the first answer from our gateway after it: the RESUME WINDOW, in
 * which no response head has yet proven the link alive since the pause. A pooled socket the OS killed
 * during the pause is only possible here.
 */
export function isLinkUnprovenSinceEdge(): boolean {
  install();
  return !answeredSinceEdge;
}

/** What a request notes at its start. */
export function suspensionStamp(): SuspensionStamp {
  install();
  return { epoch, offScreen: !onScreen };
}

/** A successful answer arrived: the link is proven, the window of the last edge is over. */
export function noteAnswerAfterEdge(): void {
  install();
  if (answeredSinceEdge) return;
  answeredSinceEdge = true;
  sayDeferredSummary();
}

/** True when `error`, or an error it carries as its `cause`, is work the suspension cut. */
export function isSuspendedFailure(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && typeof current === 'object'; depth++) {
    if (suspendedFailures.has(current)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Marks `failure` as the suspension's when the request that raised it was exposed (see the file header)
 * and nothing has answered since the last edge. Returns whether it was marked. Only a transport failure
 * or a deadline expiry is ever marked; anything else (an abort, a programming error) is left alone.
 * Never throws.
 */
export function markIfSuspended(stamp: SuspensionStamp, failure: unknown): boolean {
  if (!(failure instanceof TransportFailureError || failure instanceof RequestDeadlineError)) {
    return false;
  }
  return markExposedFailure(stamp, failure);
}

/**
 * Marks a DEADLINE EXPIRY that is not a {@link RequestDeadlineError} (the key package round's own typed
 * deadline error, which must keep its class: a caller reads it as "unanswered", never as a transport
 * failure). The caller guarantees `failure` is a deadline expiry; the rule is the same as
 * {@link markIfSuspended}'s. Never throws.
 */
export function markDeadlineIfSuspended(stamp: SuspensionStamp, failure: Error): boolean {
  return markExposedFailure(stamp, failure);
}

/** The shared rule: an exposed request, no answer since the last edge. */
function markExposedFailure(stamp: SuspensionStamp, failure: object): boolean {
  if (suspendedFailures.has(failure)) return true;
  install();
  const exposed = stamp.epoch !== epoch || stamp.offScreen;
  // WHILE THE APP IS STILL OFF SCREEN an exposed request is the suspension's whoever else was
  // answered: the OS freezes sockets one by one, and an answer to ANOTHER request proves the link, not
  // that this one was not parked (1.9.2 log, 2026-12-09: five GETs sent on screen, the app left, each
  // expired at 20 s "slow, not unreachable" and was retried into the same freeze; every answer then
  // arrived in one burst at the return). Once back on screen the first answer ends the window as before.
  if (!exposed || (answeredSinceEdge && onScreen)) return false;
  suspendedFailures.add(failure);
  cutsThisSuspension++;
  if (cutsThisSuspension === 1) {
    console.info(
      `[SUSPENSION] a request was cut by the app's suspension (edge ${epoch}) - not a server failure; the others of this suspension are counted`
    );
  }
  return true;
}

/**
 * `fetch` with every transport failure classified as above, and every answer from our API noted as the
 * proof that ends the window. For the routes that read a raw `fetch` (the delivery API), where
 * `trackRequestOutcome` is not in the path.
 */
export function guardFetchAcrossSuspension<F extends typeof fetch>(fetchImpl: F): F {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const stamp = suspensionStamp();
    try {
      const res = await fetchImpl(input, init);
      if (responseOrigin(res) === 'gateway') noteAnswerAfterEdge();
      return res;
    } catch (raw) {
      // TYPED AT THE THROW: a bare `TypeError` from a fetch no conforming wrapper covers is the
      // transport failure it says, and only a typed failure can be marked as the suspension's.
      const e = typeBareFetchRejection(raw, input, init);
      markIfSuspended(stamp, e);
      throw e;
    }
  }) as F;
}
