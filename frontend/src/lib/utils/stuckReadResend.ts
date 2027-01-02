/**
 * A GET sent in the RESUME WINDOW that sits on a dead pooled connection is re-sent once the link
 * proves it is alive.
 *
 * WHY IT EXISTS (read on a phone, 1.12.3). After the app was backgrounded, the WebView kept pooled
 * sockets the OS had already killed. A GET written to one gets NO response and no error: it waited
 * its whole 20 s read deadline while other requests (on fresh sockets) answered in tens of
 * milliseconds. The retry that `apiFetch` makes after the deadline answered at once.
 *
 * THE PROOF, AND ITS WINDOW. A dead pooled socket can only exist for a request sent after a resume
 * and before the first response head that proves the link alive since the pause
 * (`isLinkUnprovenSinceEdge`, suspensionEpoch.ts). Only a read SENT IN THAT WINDOW is watched. It is
 * condemned when a request sent AFTER it, to the same origin, gets its response head: the link
 * delivers, so this read is stuck on its own socket. It is aborted and sent again ONCE. Outside the
 * window nothing is ever condemned, so a slow endpoint under normal load keeps its full deadline and
 * is never executed twice. Nothing here is a timer.
 *
 * WHAT IT COSTS IF WRONG. A heavy GET sent at the resume, ahead of faster requests that answer first,
 * is cut and replayed once: the server computes it twice, one time per resume. The log line
 * `[STUCK_READ] condemned` is the counter for that rate.
 *
 * WHAT IT NEVER DOES. A POST, PUT or DELETE is never re-sent (only GET and HEAD are idempotent: the
 * first attempt may have reached the server). Only callers that opt in are watched (`apiFetch`'s
 * first attempt with no explicit deadline, and the MLS delivery API's GETs through `boundedReads`,
 * claims excepted; never offline), so a logical request is re-sent at most once:
 * `apiFetch`'s own deadline retry is not watchable and is skipped after a re-send.
 *
 * WHAT THE WEBVIEW ALLOWS. JavaScript has no handle on the engine's socket pool (no "close idle
 * sockets" call in `fetch`, in Android's WebView or in WKWebView), so avoiding the pooled sockets of
 * before a pause is not possible from here; detecting a dead one by proof is.
 */

/** Why a first attempt was cut: typed at the abort, never read from a sentence. */
export class StuckReadResentError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly waitedMs: number
  ) {
    super(`${method} ${path} re-sent after ${waitedMs} ms: a later request answered first`);
    this.name = 'StuckReadResentError';
  }
}

interface PendingRead {
  origin: string;
  seq: number;
  startedAt: number;
  condemn: () => void;
}

/** Errors raised by a re-sent attempt: the logical request has used its one re-send. */
const resentFailures = new WeakSet<object>();

/** Marks `error` as the failure of an attempt that was itself a re-send. */
export function markResent(error: unknown): void {
  if (typeof error === 'object' && error !== null) resentFailures.add(error);
}

/** True when `error` ended a request that had already been re-sent (no further retry is owed). */
export function wasResent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && resentFailures.has(error);
}

/** Who is in flight, and which requests have already got their head, per origin. */
export class HeadLedger {
  private seq = 0;
  private readonly pending = new Map<number, PendingRead>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Numbers a request as it leaves; later numbers are "sent after". */
  begin(): number {
    return ++this.seq;
  }

  /** Registers a resendable read; `condemn` is called at most once, when it is proven stuck. */
  watch(origin: string, seq: number, condemn: () => void): () => void {
    this.pending.set(seq, { origin, seq, startedAt: this.now(), condemn });
    return () => {
      this.pending.delete(seq);
    };
  }

  /** A response head arrived for request `seq` on `origin`: condemn every older read still headless. */
  headArrived(origin: string, seq: number): void {
    for (const p of this.pending.values()) {
      if (p.origin !== origin || p.seq >= seq) continue;
      this.pending.delete(p.seq);
      p.condemn();
    }
  }
}

/** The origin a URL targets ('' when unparsable, which then never matches a real one). */
export function originOf(url: string): string {
  try {
    return new URL(url, 'http://relative.invalid').origin;
  } catch {
    return '';
  }
}

/** The page-wide ledger; tests build their own. */
export const headLedger = new HeadLedger();
