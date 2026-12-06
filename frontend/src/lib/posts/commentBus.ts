import type { CommentChange } from '$lib/posts/commentChange';
import { PostListeners } from '$lib/posts/postListeners';

/**
 * THE COMMENT CHANNEL between the surfaces showing one post: a write made on one is announced to the
 * others AS A CHANGE (`commentChange.ts`), never as a list. Its own module so the publish queue,
 * which lands a queued comment, and the thread that queues it can each import it without importing
 * the other.
 */
type CommentsListener = (change: CommentChange, from: object) => void;
/** Surfaces listening for a thread written elsewhere, by post id. */
const listeners = new PostListeners<[change: CommentChange, from: object]>(
  'post-comments',
  'comments'
);

/**
 * Tells every surface showing `postId` a write made on another one (`from`, which its own
 * listener ignores). A listener that throws is logged and does not stop the others.
 */
export function publishPostComments(postId: string, change: CommentChange, from: object): void {
  listeners.publish(postId, change, from);
}

/** Listens for {@link publishPostComments} on `postId`. Returns the unsubscribe. */
export function onPostComments(postId: string, listener: CommentsListener): () => void {
  return listeners.on(postId, listener);
}
