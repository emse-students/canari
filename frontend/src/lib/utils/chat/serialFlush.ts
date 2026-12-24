/**
 * The "one write in flight, the owed set written after it" gate the native mirrors share
 * (`nativeMirror.ts`): `flush` resolves once the owed set is written (or kept after a failure),
 * including a write already in flight when it was called, and never starts a second write beside a
 * running one; `run` queues any other task (a removal) through the SAME gate, so it neither overlaps
 * a write nor is overtaken by one queued after it.
 *
 * @param hasOwed whether a set is waiting to be written
 * @param write writes the owed set; it keeps the set owed itself on a failure
 */
export function serialFlush(hasOwed: () => boolean, write: () => Promise<void>) {
  let inFlight: Promise<void> | null = null;
  /** Runs `task` once nothing else is in flight, holding the gate until it settles. */
  const run = async (task: () => Promise<void>): Promise<void> => {
    while (inFlight) await inFlight;
    const mine = task();
    // The gate itself never rejects: a task that failed is ACCUSED here once and the waiters behind
    // it go on; only the task's own caller sees the rejection (it awaits `mine` below).
    inFlight = mine
      .catch((e: unknown) => {
        console.error(
          `[SERIAL_FLUSH] a task failed - the gate goes on: ${String(e).slice(0, 160)}`
        );
      })
      .finally(() => {
        inFlight = null;
      });
    await mine;
  };
  const flush = async (): Promise<void> => {
    while (inFlight) await inFlight;
    if (!hasOwed()) return;
    await run(write);
  };
  return { flush, run };
}
