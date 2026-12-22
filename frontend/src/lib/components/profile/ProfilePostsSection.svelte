<!--
  THE POSTS OF ONE PUBLISHER, ON ITS PROFILE (owner, 2026-12-05): an association's (institution and
  campaign list alike: their own posts and what they republished, the card saying "Republie par") or
  a person's (their personal, non-anonymous posts). Only what the reader may see - the server applies
  the feed's own filters (`apps/social-service/src/posts/published-by.ts`) - newest first, no ranking
  and no pin (principle 3, docs/principes.md), one page at a time behind "Voir plus".

  NOT KEPT ON THE DEVICE, AND IT SAYS SO: the feed is drawn from a sealed local copy first, this list
  is not. A failed read never draws an empty list, which would claim the publisher published nothing,
  and it says WHAT failed, classified by type and status, never by a sentence (`readFailureOf`):
  - a transport failure (offline included): the publications need a connection, retry;
  - a 403 is the feed's own ANSWER that this reader is outside its audience (`FeedAudienceGuard`):
    the remembered verdict is corrected (`isOutsideFeedAudience`) and the section says the
    publications are not open to this account - no retry, which could never succeed;
  - any other answer (an expired session, a server fault): could not be loaded, retry.
  The parents do not mount it for a reader the remembered verdict already places outside.

  THREE WAYS TO DRAW IT (owner, 2026-12-09: with an infinite scroll nothing below it is reachable):
  - `previewLimit` + `allHref`: the profile's PREVIEW, the newest `previewLimit` posts and, only
    when the server holds more (it is asked for one extra to know), a link to the dedicated page;
  - `infinite`: the dedicated page, an IntersectionObserver sentinel asks the next page by its
    cursor (re-armed after every step, no timer), nothing is below it;
  - neither: the association page, one page at a time behind "Voir plus".
