/**
 * "A DEVICE KEY CHANGE IS RUNNING IN THIS REALM", as a set of tokens a demotion can wait on.
 *
 * Another tab's "Take over" makes the changing leader give up its lead, and the demotion handler
 * (`useChatSession.svelte.ts`) reloads the page whatever it is doing. A reload in the middle of a
 * PIN change tears the move between the stores and the MLS step: the recovery finishes it, at the
 * cost of a recovery prompt the member never needed. So every path that moves the stores under a new
 * key takes a token for its whole duration (`performPinChange`, `moveSealedStoresOnly`,
 * `holdOtherRealmsForKeyChange`; nesting is safe, each call has its own token) and the handler waits
 * on {@link whenKeyChangesSettled} before it reloads.
 *
 * TERMINATION IS FROM THE DEPARTURE OF THE TOKENS, NEVER A CLOCK: a waiter snapshots the tokens active
 * when it begins to wait and resolves when exactly those have ended, so a change that starts later
 * cannot hold a reload that was already owed. Every token is released in a `finally`.
 */

let nextToken = 1;
const active = new Map<number, string>();
let waiters: Array<{ pending: Set<number>; wake: () => void }> = [];

/**
 * Takes a token for a key change named `op`; returns its idempotent release. Said at debug, both ways.
 */
export function beginKeyChange(op: string): () => void {
  const token = nextToken++;
  active.set(token, op);
  console.debug(`[DEVICEKEY_CHANGE] ${op} begins (token ${token}, ${active.size} active)`);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    active.delete(token);
    console.debug(`[DEVICEKEY_CHANGE] ${op} ends (token ${token}, ${active.size} active)`);
    const still: typeof waiters = [];
    for (const w of waiters) {
      w.pending.delete(token);
      if (w.pending.size === 0) w.wake();
      else still.push(w);
    }
    waiters = still;
  };
}

/** Runs `work` holding a key-change token, released however it ends. */
export async function withKeyChangeToken<T>(op: string, work: () => Promise<T>): Promise<T> {
  const end = beginKeyChange(op);
  try {
    return await work();
  } finally {
    end();
  }
}

/** Whether a key change is running in this realm right now. */
export function keyChangeRunning(): boolean {
  return active.size > 0;
}

/**
 * Resolves once every key change running NOW has ended (immediately when none runs). Changes that
 * begin after the call are not waited for.
 */
export function whenKeyChangesSettled(): Promise<void> {
  if (active.size === 0) return Promise.resolve();
  const pending = new Set(active.keys());
  console.log(
    `[DEVICEKEY_CHANGE] waiting for ${pending.size} running key change(s) before this page reloads: ${[...active.values()].join(', ')}`
  );
  return new Promise<void>((resolve) => {
    waiters.push({ pending, wake: resolve });
  });
}

/** Test-only: forgets every token and waiter. */
export function resetKeyChangesForTest(): void {
  active.clear();
  waiters = [];
}
