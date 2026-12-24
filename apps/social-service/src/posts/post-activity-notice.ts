import type { EntityManager } from 'typeorm';
import { ONE_PER_POST_TYPES } from './engagement-push-cap';
import { NOTIFICATION_TYPE_CATEGORY, pushCategoryOffSql } from '../push/notification-category';
import { bellRowVisibleSql } from './post-notifications.service';

/**
 * ONE LIVE NOTIFICATION PER POST for the comments and reactions on the reader's own post (owner,
 * 2026-11-14; docs/wiki/engagement.md, "The owner's decision of 2026-11-14"): never counted by the
 * daily cap, never dropped; it ALERTS when the post had no unread bell row, and updates SILENTLY
 * while one stands. No timer: the bell's own read state decides.
 */

/** The data field carrying the per-post identity every platform replaces by. */
export const POST_ACTIVITY_COLLAPSE_PREFIX = 'post_activity_';

/** The stable identity of one post's notification: APNs collapse id, Android stable id, thread. */
export function postActivityCollapseId(postId: string): string {
  return `${POST_ACTIVITY_COLLAPSE_PREFIX}${postId}`;
}

/**
 * The ONE lock that orders every write of a reader's unread state: the claim below and the two read
 * writes (`markAllRead`, `markPostRead`). Per RECIPIENT, not per post, because `markAllRead` covers
 * every post: a read that lands first makes the next comment alert, a comment that lands first is
 * covered by the read after it - a comment is never inserted silent just after the bell was cleared.
 * A hash collision only orders two unrelated readers; it never changes an answer.
 */
