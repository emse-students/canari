import { m } from '$lib/paraglide/messages';
import { showConfirm } from '$lib/stores/confirm.svelte';
import { Log } from '$lib/utils/Log';
import { currentUserId } from '$lib/stores/userState.svelte';
import { tapPostDelete } from './postChangeWritesOwed';

/**
 * What a delete request came to: the post is gone (`deleted`), it is as good as gone and goes when the
 * network is back (`pending`), the author kept it at the confirmation (`declined`), or the server
 * refused it - the handler already told why (`refused`).
 */
export type PostDeletionOutcome = 'deleted' | 'pending' | 'declined' | 'refused';

/**
 * Deletes a post AFTER the author confirms it, in the app's own dialog.
 *
 * THE ONE PATH EVERY "DELETE THIS POST" CONTROL TAKES. The post menu's "Supprimer" and the
 * scheduled-posts panel both used to call the API on the tap, so a slip of the finger destroyed a
 * post while the reel editor and the review ask before
 * discarding far less (Mi 9T reading of `v1.2.4-alpha.2`). A deletion cannot be undone, hence
 * `danger`.
 *
 * THE DELETE IS OWED TO THE DURABLE BASE (`postChangeWritesOwed.ts`): with no network it is kept and
 * sent at the reconnect, also after a kill, so the author is never told "could not delete" for a
 * link that was merely down. Only the server's refusal ends it as `refused`, told by the handler.
 */
export async function deletePostAfterConfirm(postId: string): Promise<PostDeletionOutcome> {
  Log.d('postDeletion', `asking before deleting post ${postId}`);
  const confirmed = await showConfirm(m.post_delete_confirm(), {
    confirmLabel: m.common_delete_button(),
    danger: true,
  });
  if (!confirmed) {
    Log.d('postDeletion', `kept post ${postId} - declined at the confirmation`);
    return 'declined';
  }
  const userId = currentUserId();
  if (!userId) {
    // Never owe a delete under no account: it could not be replayed for anyone.
    Log.d('postDeletion', `post ${postId}: no signed-in account, the delete is refused`);
    throw new Error('postDeletion: no signed-in account');
  }
  const { result } = await tapPostDelete(userId, postId);
  Log.d('postDeletion', `post ${postId}: the delete ended ${result}`);
  if (result === 'dropped') return 'refused';
  // `superseded` cannot happen on a delete (nothing replaces it); read as pending, which is safe.
  return result === 'sent' ? 'deleted' : 'pending';
}
