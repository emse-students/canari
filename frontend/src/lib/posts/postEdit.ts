import type { PostEntity } from '$lib/posts/api';
import { PostListeners } from '$lib/posts/postListeners';

/**
 * THE ANSWER OF A QUEUED EDIT, told to every surface showing the post. An edit that adds media is
 * sent by the publish queue after its editor closed (`publishQueue/queuedWrite.ts`), so the card
 * that opened the editor is not waiting on the request: it hears the answer here, by post id, the
 * same registry the reactions and the comments use (`postListeners.ts`).
 */
const listeners = new PostListeners<[updated: PostEntity]>('post-edit', 'edit');

/** Tells every surface showing `postId` the post as the server holds it after an edit. */
export function publishPostEdited(postId: string, updated: PostEntity): void {
  listeners.publish(postId, updated);
}

/** Listens for {@link publishPostEdited} on `postId`. Returns the unsubscribe. */
export function onPostEdited(postId: string, listener: (updated: PostEntity) => void): () => void {
  return listeners.on(postId, listener);
}
