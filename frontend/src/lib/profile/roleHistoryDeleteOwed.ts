/**
 * A ROLE HISTORY DELETE, OWED TO THE DURABLE BASE (`utils/chat/owedWrites.ts`; offline audit row 40).
 *
 * Idempotent by entry id: an entry already gone answers 404, the state asked for. A refusal of a
 * current entry ends it and is TOLD (the row comes back at the next profile load).
 */
import { deleteMyRoleHistory } from '$lib/profile/api';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { m } from '$lib/paraglide/messages';
import { showToast } from '$lib/stores/toast.svelte';
import {
  isOwedEntryCurrent,
  isTerminalRefusal,
  isWriteOwed,
  oweAndSend,
  type OwedWrite,
  type SetWriteResult,
} from '$lib/utils/chat/owedWrites';

/** Owed kind of a role history delete; target is the entry id. */
export const OWED_ROLE_HISTORY_DELETE = 'role-history-delete';

interface RoleHistoryDeletePayload {
  entryId: string;
  title: string;
}

/** Handler of {@link OWED_ROLE_HISTORY_DELETE}. */
export async function deliverRoleHistoryDelete(entry: OwedWrite, userId: string): Promise<void> {
  const p = entry.payload as RoleHistoryDeletePayload;
  console.log(`[ROLE-OWED] delete of ${p.entryId.slice(0, 8)}`);
  try {
    await deleteMyRoleHistory(p.entryId);
  } catch (error) {
    if (error instanceof ApiRefusalError && error.status === 404) {
      console.log(`[ROLE-OWED] ${entry.key}: the entry is already gone - settled`);
      return;
    }
    if (isTerminalRefusal(error) && isOwedEntryCurrent(userId, entry)) {
      console.warn(`[ROLE-OWED] ${entry.key} refused, the entry stays: ${String(error)}`);
      showToast(m.profile_role_history_delete_not_applied({ title: p.title }), 'error');
    }
    throw error;
  }
}

/** Owes the delete of one entry and attempts it. */
export function tapRoleHistoryDelete(
  userId: string,
  entry: { id: string; roleTitle: string }
): Promise<SetWriteResult> {
  return oweAndSend(userId, {
    kind: OWED_ROLE_HISTORY_DELETE,
    target: entry.id,
    payload: { entryId: entry.id, title: entry.roleTitle } satisfies RoleHistoryDeletePayload,
  });
}

/** Whether the delete of this entry is still owed: the row is as good as gone. */
export function isRoleHistoryDeleteOwed(userId: string, entryId: string): boolean {
  return isWriteOwed(userId, OWED_ROLE_HISTORY_DELETE, entryId);
}
