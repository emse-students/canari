import { getPost, type PostEntity } from '$lib/posts/api';
import type { SeoMeta } from '$lib/seo/types';
import type { PageLoad } from './$types';
import { swallowed, routineFailure } from '$lib/utils/swallowed';

export const load: PageLoad = async ({ params }) => {
  // THE POST IS A PROMISE HANDED TO THE PAGE, NOT AWAITED HERE (WP-NAV-1). Awaited, the click on a
  // post in the feed did nothing visible until the GET answered - up to the 20 s read deadline on a
  // weak link - with the reader still looking at the feed. The page now opens at once with its header
  // and a skeleton and fills in when the post arrives.
  //
  // NO FEED-AUDIENCE REDIRECT HERE (owner, 2026-12-23): a post opens by its link for any signed-in
  // account its public admits, a staff member with no space and no membership included, and that
  // account is outside the FEED'S audience by definition. The server's by-id read is the one verdict
  // (docs/wiki/decisions/2026-12-23/posts-open-by-link.md); the feed route keeps its own gate.
  //
  // A refusal is not distinguished from an absent post on purpose: the page shows its "not found"
  // state rather than a hard 404, and it has done so since this route existed.
  const post: Promise<PostEntity | null> = getPost(params.postId).catch((e: unknown) => {
    // The page renders "not found" for both; the line keeps the cause (a refusal or a lost link).
    swallowed('[POST]', `read of post ${params.postId.slice(0, 8)}`, 'w', routineFailure)(e);
    return null;
  });

  // The title and path are known without the post. The description used to be cut from its text; this
  // route is `ssr = false` and behind sign-in, so no crawler or link preview ever read it.
  const seo: SeoMeta = {
    title: 'Publication',
    description: 'Publication sur le fil social Canari.',
    path: `/posts/${params.postId}`,
    ogType: 'article',
  };

  return { post, seo };
};
