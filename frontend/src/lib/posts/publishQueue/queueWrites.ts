/**
 * THE THIN CALLERS of the publish queue for the composers that are not the post composer
 * (`CreatePostForm` builds its own record: it has a whole post to describe). A composer hands over
 * what it knows - the post, the text, the files - and gets back once the write and every file are ON
 * THE DEVICE (`enqueuePost`'s own contract): it closes then, and only then. Everything after - the
 * preparation, the resumable upload, the request that ends the write, the retries, the member's
 * Pause and Delete - is the queue's (`publishQueue.ts`, `queuedWrite.ts`).
 * `docs/wiki/frontend/modules/posts.md#the-other-composers-on-the-same-queue`.
 */
import type { PostMediaRef, UpdatePostPayload } from '$lib/posts/api';
import { appendLog } from '$lib/utils/sessionLog';
import { enqueuePost } from './publishQueue.svelte';
import type { PreparedBeforeQueue } from './prepareBeforeQueue';
import type { QueuedCommentPayload, QueuedMedia } from './publishQueueStore';

/** A file the member added, with the caption they gave it. */
export interface PickedFile {
  file: File;
  caption?: string;
  /** What `prepareFilesBeforeQueue` made of an oversized video: queued INSTEAD of `file`. */
  early?: PreparedBeforeQueue | null;
}

/**
 * Queues an EDIT of `postId` that adds `files`: they are prepared and uploaded one at a time, then
 * ONE `PATCH` carries `payload` with `keep` (the media the post already holds, in order) followed by
 * the new ones. Resolves once the edit is on the device.
 *
 * @returns the record's id.
 */
export async function queueEdit(
  userId: string,
  edit: {
    postId: string;
    keep: PostMediaRef[];
    /** What the edit starts from (`UpdatePostPayload.base`): the post's text and media ids. */
    base: { markdown: string; mediaIds: string[] };
    payload: Omit<UpdatePostPayload, 'media' | 'images'>;
    files: PickedFile[];
  }
): Promise<string> {
  const id = crypto.randomUUID();
  appendLog(
    `[PUBLISH-QUEUE] edit ${id} of post ${edit.postId} queued with ${edit.files.length} new media`
  );
  await enqueuePost(
    userId,
    {
      kind: 'edit',
      id,
      queuedAt: Date.now(),
      postId: edit.postId,
      keep: edit.keep,
      base: edit.base,
      payload: edit.payload,
      media: edit.files.map(({ file, caption, early }) => ({
        name: file.name,
        type: file.type,
        size: file.size,
        ...(caption?.trim() ? { caption: caption.trim() } : {}),
        ...(early ? { prepared: early.prepared } : {}),
      })),
      landing: null,
    },
    edit.files.map((f) => f.early?.file ?? f.file)
  );
  return id;
}

/**
 * Queues a COMMENT on `postId`: the comment is on the device and the queue sends it under its client
 * id (`comment-client-id.ts`), so a repeat of one whose answer was lost is the same row. It may carry
 * one picture, ALREADY PREPARED by the composer (compressed under the comment preset, its dimensions
 * read: `picture` and `dims`), so the queue never prepares it a second time under the post preset; a
 * comment of text alone is the same record with no media - what a tap offline, or one that got no
 * answer, becomes (`PostCommentThread.add`). `id` is the id the caller already sent the comment
 * under, minted here when none was. Resolves once the comment is on the device.
 *
 * @returns the comment's id.
 */
export async function queueComment(
  userId: string,
  comment: {
    postId: string;
    payload: QueuedCommentPayload;
    picture?: File;
    dims?: { width: number; height: number };
    id?: string;
  }
): Promise<string> {
  const id = comment.id ?? crypto.randomUUID();
  const { picture, dims } = comment;
  const media: QueuedMedia[] = picture
    ? [
        {
          name: picture.name,
          type: picture.type,
          size: picture.size,
          prepared: {
            name: picture.name,
            type: picture.type,
            size: picture.size,
            ...(dims ? { width: dims.width, height: dims.height } : {}),
          },
        },
      ]
    : [];
  appendLog(
    `[PUBLISH-QUEUE] comment ${id} on post ${comment.postId} queued ${picture ? 'with its picture' : 'as text'}`
  );
  await enqueuePost(
    userId,
    {
      kind: 'comment',
      id,
      queuedAt: Date.now(),
      postId: comment.postId,
      payload: comment.payload,
      media,
      landing: null,
    },
    picture ? [picture] : []
  );
  return id;
}
