<script lang="ts">
  /**
   * THE SEARCH PAGE (owner, 2026-12-08): a dedicated, full-screen page with a back arrow, as
   * Instagram's. The Fil tab's search row, the header's magnifier on `/posts` and the site's declared
   * `SearchAction` (`/search?q=words`, and the old `/posts?q=` which the feed forwards here) all land on
   * it. The inline search it replaced expanded inside the feed, hid the header and made the layout
   * jump when the keyboard rose.
   *
   * IT IS A FULL-SCREEN PLACE (`isFullScreenPlace`): the shell draws no header and no bar, so the
   * keyboard opening changes nothing above the field, and the field's own header (pinned, safe-area
   * padded) is the only chrome. Back is the app's standard Back arrow (`data-back-link`): it walks
   * history when the reader came from the feed, which puts the feed back at its scroll position
   * (`scrollMemory`), and goes up to `/posts` on a cold open.
   */
  import { ArrowLeft } from '@lucide/svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { resolve } from '$app/paths';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { backLinkTaken } from '$lib/navigation/backToOrigin';
  import { currentUserId } from '$lib/stores/user';
  import { PAGE_WIDTHS } from '$lib/components/layout/pageWidth';
  import UniversalSearch from '$lib/components/search/UniversalSearch.svelte';
  import PostCard from '$lib/components/posts/PostCard.svelte';
  import type { PostEntity } from '$lib/posts/api';

  const userId = $derived(currentUserId() ?? '');

  // `?q=` is read ONCE, when the page opens: later typing is the field's, never the address's.
  const initialQuery = page.url.searchParams.get('q')?.trim() ?? '';
  Log.d('SEARCH', `the search page opens${initialQuery ? ' with words from the address' : ''}`);

  let backEl = $state<HTMLAnchorElement | null>(null);

  /**
   * Escape on an empty field: the same decision as the arrow (history when the reader came from the
   * feed, so its scroll position is restored; otherwise up to the feed, replacing this entry so a
   * second Back does not return here).
   */
  function leave() {
    if (backEl && backLinkTaken(backEl)) return;
    Log.d('SEARCH', 'Escape on an empty field with no history to walk: up to the feed');
    void goto(resolve('/posts'), { replaceState: true });
  }
</script>

{#snippet backArrow()}
  <a
    bind:this={backEl}
    href={resolve('/posts')}
    data-back-link
    class="ui-icon-button text-text-main hover:bg-text-main/10 -ml-2 shrink-0 rounded-full"
    aria-label={m.common_back()}
    title={m.common_back()}
  >
    <ArrowLeft size={24} />
  </a>
{/snippet}

{#snippet resultPost(post: PostEntity, onRemoved: () => void)}
  <svelte:boundary
    onerror={(e) =>
      console.error(`[SEARCH] post ${post.id} failed to draw - the results keep the others:`, e)}
  >
    <PostCard {post} currentUserId={userId} onDelete={onRemoved} />
    {#snippet failed()}
      <div class="text-text-muted rounded-2xl border border-dashed p-5 text-sm" role="alert">
        {m.posts_card_render_failed()}
      </div>
    {/snippet}
  </svelte:boundary>
{/snippet}

<!-- A COLUMN AS TALL AS THE SCREEN, NOT A PAGE COLUMN: the shell's wrapper does not scroll on a
     full-screen place, so the page owns its layout - the header pinned, the results the one scroller
     (`UniversalSearch`). `PageContainer`'s `min-h-full` + padding grew past the wrapper and was clipped. -->
<div class="bg-cn-bg mx-auto h-full w-full {PAGE_WIDTHS.reading}" data-search-page>
  <UniversalSearch {initialQuery} onClose={leave} leading={backArrow} post={resultPost} />
</div>
