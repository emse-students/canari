/**
 * THE POSTS OF ONE PUBLISHER, ON ITS PROFILE (owner, 2026-12-05): an association's (institution and
 * campaign list alike) or a person's, newest first, only what the reader may see - the server
 * applies the feed's own filters (`apps/social-service/src/posts/published-by.ts`). No ranking and
 * no pin (principle 3, docs/principes.md). The page is a keyset: `nextCursor` names where the next
 * page starts, null on the last one.
 */

/** Whose profile the list is for. */
export type ProfilePublisher = { kind: 'association'; id: string } | { kind: 'person'; id: string };

/** The default page size of a profile's posts. */
export const PUBLISHED_BY_PAGE = 10;

/**
 * How many posts a profile PREVIEWS (owner, 2026-12-09): an infinite scroll hides what is below it,
 * so the profile shows the newest few and links to the dedicated page that lists them all.
 */
export const PROFILE_POSTS_PREVIEW = 3;

/** The query string of `GET /api/posts/published-by` for one page. */
export function publishedByQuery(
  publisher: ProfilePublisher,
  opts: { cursor?: string | null; limit?: number; withReplays?: boolean } = {}
): string {
  const p = new URLSearchParams();
  p.set(publisher.kind === 'association' ? 'associationId' : 'authorId', publisher.id);
  p.set('limit', String(opts.limit ?? PUBLISHED_BY_PAGE));
  if (opts.cursor) p.set('cursor', opts.cursor);
  if (opts.withReplays) p.set('withReplays', 'true');
  return p.toString();
}
