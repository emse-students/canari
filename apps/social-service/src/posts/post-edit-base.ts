import { ConflictException, Logger } from '@nestjs/common';
import type { Post } from './entities/post.entity';
import { postMediaIds } from './post-media-retention.service';
import { POST_EDIT_STALE } from './queued-edit';

const logger = new Logger('PostEditBase');

/** What an edit of a post carries (the DTO's shape, plus what only the server reads). */
export interface PostUpdateData {
  markdown: string;
  media?: any[];
  images?: any[];
  polls?: any[];
  attachedFormId?: string | null;
  linkedCalendarEventId?: string | null;
  scheduledAt?: string | null;
  studentsOnly?: boolean;
  reach?: unknown;
  /** The id a queued edit is sent under (`queued-edit.ts`). */
  editId?: string;
  /** What the edit was written FROM: refused when the post is no longer that (`assertEditBase`). */
  base?: { markdown: string; mediaIds: string[] };
}

/**
 * A STALE QUEUED EDIT NEVER OVERWRITES A NEWER ONE. An edit waits in the queue for as long as the
 * network does, and may be sent after the author changed the post from another device; the `PATCH`
 * would then replace their text. The edit therefore names what it started from - the text and the
 * media ids the post held - and a post that is no longer that is a typed 409 the member is told about.
 * Only the text and the media are compared: `updatedAt` moves with every reaction and every comment,
 * which would refuse an edit nobody contradicted.
 *
 * @throws ConflictException `POST_EDIT_STALE` when the post changed since.
 */
export function assertEditBase(post: Post, base: PostUpdateData['base']): void {
  if (!base) return;
  const held = postMediaIds(post);
  const same =
    (post.markdown ?? '') === base.markdown &&
    held.length === base.mediaIds.length &&
    held.every((id, i) => id === base.mediaIds[i]);
  if (same) return;
  logger.warn(`[EDIT-QUEUE] post ${post.id.slice(0, 8)} changed since the queued edit was written`);
  throw new ConflictException({
    statusCode: 409,
    code: POST_EDIT_STALE,
    message: 'This post changed since you wrote this edit',
  });
}
