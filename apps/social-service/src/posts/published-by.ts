/**
 * THE POSTS OF ONE PUBLISHER, ON ITS PROFILE (owner, 2026-12-05: *"sur le profil d'une asso / de
 * quelqu'un : voir tous les posts de cette entite qu'on peut voir"*). Which rows belong to the
 * publisher, and where each one sits in its list - and nothing about who may read them: that is the
 * feed's own filter set (`PostsService.readableByReaderSql`), applied unchanged beside this.
 *
 * - AN ASSOCIATION (an institution and a campaign list alike: they are rows of `associations`) is
 *   what it publishes AND what it republishes - the Associations feed's own admission
 *   (`inAssociationsFeedSql`), narrowed to this one association: a republication counts only when
 *   the reader sees the association and it is not archived (`republishedForViewerSql`). A carried
 *   post sits at the date this association republished it, as it does in that feed, and its card
 *   says "Republie par" from `republishedBy`, which every list row already carries.
 * - A PERSON is their PERSONAL, non-anonymous posts (`personalPostsOfSql`, the search filter's own
 *   definition): an association's post stores the officer as `authorId`, and listing it under the
 *   officer would name who typed it - the one fact the feed never shows. Their member reposts
 *   (WP-F6) are NOT listed: a repost is a reach to the reposter's FOLLOWERS, and its card names a
 *   reposter only to them (`repostedBy`), so a profile listing them would name the reposter to
 *   every reader of the post.
 *
 * NO RANKING, NO PIN (principle 3, docs/principes.md): newest first and nothing else. The page is
 * a KEYSET on (placement instant, id), never an offset over a set that moves while it is read.
 */
import { personalPostsOfSql } from './post-search-filters';
import { republishedForViewerSql } from './republished-feed-sql';

/** Whose profile the list is for. */
export type PublishedBy = { kind: 'association'; id: string } | { kind: 'person'; id: string };

/** The alias of an association's candidate set ({@link publishedBySql}). */
const OWN = 'pb_own';

/**
 * The rows of `publisher`: `join` (after `FROM posts`, empty for a person), `admitted` (for a
 * `WHERE`) and the instant each row is placed at (`at`). `bind` pushes a value and returns its
 * `$n`; `viewerUserId` is the reader, bound only where the clause reads it (a placeholder no clause
 * reads has no type, and PostgreSQL refuses the statement).
 *
 * AN ASSOCIATION'S ROWS COME FROM AN INDEXED SET, never from a predicate over every post (review of
 * #4468): its own posts (`posts."associationId"`, indexed) and the posts it republished
 * (`post_republications`, indexed on the association), one row each - the second branch leaves out a
 * post of its own it would also carry, so a post is never listed twice. The set is JOINED, so the
 * planner reads two index ranges and never scans `posts`; a carried row still counts only through
 * `republishedForViewerSql` (the reader sees the association, it is not archived), the Associations
 * feed's own rule. A carried row is placed at THIS association's republication, read from the set
 * rather than by a subquery per row.
 */
export function publishedBySql(
  publisher: PublishedBy,
  bind: (value: unknown) => string,
  viewerUserId: string
): { join: string; admitted: string; at: string } {
  if (publisher.kind === 'person') {
    return {
      join: '',
      admitted: personalPostsOfSql(bind(publisher.id)),
      at: 'posts."publishedAt"',
    };
  }
  const id = bind(publisher.id);
  const viewer = bind(viewerUserId);
  const among = bind([publisher.id]);
  return {
    join: `JOIN (
         SELECT p.id AS "postId", p."publishedAt" AS at, false AS carried
           FROM posts p WHERE p."associationId" = ${id}::uuid
         UNION ALL
         SELECT pr."postId", pr."republishedAt", true
           FROM post_republications pr
          WHERE pr."associationId" = ${id}::uuid
            AND NOT EXISTS (SELECT 1 FROM posts po
                             WHERE po.id = pr."postId" AND po."associationId" = ${id}::uuid)
       ) ${OWN} ON ${OWN}."postId" = posts.id`,
    admitted: `(NOT ${OWN}.carried OR ${republishedForViewerSql(viewer, among)})`,
    at: `GREATEST(posts."publishedAt", ${OWN}.at)`,
  };
}
