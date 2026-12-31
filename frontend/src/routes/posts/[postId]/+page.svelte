<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import { onMount, untrack } from 'svelte';
  import { goto, afterNavigate } from '$app/navigation';
  import type { PostEntity } from '$lib/posts/api';
  import PostCard from '$lib/components/posts/PostCard.svelte';
  import { currentUserId } from '$lib/stores/user';
  import { EyeOff, FileX, Share2 } from '@lucide/svelte';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';
  import { postNotifStore } from '$lib/stores/postNotifStore.svelte';
  import { page } from '$app/state';
  import { POST_COMMENT_PARAM, isRepeatNavigationToSamePage } from '$lib/posts/notificationTarget';
  import { backOriginSection, currentEntryOrigin } from '$lib/navigation/backToOrigin';
  import { postBackLabel } from '$lib/posts/postBackLabel';

  let { data }: { data: { post: Promise<PostEntity | null> } } = $props();

  /** The comment a comment, reply or mention notification opened this post at, if any. */
  const focusCommentId = $derived(page.url.searchParams.get(POST_COMMENT_PARAM) ?? undefined);

  /** Every navigation to this route while it is mounted, the same URL again included: a repeated push is an event. */
  let navigations = $state(0);
  afterNavigate((nav) => {
    // Only a navigation to the page ALREADY mounted counts: the one that mounted it runs this
    // callback too, after the card took its starting value.
    if (!isRepeatNavigationToSamePage(nav)) return;
    navigations += 1;
    Log.d('postPage', `repeat navigation #${navigations} to ${nav.to?.url.pathname}`);
  });

  /**
   * WHERE THE ARROW RETURNS TO decides its label (owner report, 2026-12-03: a post opened from a
   * conversation said "Retour aux publications"). The entry's origin is recorded by the layout's
   * `afterNavigate`, which runs BEFORE this one (registered first), so it is read here and not at
   * mount; the arrow's own decision (`backLinkTaken`) uses the same `backDecision`, so the label and
   * the destination cannot disagree.
   */
  function readOriginSection(): string | null {
    const { from, fromRouteId } = currentEntryOrigin();
    return backOriginSection(page.url.pathname + page.url.search, from, '/posts', fromRouteId);
  }
  // Read at once so the first paint carries the right label, and again after every arrival: the
  // layout records the entry's origin in its own `afterNavigate`, which can land after this read.
  let originSection = $state<string | null>(readOriginSection());
  afterNavigate(() => {
    originSection = readOriginSection();
    Log.d('postPage', `back label from origin ${originSection ?? 'none (feed)'}`);
  });
  const backLabel = $derived(postBackLabel(originSection));

  /**
   * The post once it has arrived: `undefined` while it is on its way, `null` when it is absent or
   * refused. The route's load hands over a PROMISE so the page - header, back link - opens at once and
   * a weak link shows a skeleton instead of a frozen feed (WP-NAV-1).
   */
  let post = $state<PostEntity | null | undefined>(undefined);
  $effect(() => {
    const pending = data.post;
    post = undefined;
    let live = true;
    pending.then((value) => {
      if (live) post = value;
    });
    return () => {
      live = false;
    };
  });

  const userId = $derived(currentUserId() ?? '');
  /**
   * The header's "Partager" opens the post's share sheet, the one its menu and the reel rail open
   * (user, 2026-10-23) - loaded on the first open, as there.
   */
  let ShareSheet = $state<
    typeof import('$lib/components/posts/PostShareSheet.svelte').default | null
  >(null);
  let shareOpen = $state(false);

  function openShareSheet() {
    import('$lib/components/posts/PostShareSheet.svelte')
      .then((mod) => {
        ShareSheet = mod.default;
        shareOpen = true;
      })
      .catch((e: unknown) => Log.d('postPage', `the share sheet did not load: ${String(e)}`));
  }

  // DEPENDS ON THE POST ID ONLY: `markPostRead` reads and writes the store's own `$state`, so called
  // bare it made this effect depend on its own write and re-run forever (effect_update_depth_exceeded,
  // 1.12.4). The id is read here; the call runs untracked.
  const openedPostId = $derived(post?.id);
  $effect(() => {
    const id = openedPostId;
    if (!id) return;
    void untrack(() => postNotifStore.markPostRead(id));
  });
</script>

<PageContainer>
  <PageHeader title={m.posts_page_title()} backHref="/posts" {backLabel}>
    {#snippet actions()}
      {#if post && !post.hiddenReadOnly}
        <Button
          variant="bare"
          onclick={openShareSheet}
          class="text-text-muted hover:text-text-main hover:bg-cn-border/30 inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors"
        >
          <Share2 size={13} />{m.post_share_label()}
        </Button>
      {/if}
    {/snippet}
  </PageHeader>

  {#if post === undefined}
    <!-- The page is already here; only the post is on its way. -->
    <div
      data-loading-skeleton
      class="border-cn-border bg-cn-surface animate-pulse rounded-3xl border p-5"
      role="status"
      aria-label={m.common_loading_label()}
    >
      <div class="mb-4 flex items-center gap-3">
        <div class="bg-cn-border/50 h-10 w-10 rounded-full"></div>
        <div class="bg-cn-border/50 h-3 w-32 rounded-full"></div>
      </div>
      <div class="bg-cn-border/50 mb-2 h-3 w-full rounded-full"></div>
      <div class="bg-cn-border/50 mb-2 h-3 w-5/6 rounded-full"></div>
      <div class="bg-cn-border/50 h-3 w-2/3 rounded-full"></div>
    </div>
  {:else if post}
    <!--
      The thread is a SHEET now (`PostCommentsSheet`), and it opens at once only when a notification
      named a comment: that reader came for the thread. Anyone else who followed a link to the post
      sees the post, its newest comment and the line to write one - a full-screen sheet over the
      post they came to read would be a decision made for them.
    -->
    {#if post.hiddenReadOnly}
      <!-- THE OWNER'S OWN HIDDEN POST (decision 14): readable by them alone, nothing can be done on it. -->
      <p
        role="note"
        data-hidden-read-only-banner
        class="border-cn-border bg-cn-surface text-text-muted mb-3 flex items-start gap-2 rounded-2xl border px-4 py-3 text-sm"
      >
        <EyeOff size={16} class="mt-0.5 shrink-0" aria-hidden="true" />
        {m.post_hidden_read_only_banner()}
      </p>
    {/if}
    <PostCard
      {post}
      currentUserId={userId}
      fullContent
      commentsOpen={focusCommentId !== undefined}
      {focusCommentId}
      focusNonce={navigations}
      onDelete={() => goto('/posts')}
    />
  {:else}
    <EmptyState
      layout="inline"
      titleLevel="h3"
      icon={FileX}
      iconSize={48}
      title={m.post_not_found_title()}
      description={m.post_not_found_desc()}
    />
  {/if}

  {#if ShareSheet && post}
    <ShareSheet open={shareOpen} postId={post.id} onClose={() => (shareOpen = false)} />
  {/if}
</PageContainer>
