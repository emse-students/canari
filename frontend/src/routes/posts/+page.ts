import { redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import { internalPath } from '$lib/utils/internalPath';
import { Log } from '$lib/utils/Log';
import { searchPagePath } from '$lib/search/searchPagePath';
import { listPosts, DEFAULT_POST_FEED, parsePostFeed } from '$lib/posts/api';
import { settings } from '$lib/stores/settingsStore.svelte';
import type { PageLoad } from './$types';
import { isOutsideFeedAudience, redirectIfNotFeedAudience } from '$lib/posts/feedAudience';
import { FEED_FIRST_PAGE_SIZE } from '$lib/posts/feedPageSize';
import { dropRetiredFeedKind } from '$lib/posts/retiredFeedKind';
import { currentUserId } from '$lib/stores/userState.svelte';
import { ensureBlocksLoaded } from '$lib/follows/followState.svelte';

export const load: PageLoad = async ({ url }) => {
  // THE SEARCH HAS A PAGE OF ITS OWN (owner, 2026-12-08). `/posts?q=words` is the URL the SEO
  // `SearchAction` advertised and `/posts?search=1` the header's old magnifier: both are forwarded to
  // `/search` BEFORE anything of the feed is asked for, so a deep link lands on the page directly, with
  // no feed drawn first and no request wasted. A legacy shim with a removal condition:
  // docs/wiki/legacy-compatibility.md#the-feed-address-forwards-a-search-link-to-search-2026-12-08
  const searchTarget = searchPagePath(url);
  if (searchTarget) {
    Log.d('POSTS', 'a search link on the feed address is forwarded to the search page');
    redirect(307, resolve(internalPath(searchTarget)));
  }

  // THE URL WINS, THEN THE REMEMBERED TAB, THEN THE DEFAULT (user, 2026-09-10: *"L'onglet du fil
  // doit survivre a une autre session"*). The order is the whole design: a link someone was sent
  // names its own feed and must not be overridden by what this reader last looked at, while an
  // address bare of `?feed=` is a reader arriving at the page rather than at a post.
  //
  // Reading `localStorage` inside `load` is safe HERE and would not be in general: this route
  // tree is `ssr = false` (`routes/+layout.ts`), so `load` only ever runs in the browser and the
  // value is there synchronously - no hydration flash, and no first paint on the wrong tab.
  //
  // Both sources are strings from outside the program and are narrowed the same way.
  const feed =
    parsePostFeed(url.searchParams.get('feed')) ??
    parsePostFeed(settings.preferredPostFeed) ??
    DEFAULT_POST_FEED;
  const promoStr = url.searchParams.get('promo');
  const promoParsed = promoStr !== null && promoStr !== '' ? parseInt(promoStr, 10) : undefined;
  const promo = promoParsed !== undefined && Number.isFinite(promoParsed) ? promoParsed : undefined;
  const formation = url.searchParams.get('formation')?.trim() || undefined;
  // The 1.2.9 alphas' CanaReels filter choice: nothing reads it any more (`retiredFeedKind.ts`).
  dropRetiredFeedKind();

  // THE REQUEST IS ISSUED BEFORE THE AUDIENCE GATE, NOT BEHIND IT. The gate used to be awaited
  // here, so the posts promise did not exist - and therefore had not left the device - until a
  // `GET /api/users/me` came back. Two full latencies to first paint where one was owed, on the
  // tab a reader switches to most. The gate is a redirect and not an authorization
  // (`$lib/posts/feedAudience`), so nothing is disclosed by asking early; a reader who does get
  // sent away leaves one wasted GET behind, once, on the only visit where it can happen.
  const posts = listPosts({ limit: FEED_FIRST_PAGE_SIZE, feed, promo, formation });
  // Attach a handler so a refused fetch is not an unhandled rejection on the redirect path. The
  // promise itself is still handed over, so `{#await}` sees the same failure it always did.
  posts.catch((err) => void isOutsideFeedAudience(err));
  // THE READER'S BLOCKS LEAVE WITH THE FEED, not after it (weak-network audit, C2). Every card's
  // follow chip draws nothing until that list is known, and the chips used to ask for it only when
  // they mounted - one round trip behind the posts, for a read that needs nothing from them. The
  // list is cached for the session, so a later chip joins this read.
  if (currentUserId()) ensureBlocksLoaded();

  if (await redirectIfNotFeedAudience()) return;

  return {
    posts,
    feedParams: { feed, promo, formation },
  };
};
