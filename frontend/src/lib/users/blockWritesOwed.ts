/**
 * BLOCKING AND UNBLOCKING A PERSON, OWED TO THE DURABLE BASE (`utils/chat/owedWrites.ts`).
 *
 * A block is a SET write on the pair (reader, person): the server answers "blocking twice is the same
 * block" and an unblock of nobody is the same unblock, so an entry replayed any number of times lands
 * on the state asked. One entry per person, LATEST WINS (block then unblock offline owes the unblock).
 *
 * A BLOCK IS A SAFETY ACT, SO IT IS NEVER SILENT: while it is owed the screen says it is NOT yet in
 * force ({@link tapUserBlock} answers `pending`; `profile_block_owed`), and a refusal is told when it
 * comes, also after a kill (the handler toasts, there is no screen to wait).
 */
import { blockUser, unblockUser } from '$lib/users/blocks';
import { m } from '$lib/paraglide/messages';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { showToast } from '$lib/stores/toast.svelte';
import {
  isOwedEntryCurrent,
  isTerminalRefusal,
  oweAndSend,
  type OwedWrite,
  type SetWriteResult,
} from '$lib/utils/chat/owedWrites';

/** Owed kind of a block state; target is the other person's id. */
export const OWED_USER_BLOCK = 'user-block';

interface UserBlockPayload {
  userId: string;
  /** The state wanted: true = blocked, false = not blocked. */
  blocked: boolean;
}

/** Handler of {@link OWED_USER_BLOCK}: sends the state wanted; a refusal of a CURRENT entry is told. */
export async function deliverUserBlock(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as UserBlockPayload;
  console.log(`[BLOCK-OWED] ${p.blocked ? 'block' : 'unblock'} ${p.userId.slice(0, 8)}`);
  try {
    if (p.blocked) await blockUser(p.userId);
    else await unblockUser(p.userId);
  } catch (error) {
    // Lifting a block that is not there is the state asked for.
    if (!p.blocked && error instanceof ApiRefusalError && error.status === 404) {
      console.log(`[BLOCK-OWED] ${entry.key}: no block to lift - settled`);
      return;
    }
    if (isTerminalRefusal(error) && isOwedEntryCurrent(userId, entry)) {
      console.warn(`[BLOCK-OWED] ${entry.key} refused: ${String(error)}`);
      showToast(
        p.blocked ? m.profile_block_not_applied() : m.profile_unblock_not_applied(),
        'error'
      );
    }
    throw error;
  }
}

/** A tap on "Bloquer" / "Débloquer": `blocked` is the state wanted. */
export function tapUserBlock(
  readerId: string,
  personId: string,
  blocked: boolean
): Promise<SetWriteResult> {
  return oweAndSend(readerId, {
    kind: OWED_USER_BLOCK,
    target: personId,
    payload: { userId: personId, blocked } satisfies UserBlockPayload,
  });
}
