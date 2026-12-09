/**
 * THE PREVIEW OF A SALON ROW READ FROM THE COPY OF ITS LAST PAGE THIS DEVICE KEEPS (F4 of
 * community-open-budget), so the home "Discussions" card draws a salon's last message at boot like a
 * conversation's, without opening the salon and without a history request.
 *
 * A DELETED MESSAGE IS NEVER A PREVIEW (owner, 2026-12-08). The copy is not the server's word: it is
 * replaced at each open, and the server hard-deletes a salon message. So the card draws a stored row
 * ONLY when its id is PROVEN to be the salon's current last message: the id the server's unread-counts
 * answer names (`Conversation.serverLastMessageId`), cleared the moment that row is removed live.
 * This module only reads the candidates (id to line); the proof is evaluated LIVE where the row is
 * built (`ConversationsMiniPanel`), never cached with the line.
 */
import type { IStorage } from '$lib/db';
import { mapStoredMessagesToChatMessages } from './history';
import { readStoredSalonPage } from './storedSalonPage';

/** Rows read per salon: the newest ones, one cheap read. */
const PREVIEW_PAGE = 5;

/**
 * Reads the candidate preview lines of one salon from its stored copy, by row id. A stored tombstone
 * (a deleted row) is never a candidate.
 *
 * @returns the lines by row id, empty when the copy is empty or unreadable
 */
export async function readStoredSalonPreviewLines(input: {
  storage: Pick<IStorage, 'getMessagesPage'>;
  deviceKeyB64: string;
  userId: string;
  salonId: string;
  log?: (line: string) => void;
}): Promise<Map<string, string>> {
  const tag = input.salonId.slice(0, 16);
  const log = input.log ?? ((line: string) => console.debug(line));
  log(`[SALON_PREVIEW] ${tag} reading the stored copy`);
  const stored = await readStoredSalonPage({
    storage: input.storage,
    salonId: input.salonId,
    deviceKeyB64: input.deviceKeyB64,
    limit: PREVIEW_PAGE,
    log: (line) => console.warn(line),
  });
  const lines = new Map<string, string>();
  if (!stored || stored.length === 0) {
    log(`[SALON_PREVIEW] ${tag} no stored copy - no preview line`);
    return lines;
  }
  for (const row of mapStoredMessagesToChatMessages(
    stored.filter((r) => !r.isDeleted),
    input.userId
  )) {
    lines.set(row.id, row.content);
  }
  return lines;
}
