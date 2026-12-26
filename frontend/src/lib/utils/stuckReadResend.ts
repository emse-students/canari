/**
 * A GET that sits on a dead pooled connection is re-sent as soon as the link proves it is alive.
 *
 * WHY IT EXISTS (read on a phone, 1.12.3). After the app was backgrounded, the WebView kept pooled
 * sockets the OS had already killed. A GET written to one gets NO response and no error: it waited
 * its whole 20 s read deadline while other requests (on fresh sockets) answered in tens of
 * milliseconds. The retry that `apiFetch` makes after the deadline answered at once.
 *
 * THE PROOF, NOT A TIMER. "A request SENT AFTER this idempotent read, to the same origin, has
 * already got its response head" proves the link and the server deliver, so a read still headless
 * after that is stuck on its own connection, not slow on the wire. It is aborted and sent again ONCE,
 * on whatever connection the engine picks now. The only time involved is a floor
 * ({@link STUCK_MIN_WAIT_MS}) under which a read is never judged, so a read that merely lost a race
 * to a faster route is left alone; it is not what decides.
 *
 * WHAT IT NEVER DOES. A POST, PUT or DELETE is never re-sent (only GET and HEAD are idempotent: the
 * first attempt may have reached the server). A lone slow read on an idle link has no later answer to
 * be compared with, so it keeps its full deadline. A re-sent read is not re-sent again: its second
 * failure is the ordinary deadline and the ordinary `apiFetch` retry.
 *
 * WHAT THE WEBVIEW ALLOWS. JavaScript has no handle on the engine's socket pool (no "close idle
 * sockets" call in `fetch`, in Android's WebView or in WKWebView), so avoiding the pooled sockets of
 * before a pause is not possible from here; detecting a dead one by proof is.
 */

/** Minimum age of a read before an answer to a later request can condemn it (see header). */
export const STUCK_MIN_WAIT_MS = 2_000;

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
      const waited = this.now() - p.startedAt;
      if (waited < STUCK_MIN_WAIT_MS) continue;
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
