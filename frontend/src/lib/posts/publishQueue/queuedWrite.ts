/**
 * WHAT DIFFERS BETWEEN THE THREE WRITES THE PUBLISH QUEUE CARRIES - a new post, an edit that adds
 * media, a comment with a picture - and nothing else: the request that ends the write, how a Delete
 * takes it back, and which capability of `/api/version` it waits for. The pass itself
 * (`publishQueue.ts`) never branches on a kind; it asks here. Each composer is a thin caller of
 * `queueEdit` / `queueComment` (`queueWrites.ts`) and of `enqueuePost`.
 * `docs/wiki/frontend/modules/posts.md#the-other-composers-on-the-same-queue`.
 */
import type { CreatePostPayload, PostMediaRef } from '$lib/posts/api';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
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
 * a COMMENT needs `queuedWrites` as well (the comment's client id, the withdrawal routes of a
 * comment and of an edit), which an older estate does not have - and a store build reaches phones before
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
      return deps.updatePost(post.postId, {
        ...post.payload,
        media: [...post.keep, ...refs],
        editId: post.id,
        ...(post.base ? { base: post.base } : {}),
      });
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

/** What taking a write back found: whether it had landed, and for an edit that did, the post as it stands. */
export interface TakenBack {
  landed: boolean;
  /** The edited post as the server holds it, when an EDIT had landed (`withdrawEdit`'s answer). */
  post?: unknown;
}

/**
 * Takes `post`'s write back everywhere (the member's Delete), idempotently: a post is withdrawn (its
 * id retired, the row deleted if it landed, its uncited media deleted), a comment likewise, and an
 * EDIT is withdrawn by its own id. THE SERVER ANSWERS WHETHER THE EDIT LANDED, after waiting for a
 * `PATCH` still on the wire (`queued-edit.ts`): when it did, nothing is discarded - the post cites
 * its media - and the caller shows the post as the server holds it; when it did not, it never will,
 * and its uploaded media are deleted. A landed edit is never reported as cancelled.
 *
 * A `404` from an edit's or a comment's withdrawal route is the ESTATE having lost the capability (a
 * server rolled back after the app cached `queuedWrites: true`): the route is not there, so the
 * server holds nothing the queue could take back. It is ACCUSED (error level), the capability is
 * asked again (`onQueuedWritesAbsent`), and the write is read as never online - never retried for
 * ever against a route that does not exist.
 *
 * @param mediaIds the `archive` blobs this write uploaded.
 */
export async function takeBackQueuedWrite(
  deps: Pick<
    PublishQueueDeps,
    'withdrawPost' | 'withdrawComment' | 'withdrawEdit' | 'onQueuedWritesAbsent'
  >,
  post: QueuedPost,
  mediaIds: string[]
): Promise<TakenBack> {
  const absent = (error: unknown): TakenBack | null => {
    if (!(error instanceof ApiRefusalError) || error.status !== 404) return null;
    console.error(
      `[PUBLISH-QUEUE] ${post.id} the withdrawal route of a queued ${queuedWriteKind(post)} answered 404: the estate no longer serves queuedWrites`,
      error
    );
    deps.onQueuedWritesAbsent();
    return { landed: false };
  };
  switch (post.kind) {
    case 'edit': {
      try {
        const out = await deps.withdrawEdit(post.postId, post.id, mediaIds);
        return { landed: out.landed, post: out.post };
      } catch (error) {
        const taken = absent(error);
        if (taken) return taken;
        throw error;
      }
    }
    case 'comment':
      try {
        return { landed: (await deps.withdrawComment(post.postId, post.id, mediaIds)).deleted };
      } catch (error) {
        const taken = absent(error);
        if (taken) return taken;
        throw error;
      }
    default:
      return { landed: (await deps.withdrawPost(post.id, mediaIds)).deleted };
  }
}