-->
<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import PostCard from '$lib/components/posts/PostCard.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { listPublishedBy, type PostEntity } from '$lib/posts/api';
  import type { ProfilePublisher } from '$lib/posts/publishedBy';
  import { currentUserId } from '$lib/stores/user';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';
  import { LoaderCircle, Lock, Newspaper, TriangleAlert, WifiOff } from '@lucide/svelte';
  import { isOutsideFeedAudience } from '$lib/posts/feedAudience';
  import { isTransportFailure } from '$lib/utils/transportFailure';
  import { refusalStatus } from '$lib/utils/apiRefusal';

  interface Props {
    /** Whose posts: an association (institution, list) by id, or a person by id. */
    publisher: ProfilePublisher;
    /** Preview mode: draw at most this many posts, then link to `allHref` when more exist. */
    previewLimit?: number;
    /** Where the full list lives (preview mode). */
    allHref?: string;
    /** The dedicated page: later pages are asked as the end of the list scrolls into view. */
    infinite?: boolean;
  }

  let { publisher, previewLimit, allHref, infinite = false }: Props = $props();

  let posts = $state<PostEntity[]>([]);
  let nextCursor = $state<string | null>(null);
  /** The first page is on its way. */
  let loading = $state(true);
  /** A later page is on its way. */
  let loadingMore = $state(false);
  /** Preview mode: the server holds posts beyond the preview, so the link to the rest is drawn. */
  let hasMore = $state(false);
  /** The element whose appearance on screen asks the next page (infinite mode). */
  let sentinel = $state<HTMLElement | null>(null);
  /** Why the last read failed, or null: nothing is claimed about the publisher. */
  let readFailed = $state<'transport' | 'outside' | 'answer' | null>(null);
  const userId = $derived(currentUserId() ?? '');

  /** Monotonic: a page that lands after the publisher changed is dropped. */
  let readToken = 0;

  /**
   * Reads one page: the first (no cursor) replaces the list, a later one appends to it. `quiet`
   * keeps the list on screen while the first page is re-read (a card was dropped from a preview).
   */
  async function readPage(cursor: string | null, quiet = false) {
    const token = cursor === null ? ++readToken : readToken;
    const who = `${publisher.kind} ${publisher.id.slice(0, 8)}`;
    Log.d('ProfilePostsSection', `${who}: reading ${cursor ? 'a later page' : 'the first page'}`);
    readFailed = null;
    if (cursor === null) loading = !quiet;
    else loadingMore = true;
    try {
      // One extra row in preview mode: that is how "there is more" is known without a count.
      const page = previewLimit
        ? await listPublishedBy(publisher, cursor, previewLimit + 1)
        : await listPublishedBy(publisher, cursor);
      if (token !== readToken) return;
      if (previewLimit) {
        hasMore = page.posts.length > previewLimit;
        posts = page.posts.slice(0, previewLimit);
        nextCursor = null;
        Log.d('ProfilePostsSection', `${who}: preview of ${posts.length}, more: ${hasMore}`);
        return;
      }
      posts = cursor === null ? page.posts : [...posts, ...page.posts];
      nextCursor = page.nextCursor;
      Log.d(
        'ProfilePostsSection',
        `${who}: ${page.posts.length} post(s), ${page.nextCursor ? 'more to read' : 'the end'}`
      );
    } catch (e) {
      if (token !== readToken) return;
      readFailed = readFailureOf(e, who);
    } finally {
      if (token === readToken) {
        loading = false;
        loadingMore = false;
      }
    }
  }

  /**
   * What a failed read IS, by type and status. Expected outcomes (offline, outside the audience, an
   * expired session the auth layer handles) are debug lines; only a server fault or an unclassified
   * failure is a warning, the visible end of something upstream.
   */
  function readFailureOf(e: unknown, who: string): 'transport' | 'outside' | 'answer' {
    if (isTransportFailure(e)) {
      Log.d('ProfilePostsSection', `${who}: not read, no connection`);
      return 'transport';
    }
    if (isOutsideFeedAudience(e)) {
      Log.d('ProfilePostsSection', `${who}: 403, the reader is outside the feed audience`);
      return 'outside';
    }
    const status = refusalStatus(e);
    if (status === 401) Log.d('ProfilePostsSection', `${who}: 401, the session ended`);
    else console.warn(`[PROFILE_POSTS] ${who}: the page was not read (status ${status}):`, e);
    return 'answer';
  }

  /**
   * WHO, as a value: the parent hands a new object on every render of its expression (a profile
   * redrawn from the device copy, then from the server), and only a different publisher re-reads.
   */
  const publisherKey = $derived(`${publisher.kind}:${publisher.id}`);

  $effect(() => {
    // Re-read when the profile changes (the same component serves the next profile).
    void publisherKey;
    untrack(() => {
      posts = [];
      nextCursor = null;
      hasMore = false;
      void readPage(null);
    });
  });

  /**
   * THE SCROLL THAT ASKS FOR MORE, RE-ARMED AFTER EVERY STEP: an observer reports transitions, and
   * a page appended below a sentinel that never left the screen is not one. Reading `loadingMore`
   * and `nextCursor` puts this effect on every step, so each ends with a fresh observation. It
   * ends on `nextCursor === null` (the server's end), never on a count, and a failed read stops it
   * until the reader presses retry.
   */
  $effect(() => {
    if (!infinite || !sentinel || !nextCursor || loadingMore || readFailed) return;
    const cursor = nextCursor;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      Log.d('ProfilePostsSection', 'the end of the list is on screen: asking the next page');
      void readPage(cursor);
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  });

  /** The card was deleted by its reader (an editor of the publisher): it leaves the list. */
  function dropPost(id: string) {
    Log.d('ProfilePostsSection', `post ${id.slice(0, 8)} dropped`);
    posts = posts.filter((p) => p.id !== id);
    // A preview holds a fixed count: re-read it so it shows the next post and the link follows
    // whether a fourth still exists, instead of drawing two with a link to a list of two.
    if (previewLimit) void readPage(null, true);
  }
</script>

