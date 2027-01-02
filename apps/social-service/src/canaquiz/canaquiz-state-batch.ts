/**
 * NEXT-BATCH coalescing of the reads of one key: callers that arrive while a load is running do not
 * start their own, they share ONE following load, which starts after the running one ends and so
 * after every one of them arrived.
 *
 * WHY: every transition of a live game makes every screen ask for its state at the same instant, and
 * each of those reads loaded the whole room (100 players and their answers, six queries): 600 queries
 * and 20,000 hydrated rows per transition at 100 players (measured 2027-01-02). The room's data is the
 * same for all of them, so one load answers them all.
 *
 * WHAT IT DOES NOT DO: it holds no result, so there is nothing to invalidate and nothing goes stale. A
 * caller never gets a load that began before its own request, so it reads its own writes and the
 * commit whose signal made it ask. No timer: the window is the running load itself, and a lone caller
 * starts at once. At most one load per key runs at a time.
 *
 * THE PRICE OF ONE LOAD AT A TIME: a load that NEVER SETTLES blocks every later reader of that key on
 * this replica. A load waiting for a pool connection fails after 10 s (`connectionTimeoutMillis`,
 * app.module.ts), but a statement that never answers has no bound: the service sets neither
 * `statement_timeout` nor `query_timeout`, so only the connection dying or a restart ends it. No timer
 * is added here: one would only hide the statement that hangs.
 */
export class NextBatch<T> {
  /** The load in flight per key, as a promise that settles (never rejects) when it ends. */
  private readonly running = new Map<string, Promise<void>>();
  /** The one load waiting for the running one; everyone who arrives meanwhile shares it. */
  private readonly queued = new Map<string, Promise<T>>();

  constructor(private readonly load: (key: string) => Promise<T>) {}

  /** The result of a load of `key` that starts at or after this call. A failed load fails its batch. */
  join(key: string): Promise<T> {
    const waiting = this.queued.get(key);
    if (waiting) return waiting;
    const current = this.running.get(key);
    if (!current) return this.run(key);
    const next = current.then(() => {
      this.queued.delete(key);
      return this.run(key);
    });
    this.queued.set(key, next);
    return next;
  }

  private run(key: string): Promise<T> {
    const loading = this.load(key);
    // The rejection belongs to the callers of `loading`; this chain only marks the end of the run.
    const ended: Promise<void> = loading
      .then(
        () => undefined,
        () => undefined
      )
      .then(() => {
        if (this.running.get(key) === ended) this.running.delete(key);
      });
    this.running.set(key, ended);
    return loading;
  }
}
