/**
 * WHAT DIFFERS BETWEEN THE THREE WRITES THE PUBLISH QUEUE CARRIES - a new post, an edit that adds
 * media, a comment with a picture - and nothing else: the request that ends the write, how a Delete
 * takes it back, and which capability of `/api/version` it waits for. The pass itself
 * (`publishQueue.ts`) never branches on a kind; it asks here. Each composer is a thin caller of
 * `queueEdit` / `queueComment` (`queueWrites.ts`) and of `enqueuePost`.
 * `docs/wiki/frontend/modules/posts.md#the-other-composers-on-the-same-queue`.
 */
import type { CreatePostPayload, PostMediaRef } from '$lib/posts/api';
import type { PublishQueueDeps } from './publishQueue';
import type { QueuedPost } from './publishQueueStore';

/** What a queued record writes (`QueuedPost.kind`, absent for a new post). */
export type QueuedWriteKind = 'post' | 'edit' | 'comment';

/** The kind of `post`, the one reading of the optional discriminant. */
export function queuedWriteKind(post: Pick<QueuedPost, 'kind'>): QueuedWriteKind {
  return post.kind ?? 'post';
}

/**
 * Whether the estate serves what `post`'s write sends. A new post needs the publish queue; an EDIT or
 * a COMMENT needs `queuedWrites` as well (the comment's client id, the withdrawal, the discard of an
 * edit's media), which an older estate does not have - and a store build reaches phones before
 * production deploys. `null` is "not known yet", never "yes".
 */
export function queuedWriteReady(
  post: Pick<QueuedPost, 'kind'>,
  estate: { publishQueue: boolean | null; queuedWrites: boolean | null }
): boolean {
  if (estate.publishQueue !== true) return false;
  return post.kind === undefined || estate.queuedWrites === true;
}

/** The comment's picture as the comment route takes it: its own fields, nothing a post's media adds. */
export function commentMediaOf(ref: PostMediaRef): PostMediaRef {
  const { mediaId, key, iv, mimeType, size, fileName, width, height } = ref;
  return {
    type: 'image',
    mediaId,
    key,
    iv,
    mimeType,
    size,
    ...(fileName ? { fileName } : {}),
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
  };
}

/**
 * Sends the request that ENDS `post`'s write, its media all uploaded. `declared` is the CanaReel
 * declaration of a new post (`null` for the other two kinds, which are never reels).
 *
 * @returns the server's answer: the created or edited post, or the comment.
 */
export function sendQueuedWrite(
  deps: Pick<PublishQueueDeps, 'createPost' | 'updatePost' | 'addComment'>,
  post: QueuedPost,
  declared: { kind: 'reel'; durationMs: number } | null
): Promise<unknown> {
  const refs = post.media.map((m) => m.ref!);
  switch (post.kind) {
    case 'edit':
      return deps.updatePost(post.postId, { ...post.payload, media: [...post.keep, ...refs] });
    case 'comment':
      return deps.addComment(post.postId, {
        ...post.payload,
        id: post.id,
        ...(refs[0] ? { media: commentMediaOf(refs[0]) } : {}),
      });
    default:
      return deps.createPost({
        ...post.payload,
        ...declared,
        id: post.id,
        media: refs,
      } satisfies CreatePostPayload & { id: string });
  }
}

/**
 * Takes `post`'s write back everywhere (the member's Delete), idempotently: a post is withdrawn (its
 * id retired, the row deleted if it landed, its uncited media deleted), a comment likewise, and an
 * EDIT only has its uncited uploaded media discarded - the post it edits is never touched. A
 * `PATCH` that was on the wire when the member pressed Delete may have landed: the post then cites
 * its media and keeps them, which is the post as the server holds it, never a half edit.
 *
 * @param mediaIds the `archive` blobs this write uploaded.
 * @returns whether the write had landed (`false` for an edit, which keeps no row of its own).
 */
export async function takeBackQueuedWrite(
  deps: Pick<PublishQueueDeps, 'withdrawPost' | 'withdrawComment' | 'discardMedia'>,
  post: QueuedPost,
  mediaIds: string[]
): Promise<boolean> {
  switch (post.kind) {
    case 'edit':
      if (mediaIds.length > 0) await deps.discardMedia(post.postId, mediaIds);
      return false;
    case 'comment':
      return (await deps.withdrawComment(post.postId, post.id, mediaIds)).deleted;
    default:
      return (await deps.withdrawPost(post.id, mediaIds)).deleted;
  }
}
