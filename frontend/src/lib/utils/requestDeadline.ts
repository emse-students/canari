/**
 * The deadline every REST call lives under, and the typed failure its expiry raises.
 *
 * WHY IT EXISTS (offline-and-weak-network, WP-OFF-5). Nothing in the app had a deadline: a request
 * on a dead-but-not-refused link held one of the browser's six connections and the uplink for as
 * long as the engine tolerates, a spinner of unknown length, and the outbox flush awaited its
 * entries one by one so a single stalled POST froze every message queued behind it.
 *
 * A DEADLINE EXPIRY IS A TRANSPORT FAILURE, NEVER AN ANSWER. Nothing came back, so nothing was
 * decided: it never reaches a status check and therefore can never be read as a 401/403 that logs a
 * user out. It is classified AT THE THROW, as {@link RequestDeadlineError}, and `isTransportFailure`
 * recognises it by type - no caller reads a sentence.
 *
 * WHAT THE DEADLINE BOUNDS. The wait for the RESPONSE HEAD, and for a READ the SILENCE of its body
 * ({@link guardBodySilence}). A transfer is honest at any size and any speed, so no total time bounds
 * it; but a body that stops arriving after its head holds a connection for ever, and so does the
 * queue behind it. The body guard is the silence timer of `mls-client/progressDeadline.ts`, applied
 * to the stream the caller will read, because `apiFetch` hands the caller a live `Response` rather
 * than a parsed body.
 */

import { loggedRequestPath } from './requestPath';

/** What kind of call a request is, which is what picks its deadline. */
export type RequestClass = 'read' | 'write' | 'probe';

/**
 * Per-class head deadline, with the reason for each number.
 *
 * - `read` 20 s. A GET answers in tens of milliseconds on a good link and ~1 s on the measured
 *   2G-like profile (800 ms RTT: a cold TLS connection alone is 3 round trips, ~2.4 s). 20 s is
 *   eight times that, so a read that has not started answering by then is not slow, it is gone.
 * - `write` 30 s base. A write may do server work (a row, a notification fan-out) before it answers,
 *   so it gets half as much again - plus the time its own body needs to LEAVE, see {@link
 *   MIN_UPLINK_BYTES_PER_S}, because the head cannot come back before the body has gone.
 * - `probe` 6 s. A reachability probe asks one cheap question; a longer wait is not information.
 */
export const DEADLINE_MS: Record<RequestClass, number> = {
  read: 20_000,
  write: 30_000,
  probe: 6_000,
};

/**
 * The uplink a body is assumed to have AT LEAST, which turns a fixed deadline into one that scales
 * with what is being sent. 4 kB/s is below the 2G-like profile measured on this page (50 kbit/s =
 * 6.25 kB/s), so a body that crosses a link even that bad is never abandoned for being big: a 1 MiB
 * upload (the edge's cap) gets ~4.5 minutes, a chat message gets its 30 s.
 */
export const MIN_UPLINK_BYTES_PER_S = 4_096;

/**
 * A request abandoned because its response head did not arrive within its deadline.
 *
 * Typed rather than message-matched: it is the one failure that says "the link is alive enough to
 * accept a socket and dead enough to answer nothing", and only the place that armed the deadline
 * knows that. `bodyBytes` and `deadlineMs` travel with it so a log line can separate a deadline that
 * was too tight for a big upload from a server that never answered.
 */
export class RequestDeadlineError extends Error {
  constructor(
    readonly requestClass: RequestClass,
    readonly deadlineMs: number,
    readonly method: string,
    readonly path: string,
    readonly bodyBytes: number
  ) {
    super(
      `${method} ${path} had no response after ${deadlineMs} ms (${requestClass}, ${bodyBytes} body byte(s))`
    );
    this.name = 'RequestDeadlineError';
  }
}

