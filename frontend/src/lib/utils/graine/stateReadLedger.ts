/**
 * What the state reader has already asked a peer for, in this app session.
 *
 * A repair walk for a record ends in exhaustion and exhaustion clears its strikes, so a reader that
 * asked for a missing record at every list read would restart the whole walk each time, to the same
 * decliners (sealed-names, slice E2). The reader asks ONCE per start and once per listing CHANGE:
 * the ledger is held in memory (a request is transport, and the next start must be free to ask
 * again, as `repair.ts`'s `asked` is) and is pruned to the sessions the server's answer still names,
 * so a record that leaves the listing and comes back is asked for again.
 *
 * No imports on purpose: `repair.ts` clears it when a community leaves the device, and the reader
 * imports `repair.ts`.
 */

const askedByWorkspace = new Map<string, Set<string>>();

/**
 * Keeps only the ledger entries of `workspaceId` whose session is still in the answer: the listing
 * CHANGED for the others, so they are free to be asked for again.
 */
export function pruneStateAsks(workspaceId: string, listedSessionIds: ReadonlySet<string>): void {
  const held = askedByWorkspace.get(workspaceId);
  if (!held) return;
  for (const id of held) {
    if (!listedSessionIds.has(id)) held.delete(id);
  }
  if (held.size === 0) askedByWorkspace.delete(workspaceId);
}

/**
 * Records that `sessionId` is being asked for. Returns true the first time (the caller asks), false
 * when it was already asked for in this app session (the caller stays silent).
 */
export function claimStateAsk(workspaceId: string, sessionId: string): boolean {
  const held = askedByWorkspace.get(workspaceId) ?? new Set<string>();
  if (held.has(sessionId)) return false;
  held.add(sessionId);
  askedByWorkspace.set(workspaceId, held);
  return true;
}

/** Forgets every ask of a community (it left this device, or the account changed). */
export function forgetStateAsks(workspaceId: string): void {
  askedByWorkspace.delete(workspaceId);
  // The nicknames' reader keeps its asks under a key of its own (`nicknameAskKey`).
  askedByWorkspace.delete(`nickname:${workspaceId.toLowerCase()}`);
}

/** Forgets every ask of every community (tests, sign-out). */
export function resetStateAsks(): void {
  askedByWorkspace.clear();
}
