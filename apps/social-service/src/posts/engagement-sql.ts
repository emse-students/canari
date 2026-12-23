import { postVisibleToUserSql } from '../spaces/reader-spaces';

/**
 * HOW MANY DISTINCT ACCOUNTS ENGAGED WITH A POST, as SQL over a `posts` row: the reactors (the keys
 * of `posts.reactions`) and the comment writers (`posts.comments[*].userId`), its author excluded.
 * ONE definition for what makes a post popular (a suggested post, engagement WP-7) and what makes it
 * take off (a campus trend, WP-10, and the production reading R1 of docs/wiki/engagement.md).
 *
 * A comment's `userId` is its writer's REAL id whatever it says it is (`comment-identity.ts`), so an
 * anonymous comment or one written as an association still counts its writer once - only a NUMBER
 * leaves this expression, never an id.
 */
export function engagedAccountsSql(post: string, audienceOnly = false): string {
  // `audienceOnly` (the campus trend, 2026-12-23): leave out an engager who is a known account OUTSIDE
  // the post's AUDIENCE (the native predicate, grants included, no link door), so a reader who holds
  // the post by its link never takes it past the trend threshold - the link widens no count and no
  // announcement. An id with no account row stays counted, as it always was.
  const inAudience = audienceOnly
    ? ` AND NOT EXISTS (SELECT 1 FROM users eng_u WHERE eng_u.id = eng_x
        AND NOT ${postVisibleToUserSql(post, 'eng_u', { readGrants: true })})`
    : '';
  return `(SELECT count(DISTINCT eng_x) FROM (
      SELECT jsonb_object_keys(CASE WHEN jsonb_typeof(${post}.reactions) = 'object'
                                    THEN ${post}.reactions ELSE '{}'::jsonb END) AS eng_x
      UNION
      SELECT eng_c->>'userId' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${post}.comments) = 'array'
                                                             THEN ${post}.comments ELSE '[]'::jsonb END) eng_c
    ) eng_s WHERE eng_x IS NOT NULL AND eng_x <> ${post}."authorId"${inAudience})`;
}

/**
 * A SQL boolean: account `user` (a SQL expression) shares its activity - "Partager mon activité",
 * engagement decision 9 - which today means a campus trend may NAME it to its accepted followers as
 * someone who liked the post. OFF UNTIL TURNED ON ("Nos principes", owner 2026-11-10, principle 1:
 * privacy wins): only a `user_activity_settings` row saying `true` shares; no row does not. THE ONE
 * predicate every reader of the setting asks - the trend's naming at the send
 * (`campusTrendNamedSql`), the bell's re-check at the read (`resolveTrendLikedBy`) and the setting's
 * own route (`ActivitySettingsService.read`).
 */
export function sharesActivitySql(user: string): string {
  return `EXISTS (SELECT 1 FROM user_activity_settings sa_s
                   WHERE sa_s."userId" = ${user} AND sa_s."shareActivity")`;
}

/**
 * THE REACTIONS A TREND MAY SAY "AIMÉE" OF: the two whose meaning is liking (the lead's reading of
 * the owner's sentence, 2026-11-10). A followed account is named only for one of these, and
 * "et 9 autres" counts only these - a "Rire" or a "Marteau" is not a like.
 */
export const TREND_LIKE_REACTIONS = ["J'aime", "J'adore"] as const;

/** {@link TREND_LIKE_REACTIONS} as a SQL list, quotes doubled: the send path (`campusTrendNamedSql`) and the bell's
 * re-check at the read (`resolveTrendLikedBy`) read the same list. */
export const TREND_LIKES_SQL = TREND_LIKE_REACTIONS.map((r) => `'${r.replace(/'/g, "''")}'`).join(
  ', '
);
