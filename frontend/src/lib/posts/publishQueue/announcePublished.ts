import type { PostComment, PostEntity } from '$lib/posts/api';
import type { CommentChange } from '$lib/posts/commentChange';
import type { QueuedPost } from './publishQueueStore';

/** What a published write is told to, injected so a test drives it with fakes. */
export interface PublishedAnnouncer {
  /** A short notice for the member. */
  toast: (text: string) => void;
  /** A comment landed: every surface showing its post takes it (`publishPostComments`). */
  comment: (postId: string, change: CommentChange) => void;
  /** An edit landed: every surface showing its post takes the answer (`publishPostEdited`). */
  edited: (postId: string, updated: PostEntity) => void;
  texts: { post: string; edit: string };
  log: (line: string) => void;
}

/**
 * Tells the app what a write the queue just ended did: a new post is a notice (the feed is read
 * again by the page), an edit hands the edited post to the cards showing it, a comment hands the
 * comment to the threads showing its post - the writes the member's own screen no longer waits on.
 * An answer that is not the shape the kind promises is logged and told to nobody: the write did land.
 */
export function announcePublished(
  post: QueuedPost,
  result: unknown,
  announcer: PublishedAnnouncer
): void {
  switch (post.kind) {
    case 'edit':
      announcer.toast(announcer.texts.edit);
      if (result && typeof result === 'object') {
        announcer.edited(post.postId, result as PostEntity);
      } else {
        announcer.log(`[PUBLISH-QUEUE] ${post.id} edit landed with no post in the answer`);
      }
      return;
    case 'comment': {
      const comment = (result as { comment?: PostComment } | undefined)?.comment;
      if (comment) announcer.comment(post.postId, { kind: 'upsert', comment });
      else announcer.log(`[PUBLISH-QUEUE] ${post.id} comment landed with no comment in the answer`);
      return;
    }
    default:
      announcer.toast(announcer.texts.post);
  }
}
