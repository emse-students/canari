/**
 * The ONE read of a salon's stored copy (F4 of community-open-budget), shared by the open of a salon
 * (`drawStoredSalonPage`) and the home card's preview (`storedSalonPreview.ts`).
 */
import type { IStorage, StoredMessage } from '$lib/db';

/**
 * Reads the newest `limit` stored rows of a salon, oldest first.
 *
 * Never throws: a store that cannot be read is logged and answers `null`, which each caller turns
 * into its own fallback (the server page draws the salon; the card shows no line).
 */
export async function readStoredSalonPage(input: {
  storage: Pick<IStorage, 'getMessagesPage'>;
  salonId: string;
  deviceKeyB64: string;
  limit: number;
  log: (line: string) => void;
}): Promise<StoredMessage[] | null> {
  try {
    return await input.storage.getMessagesPage(input.salonId, input.deviceKeyB64, input.limit);
  } catch (e) {
    input.log(`[CHANNEL] stored page of ${input.salonId.slice(0, 16)} not read: ${String(e)}`);
    return null;
  }
}
