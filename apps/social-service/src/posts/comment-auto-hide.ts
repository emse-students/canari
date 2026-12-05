import type { StoredComment } from './comment-identity';

/**
 * WHAT FIVE PENDING REPORTS DO TO A COMMENT (owner, 2026-11-15, decision 17): the same threshold as a
 * post's (`AUTO_HIDE_THRESHOLD`, `moderation.service.ts`) hides it - marked `hidden: { by: 'reports' }`
 * in the `posts.comments` jsonb, written by `writeComments` under the post's lock in the transaction
 * of the report that crossed it. Not a delete (nothing is erased, no media released), and no one is
 * told: no one acted. Its replies stay; only a moderator of the comment (the platform admin, a BDE
 * moderator) may restore it - never the post's publisher (`mayRestoreComment`); the pending reports stay for review.
 *
 * Pure: returns the comments to store, or `undefined` when nothing changes - the comment is gone,
 * already hidden (a publisher's hide is not overwritten), or a moderation tombstone.
 */
export function hideAfterReports(
  comments: readonly StoredComment[],
  commentId: string,
  at: string
): StoredComment[] | undefined {
  const found = comments.find((c) => c.id === commentId);
  if (!found || found.hidden || found.removedByModeration === true) return undefined;
  return comments.map((c) => (c === found ? { ...c, hidden: { by: 'reports', at } } : c));
}
