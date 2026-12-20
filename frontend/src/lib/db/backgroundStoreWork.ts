/**
 * BACKGROUND WORK ON A STORE IS WAITED FOR BY ITS CLOSE.
 *
 * A fire-and-forget read on a store (the settle a loaded page starts, `settleLoadedRows`) used to
 * outlive `close()`: scroll back, sign out inside the read window, and it ran on a closing
 * connection and logged `[PENDING] ... could not be read` with nothing upstream broken. The work is
 * registered against the store it uses and `close()` awaits it, so the order is durable and no timer
 * decides it. Keyed by the store object, so neither the `IStorage` interface nor a mock changes.
 */
const inFlight = new WeakMap<object, Set<Promise<unknown>>>();

/**
 * Registers `work` (which must not reject) against `store` until it settles.
 *
 * @returns `work`, for chaining.
 */
export function trackStoreWork<T>(store: object, work: Promise<T>): Promise<T> {
  let set = inFlight.get(store);
  if (!set) inFlight.set(store, (set = new Set()));
  const tracked = set;
  tracked.add(work);
  const forget = () => {
    tracked.delete(work);
  };
  work.then(forget, forget);
  return work;
}

/** Resolves once every piece of work registered against `store` has settled (rejections ignored). */
export async function drainStoreWork(store: object): Promise<void> {
  const set = inFlight.get(store);
  if (!set || set.size === 0) return;
  console.debug(`[STORE] close waits for ${set.size} background read(s) to settle`);
  await Promise.allSettled(set);
}
