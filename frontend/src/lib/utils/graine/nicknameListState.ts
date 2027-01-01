/**
 * The ordering state of a community's nickname list reads (sealed nicknames), in a leaf module with
 * no imports so that `forgetWorkspaceRepairState` can end it when a community leaves the device:
 *  - EVENT MARKS: each live event bumps the member's mark, so a list read that started earlier never
 *    drops what the event touched (ordering by a counter, never by a clock);
 *  - READ SEQUENCES: one per community, bumped by every list read AND by a forget, so an answer that
 *    arrives after a newer read (or after the community left) is dropped and holds nothing;
 *  - the divergences already said, one line per fact.
 */

const eventMarks = new Map<string, number>();
let eventCounter = 0;
const listReads = new Map<string, number>();
const saidDiverges = new Set<string>();

const ws = (workspaceId: string): string => workspaceId.toLowerCase();

/** The key of a member's event mark (and of a divergence said). */
export const markKey = (workspaceId: string, userId: string): string =>
  `${ws(workspaceId)}|${userId.trim().toLowerCase()}`;

/** Bumps a member's mark: a live event touched them. */
export function markNicknameEvent(workspaceId: string, userId: string): void {
  eventMarks.set(markKey(workspaceId, userId), ++eventCounter);
}

/** The event counter now: a list read takes it when it starts. */
export function eventCounterNow(): number {
  return eventCounter;
}

/** Whether an event touched the member after the counter value `since`. */
export function touchedSince(workspaceId: string, userId: string, since: number): boolean {
  return (eventMarks.get(markKey(workspaceId, userId)) ?? 0) > since;
}

/** Starts a list read of a community: its sequence number. */
export function beginListRead(workspaceId: string): number {
  const seq = (listReads.get(ws(workspaceId)) ?? 0) + 1;
  listReads.set(ws(workspaceId), seq);
  return seq;
}

/** Whether `seq` is still the latest read of the community (no later read began, it did not leave). */
export function isCurrentListRead(workspaceId: string, seq: number): boolean {
  return listReads.get(ws(workspaceId)) === seq;
}

/** Says a divergence once per key; returns true the first time. */
export function sayDivergenceOnce(workspaceId: string, key: string): boolean {
  const full = `${ws(workspaceId)}|${key}`;
  if (saidDiverges.has(full)) return false;
  saidDiverges.add(full);
  return true;
}

/**
 * A community left this device: its marks and said divergences go, and its read sequence is BUMPED so
 * a list read already in flight is no longer current and holds nothing when it answers.
 */
export function forgetNicknameListState(workspaceId: string): void {
  const prefix = `${ws(workspaceId)}|`;
  for (const key of eventMarks.keys()) if (key.startsWith(prefix)) eventMarks.delete(key);
  for (const key of saidDiverges) if (key.startsWith(prefix)) saidDiverges.delete(key);
  listReads.set(ws(workspaceId), (listReads.get(ws(workspaceId)) ?? 0) + 1);
}

/**
 * Forgets everything (sign-out, tests) and ENDS every read in flight: the marks and said divergences
 * are cleared but every read sequence is BUMPED, never cleared. Clearing them would let the next
 * account's first read take sequence 1 and make the previous account's read, also at 1, current
 * again, holding that account's records and roster into the new session.
 */
export function resetNicknameListState(): void {
  eventMarks.clear();
  saidDiverges.clear();
  for (const [key, seq] of listReads) listReads.set(key, seq + 1);
}
