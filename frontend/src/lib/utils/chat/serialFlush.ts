/**
 * The "one write in flight, the owed set written after it" gate the native mirrors share
 * (`groupNameMirror.ts`, `channelNameMirror.ts`): the returned function resolves once the owed set is
 * written (or kept after a failure), including a write already in flight when it was called, and
 * never starts a second write beside a running one.
 *
 * @param hasOwed whether a set is waiting to be written
 * @param write writes the owed set; it keeps the set owed itself on a failure
 */
export function serialFlush(
  hasOwed: () => boolean,
  write: () => Promise<void>
): () => Promise<void> {
  let inFlight: Promise<void> | null = null;
  const flush = async (): Promise<void> => {
    while (inFlight) await inFlight;
    if (!hasOwed()) return;
    inFlight = write().finally(() => {
      inFlight = null;
    });
    await inFlight;
  };
  /** Resolves once no write is running: the sign-out lets a write in flight land before its removal. */
  flush.settled = async (): Promise<void> => {
    while (inFlight) await inFlight;
  };
  return flush;
}
