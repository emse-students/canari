import type { PostKind } from './reel.constants';

/**
 * The values `GET /api/posts?feed=` accepts. The TABS of the feed: `all` is "Campus" ("Mon espace"
 * until 1.6.9), `foryou` is "Pour toi" (ranked, `for-you-feed.ts`), `associations`, and the
 * promo/formation browse `custom`. `followed` is the chronological "Suivis" that Pour toi replaced
 * in 1.6.9, kept unchanged for installed clients (docs/wiki/legacy-compatibility.md). `reels` is NOT a
 * tab: it is the CanaReels viewer's list (docs/wiki/frontend/modules/reels.md, "The CanaReels
 * entry", point 3) - every reel the reader may see, the union of the three tabs, read with the WHOLE
 * visibility predicate (`postVisibleToViewerSql`, no disjunct turned off).
 */
export const LIST_POST_FEEDS = [
  'all',
  'followed',
  'foryou',
  'custom',
  'associations',
  'reels',
] as const;

/** One of {@link LIST_POST_FEEDS}. */
export type ListPostsFeed = (typeof LIST_POST_FEEDS)[number];

/** What a list request resolves to: the feed the service runs, and whether a legacy shape asked it. */
export interface ResolvedListFeed {
  feed: ListPostsFeed;
  /** True when an installed client's `kind=reel` with no feed (or `all`) was read as `reels`. */
  legacyViewerShape: boolean;
}

/**
 * Reads the feed a list request asks for, `all` when it names none.
 *
 * LEGACY SHIM (docs/wiki/legacy-compatibility.md, "`feed=all&kind=reel` read as the viewer list"):
 * every installed client up to 1.6.x asks the viewer's list as `kind=reel` with NO `feed` (the client
 * drops `feed=all` from the URL), which used to run the "Mon espace" arm - filtered by spaces, so a
 * reel the reader may see only as an accepted follower, or through a member repost, never reached
 * the viewer. Since 1.2.9 no tab sends `kind` (the filtered-feed mode was deleted, reels.md point 5),
 * so `kind=reel` on `all` is the viewer and nothing else: it is read as `reels`.
 */
export function resolveListFeed(
  feed: ListPostsFeed | undefined,
  kind: PostKind | undefined
): ResolvedListFeed {
  const asked = feed ?? 'all';
  if (asked === 'all' && kind === 'reel') return { feed: 'reels', legacyViewerShape: true };
  return { feed: asked, legacyViewerShape: false };
}

/** What `PostsService.listPosts` is asked: one page of one feed, for one reader. */
export interface ListPostsParams {
  limit: number;
  offset: number;
  feed: ListPostsFeed;
  viewerUserId?: string;
  isAdmin?: boolean;
  promo?: number;
  formation?: string;
  /** Restricts the page to one kind; absent means posts AND reels. Always `reel` on `reels`. */
  kind?: PostKind;
  /** With `kind: 'reel'`, the full-screen posts come too: pictures and videos only, a link allowed (`full-screen-post-sql.ts`). */
  multiMedia?: boolean;
  /** A live replay comes too; never without it (docs/wiki/live-replays.md). */
  withReplays?: boolean;
  /** The CanaReels viewer only: ranked like Pour toi (`for-you-feed.ts`) rather than newest first. */
  ranked?: boolean;
  /** A ranked list only: the ranking a later page is a slice of (`for-you-feed.ts`); absent ranks anew. */
  asOf?: string;
  /** A ranked list's tail only: the last tail row served (`feedCursor`), read below. */
  cursor?: string;
}

/** The kind a page is narrowed to: `reel` on the viewer's list whatever was asked, else the request's. */
export function listKind(params: Pick<ListPostsParams, 'feed' | 'kind'>): PostKind | undefined {
  return params.feed === 'reels' ? 'reel' : params.kind;
}

/**
 * The feeds an admin may read AS a member ("Voir en tant que"): the chronological ones. Never
 * `foryou`, and never the ranked CanaReels list: a ranked first page WRITES its snapshot, and the
 * tool writes nothing (owner, 2026-12-17: no trace).
 */
export const VIEW_AS_FEEDS = ['all', 'followed', 'custom', 'associations', 'reels'] as const;

/** One of {@link VIEW_AS_FEEDS}. */
export type ViewAsFeed = (typeof VIEW_AS_FEEDS)[number];

/**
 * Which doors of the visibility predicate a feed leaves OUT, in the one place the feed arms and the
 * "why is it visible" reasons both read (`postVisibilityDoors`): "Tout" and the promo browse are
 * feeds of spaces (no follower door, decision 5), "Associations" leaves the member-repost door to
 * Suivis (WP-F6), Suivis and the CanaReels viewer ask the whole predicate.
 */
export function feedVisibilityOpts(feed: ListPostsFeed): {
  followers?: false;
  memberReposts?: false;
} {
  if (feed === 'all' || feed === 'custom') return { followers: false };
  if (feed === 'associations') return { memberReposts: false };
  return {};
}

/**
 * The door names a "Voir en tant que" row may show. On an ANONYMOUS post every personal door (the
 * author's own, a shared space, a follow, a repost, a carrier) tells the admin who the hidden writer
 * is or whom the member follows, so the writer's identity would leak through the reasons: the doors
 * collapse to the one neutral name `anonymous`, kept only when some door does open the post.
 */
export function viewAsReasonsFor(
  anonymous: boolean | null | undefined,
  reasons: string[]
): string[] {
  // `posts.anonymous` is NOT NULL; anything but a plain false is still treated as unknown (fail closed).
  if (anonymous === false) return reasons;
  return reasons.length > 0 ? ['anonymous'] : [];
}
