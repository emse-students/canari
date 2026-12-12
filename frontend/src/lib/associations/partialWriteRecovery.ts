import { Log } from '$lib/utils/Log';
import {
  getPosterProject,
  listAssociationPartnershipsForManage,
  type PosterEntry,
} from '$lib/associations/api';

/**
 * A LIST WRITTEN IN CHUNKS CAN FAIL HALFWAY (`jsonLeafBudget.ts`): the chunks before the failure are
 * stored, so the screen must read the server again instead of keeping the state it had before the
 * write, which is no longer true. Both readers answer `null` when the re-read itself failed - the
 * caller then keeps what it has, and the failure is logged here.
 */

/** The stock size the server holds for a partnership card, or `null` when it could not be read. */
export async function readCardTotalCodes(
  associationId: string,
  cardId: string
): Promise<number | null> {
  Log.d('partialWriteRecovery', `re-reading the stock of card ${cardId} after a failed write`);
  try {
    const cards = await listAssociationPartnershipsForManage(associationId);
    const total = cards.find((c) => c.id === cardId)?.totalCodes;
    if (typeof total !== 'number') {
      Log.w('partialWriteRecovery', `card ${cardId} has no stock count in the re-read`);
      return null;
    }
    return total;
  } catch (e) {
    Log.w('partialWriteRecovery', `re-reading the stock of card ${cardId} failed`, e);
    return null;
  }
}

/** The map's switch rows as the server holds them, or `null` when they could not be read. */
export async function readPosterEntries(projectId: string): Promise<PosterEntry[] | null> {
  Log.d('partialWriteRecovery', `re-reading the entries of map ${projectId} after a failed write`);
  try {
    return (await getPosterProject(projectId)).entries;
  } catch (e) {
    Log.w('partialWriteRecovery', `re-reading the entries of map ${projectId} failed`, e);
    return null;
  }
}
