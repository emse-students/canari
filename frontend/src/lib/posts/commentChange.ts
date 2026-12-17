import type { CommentDeleteAnswer, PostComment, PostEntity } from '$lib/posts/api';

/**
 * A POST'S COMMENT COUNT, AND ONE WRITE OF ITS THREAD AS A CHANGE (not as a list).
 *
 * A feed row carries only its newest comments (the server's `LIMIT 20`) and the real total in
 * `commentCount`, so the number a reader is told can never be `comments.length`: a post of 57
 * comments read "20". And a surface announcing a write to another (`publishPostComments`) cannot
 * hand over its LIST: the reel viewer's copy is a feed row, so a card holding the whole thread
 * would collapse to ~21 rows, and a comment written on the card a moment before could vanish. It
 * hands over what CHANGED - a row upserted, rows removed - and each surface applies it to its own
 * copy, which never shrinks except by an explicit removal.
 */

/** One write of a thread: a row added or replaced, or rows deleted, with what it does to the count. */
export type CommentChange =
  | { kind: 'upsert'; comment: PostComment }
  | { kind: 'remove'; ids: string[]; count: number };

/**
 * How many comments the post carries: the server's total when it sent one, never fewer than the
 * rows held (a server older than the field sends none). A moderation tombstone is held as a row of
 * the thread but is not a comment, so it counts on neither side (the server's total excludes it).
 */
export function commentCountOf(post: Pick<PostEntity, 'comments' | 'commentCount'>): number {
  const held = (post.comments ?? []).filter((c) => c.removedByModeration !== true).length;
  return Math.max(post.commentCount ?? 0, held);
}

/** `post` with its count moved by `delta` - left absent when the server never sent one. */
export function withCommentCountDelta(post: PostEntity, delta: number): PostEntity {
  if (post.commentCount === undefined || post.commentCount === null) return post;
  return { ...post, commentCount: Math.max(0, post.commentCount + delta) };
}

/**
 * `post` with `change` applied to its own copy of the thread. An upsert of a row it does not hold
 * adds it and counts it; of one it holds, replaces it. A removal takes the named rows and their
 * replies, and moves the count by what the writer removed.
 */
export function applyCommentChange(post: PostEntity, change: CommentChange): PostEntity {
  const comments = post.comments ?? [];
  if (change.kind === 'upsert') {
    const held = comments.some((c) => c.id === change.comment.id);
    const next = held
      ? comments.map((c) => (c.id === change.comment.id ? change.comment : c))
      : [...comments, change.comment];
    // A tombstone is held as a row but never counted (`commentCountOf`).
    const counted = !held && change.comment.removedByModeration !== true;
    return withCommentCountDelta({ ...post, comments: next }, counted ? 1 : 0);
  }
  const gone = new Set(change.ids);
  const next = comments.filter((c) => !gone.has(c.id) && !(c.parentId && gone.has(c.parentId)));
  return withCommentCountDelta({ ...post, comments: next }, -change.count);
}

/**
 * `rootId` and every row under it, at any depth, among `rows`: what a server older than the
 * moderation tombstone took on a delete. Survives a cycle in stored parent ids.
 */
export function withDescendants(rows: readonly PostComment[], rootId: string): Set<string> {
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a lookup local to this call, never observed
  const taken = new Set<string>([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of rows) {
      if (c.parentId && taken.has(c.parentId) && !taken.has(c.id)) {
        taken.add(c.id);
        grew = true;
      }
    }
  }
  return taken;
}

/** What a comment's delete answer means for a thread: the rows gone, the tombstones kept, the count. */
export interface DeleteEffect {
  gone: string[];
  tombstones: PostComment[];
  /** How many COUNTED comments left the thread. */
  count: number;
  /** True when the server was older than the answer (`removedIds` absent): the subtree was guessed. */
  skewed: boolean;
}

/**
 * Reads the server's answer to a delete into one effect, so the thread that asked and the owed-write
 * handler that replays it after a kill apply THE SAME rule. The server decides, level by level, what
 * goes and what stays as a moderation tombstone; only a server older than that answer is guessed at
 * (it took the whole subtree), which the caller logs as version skew.
 */
export function deleteEffectOf(
  answer: CommentDeleteAnswer,
  rows: readonly PostComment[],
  commentId: string
): DeleteEffect {
  const gone = answer.removedIds ?? [...withDescendants(rows, commentId)];
  const tombstones = answer.tombstones ?? [];
  return {
    gone,
    tombstones,
    count: answer.countedOut ?? gone.length,
    skewed: !answer.removedIds,
  };
}