/**
 * The longest silence a READ body may have once its head is in. It bounds silence, never transfer:
 * every chunk buys another full window, so a big answer on a bad link is never cut for its size.
 * Armed only while the consumer is waiting for a chunk, so a slow consumer is not charged for it.
 *
 * WHAT 30 s MEANS. Longer than the 20 s head deadline plus a margin, and never reached by a bounded
 * server page (a page is assembled before its head is sent, so a quiet stretch inside a body is a
 * dead socket, not work). A choice, not a measurement. IF IT IS WRONG a read is cut: a transport
 * failure ({@link BodyStalledError}), no retry (the `apiFetch` single retry covers the head only),
 * and it does NOT count toward `STALLS_BEFORE_UNREACHABLE` (the connectivity store has already
 * recorded the answer). Intended: the caller refreshes or retries by its own rules, as for any
 * transport failure.
 */
export const BODY_STALL_MS = 30_000;

/**
 * A read whose response head arrived and whose body then went silent for {@link BODY_STALL_MS}. A
 * {@link RequestDeadlineError} (so it is a transport failure, never an answer), typed apart so a log
 * line separates a server that never answered from one that stopped half way.
 */
export class BodyStalledError extends RequestDeadlineError {
  constructor(
    requestClass: RequestClass,
    stallMs: number,
    method: string,
    path: string,
    readonly bytesReceived: number
  ) {
    super(requestClass, stallMs, method, path, 0);
    this.name = 'BodyStalledError';
    this.message = `${method} ${path} body silent for ${stallMs} ms after ${bytesReceived} byte(s) (${requestClass})`;
  }
}

/**
 * The same response with a body that errors with {@link BodyStalledError} after `stallMs` of silence.
 * A response with no body (204, 304) is returned as is. `url`, `redirected` and `type` are carried
 * over because a constructed `Response` has none of them.
 *
 * `signal` is the CALLER's: aborting it after the head still reaches the body (the request's own
 * controller is released with the head), cancels the source and errors the body with the caller's
 * reason - an abandoned read, never reported as a stall. A consumer that cancels the body releases
 * the source the same way and gets no error line.
 */
function guardBodySilence(
  res: Response,
  stallMs: number,
  describe: { requestClass: RequestClass; method: string; path: string },
  signal?: AbortSignal | null
): Response {
  const source = res.body;
  if (!source) return res;
  const reader = source.getReader();
  const label = `[REQUEST] ${describe.method} ${describe.path}`;
  let received = 0;
  let finished = false;
  let abandon: (() => void) | undefined;
  const release = (why: string, reason?: unknown): void => {
    // Not awaited: a source that never settles its cancel must not hang the consumer.
    reader
      .cancel(reason)
      .catch((e: unknown) => console.debug(`${label} cancel (${why}) failed:`, e));
  };
  const finish = (): void => {
    finished = true;
    if (abandon) signal?.removeEventListener('abort', abandon);
  };
  const guarded = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        if (!signal) return;
        abandon = () => {
          if (finished) return;
          finish();
          console.debug(`${label} body abandoned by the caller after ${received} byte(s)`);
          controller.error(signal.reason);
          release('caller abort', signal.reason);
        };
        if (signal.aborted) abandon();
        else signal.addEventListener('abort', abandon, { once: true });
      },
      async pull(controller) {
        if (finished) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const silence = new Promise<'stalled'>((resolve) => {
          timer = setTimeout(() => resolve('stalled'), stallMs);
        });
        try {
          const next = await Promise.race([reader.read(), silence]);
          if (finished) return; // cancelled or aborted while waiting: nothing left to report
          if (next === 'stalled') {
            finish();
            console.warn(
              `${label} body silent for ${stallMs} ms after ${received} byte(s), abandoned`
            );
            controller.error(
              new BodyStalledError(
                describe.requestClass,
                stallMs,
                describe.method,
                describe.path,
                received
              )
            );
            release('stall');
            return;
          }
          if (next.done) {
            finish();
            controller.close();
          } else {
            received += next.value.byteLength;
            controller.enqueue(next.value);
          }
        } catch (e) {
          if (finished) return;
          finish();
          console.debug(`${label} body read failed:`, e);
          controller.error(e);
        } finally {
          clearTimeout(timer);
        }
      },
      cancel(reason) {
        finish();
        release('consumer cancel', reason);
      },
    },
    // Pull only when the consumer asks: the silence timer is for a consumer that is WAITING.
    { highWaterMark: 0 }
  );
  const wrapped = new Response(guarded, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
  for (const key of ['url', 'redirected', 'type'] as const)
    Object.defineProperty(wrapped, key, { value: res[key] });
  return wrapped;
}