<section class="space-y-4" aria-labelledby="profile-posts-heading">
  <h2 id="profile-posts-heading" class="text-text-main flex items-center gap-2 text-lg font-bold">
    <Newspaper size={20} />
    {m.profile_posts_heading()}
  </h2>

  {#if loading}
    <!-- A skeleton, as the feed draws, never a spinner: the profile above is already drawn. -->
    <div data-loading-skeleton aria-busy="true" class="space-y-3">
      <span class="sr-only">{m.profile_posts_loading()}</span>
      {#each { length: 2 } as _, i (i)}
        <div class="border-cn-border bg-cn-surface animate-pulse space-y-3 rounded-2xl border p-5">
          <div class="flex items-center gap-3">
            <div class="bg-cn-border/60 h-9 w-9 shrink-0 rounded-full"></div>
            <div class="bg-cn-border/60 h-3 w-28 rounded-full"></div>
          </div>
          <div class="bg-cn-border/50 h-3 w-5/6 rounded-full"></div>
          <div class="bg-cn-border/40 h-3 w-1/2 rounded-full"></div>
        </div>
      {/each}
    </div>
  {:else}
    {#each posts as post (post.id)}
      <svelte:boundary
        onerror={(e) =>
          console.error(
            `[PROFILE_POSTS] card ${post.id} failed to draw - the list keeps the others:`,
            e
          )}
      >
        <PostCard {post} currentUserId={userId} onDelete={() => dropPost(post.id)} />
        {#snippet failed(_error, reset)}
          <div
            class="border-cn-border bg-cn-surface text-text-muted flex items-center gap-3 rounded-2xl border border-dashed p-5 text-sm"
            role="alert"
          >
            <span>{m.posts_card_render_failed()}</span>
            <Button variant="link" class="ml-auto" onclick={reset}>
              {m.common_retry_button()}
            </Button>
          </div>
        {/snippet}
      </svelte:boundary>
    {/each}

    {#if readFailed === 'outside'}
      <div
        class="border-cn-border bg-cn-surface text-text-muted flex items-center gap-3 rounded-2xl border border-dashed p-5 text-sm"
        role="status"
        data-profile-posts-failure="outside"
      >
        <Lock size={18} class="shrink-0" />
        <span>{m.profile_posts_outside_audience()}</span>
      </div>
    {:else if readFailed}
      <div
        class="border-cn-border bg-cn-surface text-text-muted flex items-center gap-3 rounded-2xl border border-dashed p-5 text-sm"
        role="status"
        data-profile-posts-failure={readFailed}
      >
        {#if readFailed === 'transport'}
          <WifiOff size={18} class="shrink-0" />
          <span>{m.profile_posts_unavailable()}</span>
        {:else}
          <TriangleAlert size={18} class="shrink-0" />
          <span>{m.profile_posts_load_error()}</span>
        {/if}
        <Button
          variant="link"
          class="ml-auto"
          onclick={() => readPage(posts.length > 0 ? nextCursor : null)}
        >
          {m.common_retry_button()}
        </Button>
      </div>
    {:else if posts.length === 0}
      <div
        class="border-cn-border bg-cn-surface rounded-2xl border border-dashed px-6 py-10 text-center"
      >
        <Newspaper size={32} class="text-text-muted mx-auto mb-2 opacity-40" />
        <p class="text-text-muted text-sm">{m.profile_posts_empty()}</p>
      </div>
    {:else if previewLimit && hasMore && allHref}
      <div class="flex justify-center">
        <Button variant="secondary" href={allHref} data-profile-posts-all>
          {m.profile_posts_all()}
        </Button>
      </div>
    {:else if infinite && nextCursor}
      <div bind:this={sentinel} class="flex justify-center py-4" data-profile-posts-sentinel>
        {#if loadingMore}
          <LoaderCircle size={20} class="text-text-muted animate-spin" />
        {/if}
      </div>
    {:else if nextCursor}
      <div class="flex justify-center">
        <Button variant="secondary" onclick={() => readPage(nextCursor)} disabled={loadingMore}>
          {#if loadingMore}
            <LoaderCircle size={16} class="animate-spin" />
          {/if}
          {m.profile_posts_more()}
        </Button>
      </div>
    {/if}
  {/if}
</section>
