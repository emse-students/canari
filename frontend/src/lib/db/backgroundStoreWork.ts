/**
 * BACKGROUND WORK ON A STORE IS WAITED FOR BY ITS CLOSE, AND NONE STARTS ONCE IT BEGAN.
 *
 * A fire-and-forget read on a store (the settle a loaded page starts, `settleLoadedRows`) used to
 * outlive `close()`: scroll back, sign out inside the read window, and it ran on a closing
 * connection and logged `[PENDING] ... could not be read` with nothing upstream broken. The work is
 * registered against the store it uses and `close()` first marks the store CLOSING (new work is
 * refused, so it is not started), then awaits what is tracked. The order is durable state, no timer
 * and no snapshot window. Keyed by the store object, so neither `IStorage` nor a mock changes.
 */
const inFlight = new WeakMap<object, Set<Promise<unknown>>>();
const closing = new WeakSet<object>();

/**
 * Starts `start()` and registers its promise (which must not reject) against `store` until it
 * settles. Once {@link markStoreClosing} ran, `start` is NOT called: said once at info, `undefined`.
 */
export function trackStoreWork<T>(store: object, start: () => Promise<T>): Promise<T> | undefined {
  if (closing.has(store)) {
    console.info('[STORE] settle skipped: store closing');
    return undefined;
  }
  let set = inFlight.get(store);
  if (!set) inFlight.set(store, (set = new Set()));
  const tracked = set;
  const work = start();
  tracked.add(work);
  const forget = () => {
    tracked.delete(work);
  };
  work.then(forget, forget);
  return work;
}

/** Refuses new tracked work on `store` until {@link markStoreOpen}. Called first by `close()`. */
export function markStoreClosing(store: object): void {
  closing.add(store);
}

/** The store was (re)opened: tracked work may start again. */
export function markStoreOpen(store: object): void {
  closing.delete(store);
}

/** Resolves once every piece of work registered against `store` has settled (rejections ignored). */
export async function drainStoreWork(store: object): Promise<void> {
  const set = inFlight.get(store);
  if (!set || set.size === 0) return;
  console.debug(`[STORE] close waits for ${set.size} background read(s) to settle`);
  await Promise.allSettled(set);
}
