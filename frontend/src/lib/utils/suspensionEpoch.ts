/**
 * WORK THE OS CUT, TOLD APART FROM A SERVER THAT FAILED (backlog, 1.6.8 logs 2026-11-09, 1.8.4).
 *
 * About 5 s after `App in background - connection paused`, requests still in flight are cut by the
 * suspension and fail in transport. Each was then reported as if the server had been the problem -
 * `[CONNECTIVITY] server unreachable` (33), `[PENDING] ... UNDRAINED` (28), `[SYNC] user group list
 * got no answer` (40), `[ROSTER] batch ... Failed to fetch` (12), `[KP] Publication failed` (6), in one
 * log. Nothing failed: the app was asleep.
 *
 * THE FACT IS CAPTURED WHERE IT IS KNOWN. The suspension epoch counts the foreground -> background
 * edges of this page. A request notes the epoch when it STARTS; a transport failure that arrives
 * with a different epoch STRADDLED an edge, and `trackRequestOutcome` throws it as a
 * {@link SuspendedRequestError} - still a {@link TransportFailureError} (it is still "no answer", so
 * every retry, hold and queue that reads {@link isTransportFailure} behaves as before), but one that
 * never feeds the connectivity store and that each catch site reads by TYPE ({@link isSuspendedFailure}),
 * never by its message.
 *
 * WHAT IT MUST NOT HIDE. Only a request that was in flight across the edge is covered. A request
 * started after the return, or entirely before the edge and failed before it, keeps its verdict: a
 * real outage that merely overlaps a pause is told by the first request that starts after the return.
 *
 * A RETURN WITH NOTHING CUT SAYS NOTHING. The first cut of a suspension is one INFO line; the others
 * are counted, and the count is said once at the return to the screen.
 */
import { onAppScreenChange } from './appForeground';
import { RequestDeadlineError } from './requestDeadline';
import { TransportFailureError } from './transportFailure';

let epoch = 0;
let installed = false;
/** Requests cut by the current suspension, for the one summary line at the return. */
let cutsThisSuspension = 0;
/** Deadline expiries that straddled an edge: marked, since their type is not ours to change. */
const suspendedDeadlines = new WeakSet<RequestDeadlineError>();

/** Registers the edge listener on first use: a request cannot start before the first read. */
function install(): void {
  if (installed) return;
  installed = true;
  onAppScreenChange((onScreen) => {
    if (!onScreen) {
      epoch++;
      cutsThisSuspension = 0;
      return;
    }
    if (cutsThisSuspension > 1) {
      console.info(
        `[SUSPENSION] ${cutsThisSuspension} request(s) were cut while the app was away - not a server failure`
      );
    }
  });
}

/** The number of times the app left the screen since this page loaded. Read at a request's start. */
export function currentSuspensionEpoch(): number {
  install();
  return epoch;
}

/**
 * A request cut by the OS suspension: it started before the app left the screen and failed after.
 * A {@link TransportFailureError} on purpose - it is still the absence of an answer.
 */
export class SuspendedRequestError extends TransportFailureError {
  constructor(readonly original: TransportFailureError) {
    super(original.cause, original.message, original.networkStack);
    this.name = 'SuspendedRequestError';
  }
}

/** True when `error` is work the suspension cut. Read by type (or the mark), never by a sentence. */
export function isSuspendedFailure(error: unknown): boolean {
  return (
    error instanceof SuspendedRequestError ||
    (error instanceof RequestDeadlineError && suspendedDeadlines.has(error))
  );
}

/**
 * Classifies a failure of a request that started in `startedEpoch`. Returns the failure to throw
 * (a {@link SuspendedRequestError} for a transport failure, the deadline error itself, marked, for an
 * expiry) when an edge passed meanwhile, or `null` when the failure keeps its ordinary verdict.
 * Never throws.
 */
export function failureAcrossSuspension(startedEpoch: number, failure: unknown): unknown | null {
  if (epoch === startedEpoch) return null;
  let suspended: unknown;
  if (failure instanceof RequestDeadlineError) {
    suspendedDeadlines.add(failure);
    suspended = failure;
  } else if (failure instanceof TransportFailureError) {
    suspended =
      failure instanceof SuspendedRequestError ? failure : new SuspendedRequestError(failure);
  } else {
    return null;
  }
  cutsThisSuspension++;
  if (cutsThisSuspension === 1) {
    console.info(
      `[SUSPENSION] a request was cut by the app's suspension (edge ${epoch}) - not a server failure; the others of this suspension are counted`
    );
  }
  return suspended;
}
