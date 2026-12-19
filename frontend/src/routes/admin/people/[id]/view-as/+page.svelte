<script lang="ts">
  /**
   * `/admin/people/[id]/view-as`: "Voir en tant que" (owner, 2026-12-19, decision
   * docs/wiki/decisions/2026-12-19/admin-view-as-no-trace.md). A platform admin reads the feeds as this
   * member's audience draws them. READ-ONLY: rows carry no action bar and no control writes anything.
   * NO TRACE: the member's id is neither logged nor stored; it lives in this address and the one GET.
   * The server guards the endpoint (global admin); the check below only spares drawing a screen that
   * would answer 403.
   */
  import { onMount, untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { Eye } from '@lucide/svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
  import { postAuthorName } from '$lib/posts/postAuthorName';
  import {
    VIEW_AS_FEEDS,
    VIEW_AS_PAGE_SIZE,
    feedLabel,
    fetchViewAsPage,
    reasonLabel,
    type ViewAsFeed,
    type ViewAsPost,
  } from '$lib/admin/viewAs';
  import { isGlobalAdmin } from '$lib/stores/user';
  import { exactDate } from '$lib/utils/time';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  const id = $derived(page.params.id ?? '');
  let allowed = $state(false);
  let feed = $state<ViewAsFeed>('all');
  let posts = $state<ViewAsPost[]>([]);
  let loading = $state(false);
  let failed = $state(false);
  let more = $state(false);

  const items = $derived(VIEW_AS_FEEDS.map((key) => ({ key, label: feedLabel(key) })));

  async function load(offset: number) {
    loading = true;
    const rows = await fetchViewAsPage(id, feed, offset);
    loading = false;
    if (rows === null) {
      failed = true;
      return;
    }
    failed = false;
    posts = offset === 0 ? rows : [...posts, ...rows];
    more = rows.length === VIEW_AS_PAGE_SIZE;
  }

  function select(next: ViewAsFeed) {
    Log.d(`admin.viewAs feed -> ${next}`);
    feed = next;
    posts = [];
    more = false;
    void load(0);
  }

  onMount(() => {
    if (!isGlobalAdmin()) {
      Log.d('admin.viewAs refused: not a global admin');
      void goto(resolve('/'));
      return;
    }
    allowed = true;
    untrack(() => void load(0));
  });
</script>

<PageHeader title={m.admin_viewas_title()} subtitle={m.admin_viewas_subtitle()} />

{#if allowed}
  <div class="space-y-4">
    <div
      class="bg-accent/10 text-text-main flex items-center gap-2 rounded-xl p-3 text-sm"
      role="status"
      data-testid="admin-viewas-banner"
    >
      <Eye size={16} class="shrink-0" />
      <span>{m.admin_viewas_banner()}</span>
    </div>

    <SegmentedControl
      {items}
      value={feed}
      onSelect={select}
      label={m.admin_viewas_feeds_label()}
      tone="yellow"
      idPrefix="admin-viewas-feed-"
    />

    {#if failed}
      <p class="text-red-err text-sm" data-testid="admin-viewas-error">
        {m.admin_viewas_load_error()}
      </p>
    {:else if !loading && posts.length === 0}
      <p class="text-text-muted text-sm" data-testid="admin-viewas-empty">
        {m.admin_viewas_empty()}
      </p>
    {/if}

    <ul class="space-y-3">
      {#each posts as post (post.id)}
        <li
          class="bg-surface border-border space-y-2 rounded-xl border p-3"
          data-testid="admin-viewas-post"
        >
          <div class="text-text-muted flex flex-wrap items-center gap-x-2 text-xs">
            <span class="text-text-main font-semibold">{postAuthorName(post)}</span>
            <span>{exactDate(post.publishedAt ?? post.createdAt)}</span>
          </div>
          {#if post.markdown}
            <p class="text-text-main line-clamp-4 text-sm whitespace-pre-line">{post.markdown}</p>
          {/if}
          {#if (post.media?.length ?? 0) > 0}
            <p class="text-text-muted text-xs">
              {m.admin_viewas_media_count({ count: post.media.length })}
            </p>
          {/if}
          <p class="text-xs" data-testid="admin-viewas-reasons">
            <span class="text-text-muted">{m.admin_viewas_reasons_label()}</span>
            {#if (post.viewAsReasons ?? []).length === 0}
              <span class="text-text-main">{m.admin_viewas_reasons_none()}</span>
            {:else}
              <span class="text-text-main"
                >{(post.viewAsReasons ?? []).map(reasonLabel).join(' · ')}</span
              >
            {/if}
          </p>
        </li>
      {/each}
    </ul>

    {#if more}
      <Button variant="secondary" class="min-h-11" onclick={() => void load(posts.length)}>
        {m.admin_viewas_more()}
      </Button>
    {/if}
  </div>
{/if}