export const POST_ACTIVITY_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('post_notifications_unread:' || $1, 0))`;

/**
 * The category each collapsed type's push files under, as a SQL expression over a row's `type`
 * (`NOTIFICATION_TYPE_CATEGORY`, the table chat-delivery's filing is pinned to).
 */
const ROW_CATEGORY_SQL = `(CASE type ${ONE_PER_POST_TYPES.map(
  (t) => `WHEN '${t}' THEN '${NOTIFICATION_TYPE_CATEGORY[t]}'`
).join(' ')} END)`;

/**
 * The decision and the row in ONE statement, run under {@link POST_ACTIVITY_LOCK_SQL}: the post's
 * prior UNREAD rows of the collapsed types (read in the statement's snapshot, so the row it inserts
 * is not among them), the insert, and the answer - `alert` when there was none, `others` the distinct
 * OTHER actors of the same type among them. An actor id equal to `$8` (anonymous, or an association
 * speaking - the id names nobody) counts per row.
 *
 * ONLY ROWS THE READER SEES COUNT as "the post has an unread notification", by the two predicates
 * that decide what the reader is shown:
 * - the push: with "Commentaires" off, the comments' rows are written but never pushed, so they must
 *   not silence the reactions the reader asked for (`pushCategoryOffSql`, review of #3579);
 * - the BELL: a row `bellRowVisibleSql` hides (a comment hidden by moderation, a post the reader no
 *   longer sees, comments withheld from them) is not in the bell, so the client's unread badge - the
 *   count of the rows the bell returned - does not count it either; counting it here made the next
 *   comment update silently over a bell that showed nothing unread. THE SAME FUNCTION the bell's
 *   page applies (`bellPageQuery`), never a copy.
 *
 * A FUNCTION, not a constant: `post-notifications.service` imports this module, so the predicate is
 * read from it at call time, never at load.
 *
 * `$1` recipient, `$2` post, `$3` type, `$4` actor id, `$5` actor name, `$6` text, `$7` comment id,
 * `$8` the anonymous actor id, `$9` the collapsed types.
 */
export function postActivityWriteSql(): string {
  return `WITH prior AS (
  SELECT pn.id, pn.type, pn."actorId" FROM post_notifications pn
   WHERE pn."recipientId" = $1 AND pn."postId" = $2 AND NOT pn.read AND pn.type = ANY($9::varchar[])
     AND NOT ${pushCategoryOffSql('$1::varchar', ROW_CATEGORY_SQL)}
     AND ${bellRowVisibleSql('pn')}
), written AS (
  INSERT INTO post_notifications ("recipientId", type, "postId", "actorId", "actorName", text, "commentId")
  VALUES ($1, $3, $2, $4, $5, $6, $7)
  RETURNING id
)
SELECT (SELECT count(*) FROM prior) = 0 AS alert,
       (SELECT count(DISTINCT CASE WHEN "actorId" = $8 THEN 'row:' || id::text ELSE "actorId" END)
          FROM prior
         WHERE type = $3 AND ("actorId" <> $4 OR "actorId" = $8))::int AS others,
       (SELECT id FROM written) AS id`;
}

/**
 * WHAT A NEW COMMENT IS TO THE POST'S AUTHOR (owner, 2026-11-15): a reply to THEIR comment or a
 * mention of THEM rings of its own - a `reply` / `mention` notice, never folded into the post's one
 * live notification, so it keeps its sound while the post's activity row is unread. Any other comment
 * is plain `comment` activity and keeps the fold. The discriminator is decided from the ids the
 * writer already holds (the parent comment's writer, the text's mentions), as a type: the most
 * specific wins, a reply before a mention before a comment.
 */
export type AuthorNoticeKind = 'comment' | 'reply' | 'mention';

/** The kind of notice the post's author gets for a comment, see {@link AuthorNoticeKind}. */
export function authorNoticeKind(args: {
  authorId: string;
  parentWriterId: string | null | undefined;
  /** The parent comment was written for an association the author holds (speaks for). */
  authorHoldsParentAssociation?: boolean;
  /** Lowercased, as `resolveMentionedUserIds` returns them. */
  mentionedIds: readonly string[];
}): AuthorNoticeKind {
  if (args.authorHoldsParentAssociation) return 'reply';
  if (args.parentWriterId && args.parentWriterId === args.authorId) return 'reply';
  if (args.mentionedIds.includes(args.authorId.toLowerCase())) return 'mention';
  return 'comment';
}

/** One comment or reaction row about to be written for the post's author. */
export interface PostActivityRow {
  recipientId: string;
  type: 'comment' | 'reaction';
  postId: string;
  actorId: string;
  actorName: string;
  text: string;
  commentId?: string | null;
  /** The id a masked actor carries (`ANONYMOUS_NOTIFICATION_ACTOR_ID`), counted per row. */
  anonymousActorId: string;
}

/** What the claim decided: ring or update in silence, and how many OTHER people the line names. */
export interface PostActivityVerdict {
  alert: boolean;
  others: number;
}

/**
 * Writes `row` and decides, in ONE transaction under the reader's lock, whether its push alerts.
 * Two comments arriving together are serialised by the lock: exactly one alerts.
 */
export async function writePostActivityRow(
  manager: Pick<EntityManager, 'transaction'>,
  row: PostActivityRow
): Promise<PostActivityVerdict> {
  return manager.transaction(async (tx) => {
    await tx.query(POST_ACTIVITY_LOCK_SQL, [row.recipientId]);
    const rows: { alert: boolean; others: number }[] = await tx.query(postActivityWriteSql(), [
      row.recipientId,
      row.postId,
      row.type,
      row.actorId,
      row.actorName,
      row.text,
      row.commentId ?? null,
      row.anonymousActorId,
      ONE_PER_POST_TYPES,
    ]);
    return { alert: rows[0].alert, others: rows[0].others };
  });
}

/**
 * Marks rows read under the reader's lock (`POST_ACTIVITY_LOCK_SQL`), so a claim never races it:
 * every unread row (`scope` null), the rows about one post (`{ postId }`), or exactly the named rows
 * (`{ ids }` - the reader's own only: the recipient is in the statement, so another account's id
 * matches nothing; `upTo`, when given, also reads every row created at or before it - the list was
 * opened, so the rows past the page the reader was shown go with it, and a replay only ever reads
 * rows that were already there). The last is the one every "its page was seen" event ends in.
 */
export async function markReadUnderLock(
  manager: Pick<EntityManager, 'transaction'>,
  recipientId: string,
  scope: string | { ids: string[]; upTo?: Date } | null
): Promise<void> {
  await manager.transaction(async (tx) => {
    await tx.query(POST_ACTIVITY_LOCK_SQL, [recipientId]);
    if (scope === null) {
      await tx.query(
        `UPDATE post_notifications SET read = true WHERE "recipientId" = $1 AND NOT read`,
        [recipientId]
      );
    } else if (typeof scope === 'string') {
      await tx.query(
        `UPDATE post_notifications SET read = true WHERE "recipientId" = $1 AND "postId" = $2 AND NOT read`,
        [recipientId, scope]
      );
    } else {
      await tx.query(
        `UPDATE post_notifications SET read = true WHERE "recipientId" = $1 AND id = ANY($2::uuid[]) AND NOT read`,
        [recipientId, scope.ids]
      );
      if (scope.upTo) {
        // The wire carries milliseconds and the column microseconds: a millisecond of slack keeps
        // the newest seen row itself inside the bound.
        await tx.query(
          `UPDATE post_notifications SET read = true WHERE "recipientId" = $1 AND "createdAt" < $2::timestamptz + interval '1 millisecond' AND NOT read`,
          [recipientId, scope.upTo]
        );
      }
    }
  });
}
