import { BadRequestException, Logger } from '@nestjs/common';
import type { StoredComment } from './comment-identity';

const logger = new Logger('CommentReplyTarget');

/**
 * WHICH COMMENT A REPLY ANSWERS, as stored next to its thread root.
 *
 * A reply is threaded under the thread's root comment (`parentId`), so replies to replies stay in
 * one column. The root alone cannot say WHO a reply answers, and the "in reply to" line read the
 * root's author for every reply: Bob answering Alice's reply to Carol showed "Carol". The client
 * therefore also sends the id of the comment it actually answered (`replyToId`), kept here only when
 * it is a different comment than the root and sits in the same thread.
 *
 * @returns the id to store, or `null` when the reply answers the root itself (nothing to add).
 * @throws BadRequestException when `replyToId` is not a comment of the thread `parentId` heads.
 */
export function resolveReplyToId(
  existing: readonly StoredComment[],
  parentId: string | undefined,
  replyToId: string | undefined
): string | null {
  if (!replyToId || replyToId === parentId) return null;
  const target = existing.find((c) => c.id === replyToId);
  const inThread = !!parentId && !!target && (target.parentId ?? null) === parentId;
  if (!inThread) {
    logger.warn(
      `[COMMENT-CREATE] replyToId ${replyToId.slice(0, 8)} is not in thread ${String(parentId).slice(0, 8)}: refused`
    );
    throw new BadRequestException('replyToId must be a reply of the same thread');
  }
  return replyToId;
}
