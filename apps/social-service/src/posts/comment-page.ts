/** The longest comment, in characters. The client copy is `COMMENT_MAX_LENGTH` in `frontend/src/lib/posts/api.ts`. */
export const COMMENT_MAX_LENGTH = 2000;

/** Threads per page when the caller names none, and the most it may ask for. */
export const COMMENT_PAGE_DEFAULT = 20;
export const COMMENT_PAGE_MAX = 50;

export type CommentOrder = 'recent' | 'oldest';

/** The fields of a stored comment (`posts.comments`) the reads decide on. */
export interface StoredComment {
  id: string;
  userId?: string;
  anonymous?: boolean;
  associationId?: string | null;
  parentId?: string | null;
  /** A moderation tombstone (`comment-removal.ts`): no writer, no text. */
  removedByModeration?: boolean;
  /** A hidden comment (`comment-identity.ts`): served as a trace to most readers, so it names nobody either. */
  hidden?: unknown;
}

/**
 * Whether a reader whose blocks (either way) are `blocked` is shown this stored comment: not when
 * its writer is one of them, unless it is anonymous or an association's - filtering those on
 * `userId` would let a block probe who wrote them (the rule `blockedAuthorSql` applies to posts).
 * A moderation TOMBSTONE is always shown: it names nobody, and hiding it would take the protected
 * replies under it out of the thread and say something about who wrote what it replaced (lead's
 * review of #2999). The comment page and a comment's report both ask it; the feed's SQL twin is
 * `PostsService.postSelectBody`.
 */
export function commentShownDespiteBlocks(c: StoredComment, blocked: ReadonlySet<string>): boolean {
  return (
    c.removedByModeration === true ||
    !!c.hidden ||
    !blocked.has(c.userId ?? '') ||
    c.anonymous === true ||
    !!c.associationId
  );
}

/** The shown replies of each parent, by walking parentId links once: a reply to a reply stays in its thread. */
function visibleChildren<T extends StoredComment>(
  all: T[],
  blocked: ReadonlySet<string>
): Map<string, T[]> {
  const children = new Map<string, T[]>();
  for (const c of all) {
    if (!c.parentId || !commentShownDespiteBlocks(c, blocked)) continue;
    const list = children.get(c.parentId) ?? [];
    list.push(c);
    children.set(c.parentId, list);
  }
  return children;
}

function threadFrom<T extends StoredComment>(children: Map<string, T[]>, head: T): T[] {
  const out: T[] = [head];
  for (const child of children.get(head.id) ?? []) out.push(...threadFrom(children, child));
  return out;
}

/**
 * The ids of the comments under `rootId` that a reader with these blocks was SERVED: the page's own
 * walk, so a reply under a hidden (blocked) reply, never served, is not in it. `rootId` itself is
 * included. Used to judge what a writer saw before an owed delete (one rule, not a second copy).
 */
export function servedThreadIds<T extends StoredComment>(
  all: T[],
  rootId: string,
  blocked: ReadonlySet<string>
): Set<string> {
  const root = all.find((c) => c.id === rootId);
  if (!root) return new Set();
  return new Set(threadFrom(visibleChildren(all, blocked), root).map((c) => c.id));
}

export interface CommentPage<T extends StoredComment> {
  /** Whole threads: each top-level comment followed by every one of its descendants. */
  comments: T[];
  /** Position of the last thread head returned; pass it back as `cursor` for the next page. */
  nextCursor: number | null;
  hasMore: boolean;
}

/**
 * Cuts one page of WHOLE THREADS out of the stored comment array.
 *
 * A page never splits a thread - a reply is useless without its parent - so the unit is the
 * top-level comment and its descendants. The cursor is the array POSITION of a thread head
 * (stable, because comments are only appended or removed whole), exclusive: `recent` walks to
 * lower positions, `oldest` to higher ones. A comment by a blocked account is dropped (unless it is
 * anonymous or an association's), and so is the whole thread under a blocked head, since the reader would see replies to nothing.
 */
export function pageComments<T extends StoredComment>(
  all: T[],
  opts: { cursor?: number | null; limit?: number; order?: CommentOrder; blockedIds?: string[] }
): CommentPage<T> {
  const order = opts.order ?? 'recent';
  const limit = Math.min(Math.max(opts.limit ?? COMMENT_PAGE_DEFAULT, 1), COMMENT_PAGE_MAX);
  const blocked = new Set(opts.blockedIds ?? []);
  const visible = (c: T) => commentShownDespiteBlocks(c, blocked);

  const heads: { c: T; pos: number }[] = [];
  all.forEach((c, pos) => {
    if (!c.parentId && visible(c)) heads.push({ c, pos });
  });
  if (order === 'recent') heads.reverse();

  const cursor = opts.cursor;
  const rest =
    cursor === null || cursor === undefined
      ? heads
      : heads.filter((h) => (order === 'recent' ? h.pos < cursor : h.pos > cursor));
  const slice = rest.slice(0, limit);

  const children = visibleChildren(all, blocked);
  const thread = (head: T): T[] => threadFrom(children, head);

  return {
    comments: slice.flatMap((h) => thread(h.c)),
    nextCursor: slice.length > 0 ? slice[slice.length - 1].pos : null,
    hasMore: rest.length > slice.length,
  };
}
