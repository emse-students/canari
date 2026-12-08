/**
 * THE PREVIEW OF A SALON ROW READ FROM THE COPY OF ITS LAST PAGE THIS DEVICE KEEPS (F4 of
 * community-open-budget), so the home "Discussions" card draws a salon's last message at boot like a
 * conversation's, without opening the salon and without a history request.
 *
 * THE COPY IS NOT THE SERVER'S WORD. It is replaced at every open of the salon, and the server
 * hard-deletes a salon message, so what it holds can be older than the salon. Two rules keep the
 * line honest:
 *  - a copy whose newest row is OLDER than the server's newest-row time (`serverLastMessageAt`) is
 *    not the last message any more, and is not shown: no line beats a wrong one;
 *  - a newest row the server deleted cannot be told from here (nothing says so until a page is
 *    read), so it stays until the salon is next opened - that open merges a server page, withdraws
 *    what it does not name, and the in-memory rows (which the card prefers) take over.
 */
import type { IStorage } from '$lib/db';
import { mapStoredMessagesToChatMessages } from './history';
import { previewContentOf } from './listPreview';

/** Rows read per salon: enough to step over a device notice, small enough to be one cheap read. */
const PREVIEW_PAGE = 5;

/**
 * Reads the preview line of one salon from its stored copy.
 *
 * @param serverLastMessageAt the server's newest-row time for the salon, when known
 * @returns the line, or `undefined` when the copy is empty, unreadable or older than the salon
 */
export async function readStoredSalonPreview(input: {
  storage: Pick<IStorage, 'getMessagesPage'>;
  deviceKeyB64: string;
  userId: string;
  salonId: string;
  serverLastMessageAt?: number;
  log?: (line: string) => void;
}): Promise<string | undefined> {
  const tag = input.salonId.slice(0, 16);
  const log = input.log ?? ((line: string) => console.debug(line));
  log(`[SALON_PREVIEW] ${tag} reading the stored copy`);
  let stored;
  try {
    stored = await input.storage.getMessagesPage(input.salonId, input.deviceKeyB64, PREVIEW_PAGE);
  } catch (e) {
    console.warn(`[SALON_PREVIEW] ${tag} stored copy not read - no preview line: ${String(e)}`);
    return undefined;
  }
  if (stored.length === 0) {
    log(`[SALON_PREVIEW] ${tag} no stored copy - no preview line`);
    return undefined;
  }
  const newest = stored[stored.length - 1];
  const newestAt = newest.serverTimestamp ?? newest.timestamp;
  if (input.serverLastMessageAt !== undefined && newestAt < input.serverLastMessageAt) {
    log(`[SALON_PREVIEW] ${tag} stored copy is older than the salon - no preview line`);
    return undefined;
  }
  return previewContentOf(mapStoredMessagesToChatMessages(stored, input.userId));
}