/** Best-effort size of a request body, in bytes. Unknown shapes count as zero (the base deadline). */
export function bodyByteLength(body: BodyInit | null | undefined): number {
  if (body == null) return 0;
  if (typeof body === 'string') return body.length;
  if (body instanceof Blob) return body.size;
  if (body instanceof ArrayBuffer) return body.byteLength;
  if (ArrayBuffer.isView(body)) return body.byteLength;
  if (body instanceof FormData) {
    let total = 0;
    for (const value of body.values())
      total += typeof value === 'string' ? value.length : value.size;
    return total;
  }
  return 0;
}

/**
 * The head deadline for a call, in milliseconds. `override` wins (a caller that knows better, e.g.
 * a route that legitimately computes for a while); otherwise the class and the body size decide.
 */
export function deadlineFor(
  requestClass: RequestClass,
  bodyBytes: number,
  override?: number
): number {
  if (override !== undefined) return override;
  return DEADLINE_MS[requestClass] + Math.ceil((bodyBytes / MIN_UPLINK_BYTES_PER_S) * 1000);
}

/** `read` for a side-effect-free method, `write` for the rest. */
export function classOfMethod(method: string): RequestClass {
  const upper = method.toUpperCase();
  return upper === 'GET' || upper === 'HEAD' ? 'read' : 'write';
}

/**
 * `fetch` under a head deadline. Resolves with the `Response` as soon as its head arrives; rejects
 * with {@link RequestDeadlineError} when `deadlineMs` passes first, and with whatever `fetch`
 * threw otherwise. A caller's own `signal` still cancels - and a cancellation is NOT a deadline.
 *
 * @param fetchImpl `globalThis.fetch` on web, `plugin-http`'s on Tauri.
 * @param deadlineMs `0` or less disables the deadline (a route the caller knows is long-lived).
 * @param handle receives `abort(reason)`, cutting this attempt with `reason` (see `stuckReadResend.ts`).
 */
export async function fetchUnderDeadline(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  requestClass: RequestClass,
  deadlineMs: number,
  handle?: { abort?: (reason: unknown) => void }
): Promise<Response> {
  if (deadlineMs <= 0) return fetchImpl(url, init);

  const ctrl = new AbortController();
  // Lets the stuck-read ledger cut THIS attempt for its own reason (a cut that is not a deadline and
  // not the caller's), without a second listener on the caller's possibly long-lived signal.
  if (handle) handle.abort = (reason) => ctrl.abort(reason);
  let expired = false;
  const caller = init.signal;
  const onCallerAbort = (): void => ctrl.abort(caller?.reason);
  if (caller) {
    if (caller.aborted) ctrl.abort(caller.reason);
    else caller.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timer = setTimeout(() => {
    expired = true;
    ctrl.abort();
  }, deadlineMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: ctrl.signal });
    // A READ's body is guarded by silence once the head is in; a write answers a short body and a
    // probe none that matters.
    if (requestClass !== 'read') return res;
    return guardBodySilence(
      res,
      BODY_STALL_MS,
      {
        requestClass,
        method: (init.method ?? 'GET').toUpperCase(),
        path: loggedRequestPath(url),
      },
      caller
    );
  } catch (e) {
    // The abort this function raised is indistinguishable from a caller's at the catch site, so
    // the classification is made HERE, where the reason is known, and travels as a type.
    if (expired) {
      // The path a log may name (requestPath.ts): this message reaches the log ring.
      const path = loggedRequestPath(url);
      throw new RequestDeadlineError(
        requestClass,
        deadlineMs,
        (init.method ?? 'GET').toUpperCase(),
        path,
        bodyByteLength(init.body)
      );
    }
    throw e;
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener('abort', onCallerAbort);
  }
}
