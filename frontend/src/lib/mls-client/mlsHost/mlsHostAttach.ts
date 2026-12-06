import { MlsHostConnection, MlsHostUnavailableError } from './mlsHostConnection';
import type { HostLocks, HostPort } from './mlsHostProtocol';

/** The slice of a `SharedWorker` an attempt needs: its port, and its load-failure event. */
export interface MlsHostWorkerHandle {
  port: HostPort;
  addEventListener(type: 'error', listener: (event: Event) => void): void;
}

/** What attaching reaches in the browser; injected by tests. */
export interface MlsHostAttachDeps {
  /** Unique per document (never copied by a duplicated tab): names the attempts' tab locks. */
  tabId: string;
  /** The build this tab runs: SvelteKit's `version`, the worker's compiled build is compared to it. */
  build: string;
  accountKey: string;
  /** `new SharedWorker(url, { name })` for this account: the live instance, or a fresh one. */
  createWorker: (accountKey: string) => MlsHostWorkerHandle;
  locks: HostLocks;
  log: (line: string) => void;
}

/** The page events a tab attaches again on (`MlsHostAttachment.installTriggers`). */
export interface AttachTriggerTargets {
  document: Pick<Document, 'addEventListener' | 'visibilityState'>;
  window: Pick<Window, 'addEventListener'>;
}

/** One attempt: its connection, and the gestures that asked for it. */
interface Attempt {
  n: number;
  connection: MlsHostConnection;
  waiters: Array<{
    resolve: (connection: MlsHostConnection) => void;
    reject: (error: unknown) => void;
  }>;
}

/**
 * A tab's attachment to the browser-wide MLS worker, made safe against a worker that dies BEFORE
 * its welcome - the gate of slice 3 (docs/wiki/frontend/mls-shared-worker.md, "A worker that dies
 * BEFORE its welcome").
 *
 * Before the welcome the tab cannot tell "not started yet" from "died before taking anything", so
 * that death is never waited for and no timer guesses it. Instead attaching is IDEMPOTENT and
 * driven by the tab's own EVENTS: {@link attach} starts a fresh attempt (`new SharedWorker` reaches
 * the live instance or starts a new one, and a worker welcomes every port), which REPLACES any
 * attempt still pending and inherits its gestures - so at most one is ever in flight. Each attempt holds a tab lock of its own, so
 * attempts never wait for one another. What ends an attempt is a fact: a welcome, a refusal, the
 * worker script's load `error`, or a close. The boot does not wait on any of it (`startMlsHost`):
 * the page draws, and its gestures, visibility and connectivity are the events. A death proved
 * AFTER the welcome closes the view and waits for the next event too - re-attaching at once would
 * loop, without any member's act, on a worker that dies on every start.
 */
export class MlsHostAttachment {
  private current: MlsHostConnection | null = null;
  private readonly attempts = new Map<MlsHostConnection, Attempt>();
  private attemptCount = 0;
  private detached = false;
  private readonly triggers = new AbortController();

  constructor(private readonly deps: MlsHostAttachDeps) {}

  /** The open view, or `null` while none is welcomed. */
  connection(): MlsHostConnection | null {
    return this.current;
  }

  /**
   * Attaches if no view is open, on an event named by `why`, and resolves with the open view once
   * any attempt is welcomed. With a view open, resolves with it and starts nothing. Rejects when
   * THIS call's attempt is refused or its worker fails to load; another attempt still pending is
   * not waited for.
   */
  attach(why: string): Promise<MlsHostConnection> {
    if (this.current) return Promise.resolve(this.current);
    if (this.detached) {
      this.deps.log(`[MLS-HOST] attach (${why}) after detach: refused`);
      return Promise.reject(new MlsHostUnavailableError('closed'));
    }
    return new Promise<MlsHostConnection>((resolve, reject) => {
      this.startAttempt(why).waiters.push({ resolve, reject });
    });
  }

  /**
   * Attaches again on the tab's own events, never a timer: back to visible, back from the
   * back-forward cache, back online. Each is a no-op while a view is open, and all are removed by
   * {@link detach}. A gesture that needs the worker calls {@link attach} itself.
   */
  installTriggers(targets: AttachTriggerTargets): void {
    const signal = this.triggers.signal;
    const attach = (why: string) => {
      if (this.current || this.detached) return;
      this.attach(why).catch(() => {
        // Said: the next event tries again; a gesture has its own answer.
        // The attempt accused the cause already; this only names the event that asked.
        this.deps.log(`[MLS-HOST] attach on ${why} ended without a view`);
      });
    };
    targets.document.addEventListener(
      'visibilitychange',
      () => {
        if (targets.document.visibilityState === 'visible') attach('visible');
      },
      { signal }
    );
    targets.window.addEventListener('pageshow', () => attach('pageshow'), { signal });
    targets.window.addEventListener('online', () => attach('online'), { signal });
  }

