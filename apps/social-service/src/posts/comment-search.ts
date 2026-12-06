/**
 * THE COMMENT SEARCH'S SQL FRAGMENTS AND SHAPES (owner, 2026-11-25; universal search, `1.9.0`).
 * Comments are stored as a JSONB array on their post (`posts.comments`), so a search walks the
 * array with `jsonb_array_elements` under the audience of the post the comment sits under
 * (`PostsService.searchComments`).
 */

/** What the SELECT of the comment search returns, as the driver hands it back. */
export interface CommentSearchRow {
  postId: string;
  commentId: string;
  text: string;
  createdAt: string | null;
}

/**
 * One comment hit. IT NAMES NOBODY: no `userId`, no name - an anonymous comment or an association's
 * must not be reachable through who wrote it, and the universal search draws no face for one.
 */
export interface CommentSearchHit {
  postId: string;
  commentId: string;
  text: string;
  createdAt: string | null;
}

/**
 * THE FEED'S OWN BLOCK RULE FOR ONE COMMENT, stated once (`PostsService.postSelectBody` counts and
 * windows with it, the comment search filters with it): a comment is shown unless its writer is one
 * of the reader's blocked accounts - except an anonymous one, an association's, a moderation
 * tombstone or a hidden one, which name nobody (filtering those on `userId` would make a block a
 * de-anonymisation probe). `blockedParam` is the 1-based placeholder holding the blocked ids, null
 * when there are none (then every comment passes). The comment is the row alias `elem`.
 */
export function commentShownSql(blockedParam: number | null): string {
  return blockedParam === null
    ? 'TRUE'
    : `(COALESCE(elem->>'userId', '') <> ALL($${blockedParam}::text[])
             OR elem->>'anonymous' = 'true' OR COALESCE(elem->>'associationId', '') <> ''
             OR elem->>'removedByModeration' = 'true' OR elem->'hidden' IS NOT NULL)`;
}

/**
 * WHAT A SEARCH MAY MATCH: a comment the feed would show ({@link commentShownSql}) that is neither a
 * moderation tombstone (it has no text) nor hidden (its text is served only to who may restore it
 * and to its writer, so a search never offers it).
 */
export function commentSearchableSql(blockedParam: number | null): string {
  return `${commentShownSql(blockedParam)}
         AND COALESCE(elem->>'removedByModeration', '') <> 'true'
         AND elem->'hidden' IS NULL`;
}

/** Escapes `\`, `%` and `_` so typed words are matched literally by `LIKE ... ESCAPE '\'`. */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, '\\$&');
}
