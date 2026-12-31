import { mergeStoredMessage } from '$lib/db/messagePayload';
import type { IStorage } from '$lib/db';

/**
 * A row this device holds as DEVICE-LOCAL (`StoredMessage.deviceLocal`) that a peer just relayed by
 * the same id is SHARED: the peer already holds it, so describing it leaks nothing, and leaving it
 * flagged would keep the two stores' digests apart for ever (this device never describes the id, the
 * peer - an old build, or a copy written before the property - always does, so every exchange asks
 * for a row this device already holds). Clearing the flag on the held copy is what makes the next
 * digest agree, in one exchange, whatever build the peer runs.
 *
 * Reads and rewrites the held rows by compare-and-set (`mergeMessages`), so a concurrent write is the
 * row the clear starts from. A store that cannot be written is logged and the flag stays: the next
 * relay tries again.
 *
 * @returns the ids whose flag was cleared.
 */
export async function adoptSharedDeviceLocalRows(
  storage: IStorage | undefined,
  conversationId: string,
  heldIds: readonly string[],
  deviceKeyB64: string,
  log: (message: string) => void
): Promise<string[]> {
  if (!storage || heldIds.length === 0) return [];
  log(
    `[HISTORY_BUNDLE] adoptSharedDeviceLocalRows: checking ${heldIds.length} held id(s) in ${conversationId.slice(0, 8)}...`
  );
  try {
    const changed = await storage.mergeMessages(
      conversationId,
      [...heldIds],
      (row) => (row.deviceLocal === true ? mergeStoredMessage(row, { deviceLocal: false }) : null),
      deviceKeyB64
    );
    const ids = [...changed];
    if (ids.length > 0) {
      log(
        `[HISTORY_BUNDLE] ${ids.length} device-local row(s) were relayed by a peer that holds them: now shared, described from the next digest`
      );
    }
    return ids;
  } catch (e) {
    log(`[HISTORY_BUNDLE] could not clear the device-local flag of held rows: ${String(e)}`);
    return [];
  }
}