  /** Leaves the worker for good: triggers removed, every attempt and the open view closed. */
  detach(): void {
    this.deps.log(`[MLS-HOST] tab ${this.deps.tabId} detaching`);
    this.detached = true;
    this.triggers.abort();
    for (const attempt of this.attempts.values()) {
      this.endAttempt(attempt, new MlsHostUnavailableError('closed'));
    }
    this.current?.close();
    this.current = null;
  }

  private startAttempt(why: string): Attempt {
    const inherited: Attempt['waiters'] = [];
    for (const pending of this.attempts.values()) {
      // `new SharedWorker` reaches the same live instance or a newer one: nothing is lost by
      // replacing it, and the pending ones (perhaps an instance that will never answer) are bounded.
      this.attempts.delete(pending.connection);
      pending.connection.close();
      inherited.push(...pending.waiters);
      pending.waiters = [];
    }
    const n = ++this.attemptCount;
    this.deps.log(
      `[MLS-HOST] tab ${this.deps.tabId} attempt ${n} (${why}), ${inherited.length} gesture(s) carried over`
    );
    const worker = this.deps.createWorker(this.deps.accountKey);
    const connection: MlsHostConnection = new MlsHostConnection({
      port: worker.port,
      locks: this.deps.locks,
      log: this.deps.log,
      // Its own tab lock: a pending attempt to a dead instance never blocks the next one.
      tabId: `${this.deps.tabId}:${n}`,
      build: this.deps.build,
      accountKey: this.deps.accountKey,
      onWorkerGone: () => this.workerGone(connection, n),
    });
    const attempt: Attempt = { n, connection, waiters: inherited };
    this.attempts.set(connection, attempt);
    // The script could not load (a deploy removed it, a network failure): a fact - this attempt
    // will never be welcomed, so it ends now rather than hold its lock and port for ever.
    worker.addEventListener('error', (event) => {
      if (!this.attempts.has(connection)) {
        this.deps.log(`[MLS-HOST] attempt ${n}: a load error arrived after the attempt ended`);
        return;
      }
      this.deps.log(
        `[MLS-HOST] ERROR attempt ${n}: the worker failed to load: ${String((event as ErrorEvent).message ?? event.type)}`
      );
      this.endAttempt(attempt, new MlsHostUnavailableError('worker-failed-to-load'));
    });
    connection.open().then(
      () => this.welcomed(attempt),
      (error: unknown) => {
        if (!this.attempts.has(connection)) return; // ended already, and said so there
        if (!(error instanceof MlsHostUnavailableError && error.reason === 'closed')) {
          this.deps.log(`[MLS-HOST] ERROR attempt ${n} refused: ${String(error)}`);
        }
        this.endAttempt(attempt, error);
      }
    );
    return attempt;
  }

  private welcomed(attempt: Attempt): void {
    if (!this.attempts.has(attempt.connection)) {
      this.deps.log(`[MLS-HOST] attempt ${attempt.n} welcomed after it ended: closed`);
      attempt.connection.close();
      return;
    }
    this.attempts.delete(attempt.connection);
    if (this.current || this.detached) {
      this.deps.log(`[MLS-HOST] attempt ${attempt.n} welcomed after another: closed`);
      attempt.connection.close();
      this.answer(attempt, this.current, new MlsHostUnavailableError('closed'));
      return;
    }
    this.current = attempt.connection;
    // At most one attempt is ever in flight (a new one replaces the pending ones), so this one
    // carries every gesture waiting.
    this.deps.log(`[MLS-HOST] attempt ${attempt.n} welcomed`);
    this.answer(attempt, attempt.connection, null);
  }

  /** Ends an attempt that will never be welcomed: closed, and its gestures told why. */
  private endAttempt(attempt: Attempt, error: unknown): void {
    if (!this.attempts.delete(attempt.connection)) return;
    attempt.connection.close();
    this.answer(attempt, this.current, error);
  }

  /**
   * The open view's worker is proved gone. The view is closed (its tab lock and port released) and
   * nothing is started: the next EVENT attaches, so a worker that dies on every start costs one
   * start per member's act, never a loop.
   */
  private workerGone(connection: MlsHostConnection, n: number): void {
    if (this.current !== connection) return;
    this.deps.log(`[MLS-HOST] the worker of attempt ${n} is gone: the next event attaches again`);
    this.current = null;
    connection.close();
  }

  /** Resolves an attempt's gestures with `connection`, or rejects them with `error`. */
  private answer(attempt: Attempt, connection: MlsHostConnection | null, error: unknown): void {
    const waiters = attempt.waiters;
    attempt.waiters = [];
    for (const waiter of waiters) {
      if (connection) waiter.resolve(connection);
      else waiter.reject(error);
    }
  }
}
