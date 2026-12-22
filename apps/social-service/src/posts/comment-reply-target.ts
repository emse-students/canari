import { BadRequestException, Logger } from '@nestjs/common';
import type { StoredComment } from './comment-identity';
import { postAreaRefusal } from '../common/post-refusal-codes';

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
 * @returns the id to store, or `null` when the reply answers the root itself, or when the answered
 * comment no longer exists (a logged downgrade: the reply posts under the root).
 * @throws BadRequestException when `replyToId` names a comment that EXISTS in another thread.
 */
export function resolveReplyToId(
  existing: readonly StoredComment[],
  parentId: string | undefined,
  replyToId: string | undefined
): string | null {
  if (!replyToId || replyToId === parentId) return null;
  const target = existing.find((c) => c.id === replyToId);
  if (!target) {
    // GONE between the tap and the send (deleted, a cascade, a queued reply retried later): the
    // reply is still valid, so it posts under the root; a 400 here would fail every Retry.
    logger.warn(
      `[COMMENT-CREATE] replyToId ${replyToId.slice(0, 8)} no longer exists: posted under the root`
    );
    return null;
  }
  if (!parentId || (target.parentId ?? null) !== parentId) {
    logger.warn(
      `[COMMENT-CREATE] replyToId ${replyToId.slice(0, 8)} is not in thread ${String(parentId).slice(0, 8)}: refused`
    );
    throw new BadRequestException(postAreaRefusal('COMMENT_REPLY_TARGET_INVALID'));
  }
  return replyToId;
}
