<script lang="ts">
  import Input from '$lib/components/ui/Input.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { Search, X } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import {
    fetchGifPage,
    mergeGifPages,
    GifSearchUnavailableError,
    pickGridRendition,
    type GifResult,
  } from '$lib/utils/chat/gifSearch';
  import { cachedGifPage, rememberGifPage } from '$lib/utils/chat/gifSearchCache';
  import { columnsFor, layoutMasonry, nearEnd, visibleTiles } from '$lib/utils/chat/gifMasonry';
  import { proxiedGifUrl } from '$lib/utils/gifMediaProxy';
  import { ensurePreviewTicket } from '$lib/utils/previewTicket.svelte';
  import MediaFrame from '$lib/components/shared/MediaFrame.svelte';
  import GifTileImage from './GifTileImage.svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';

  /**
   * THE GIF SEARCH AND ITS GRID - one component for the phone's keyboard-sized panel
   * (`ComposerGifPanel`) and the desktop dialog (`GifPickerModal`), so the two cannot drift.
   *
   * Every tile is laid out from the size the provider DECLARED, before its picture loads
   * (`gifMasonry.ts`), and drawn as a `MediaFrame sizing="intrinsic"` declared at that size: the grid
   * never reflows as GIFs arrive, and each tile shows the frame's surface tone until its own GIF
   * covers it (KLIPY sends no ThumbHash). Only the tiles near the scrolled window are mounted; the
   * next page is asked for when the reader nears the end. Every thumbnail is drawn through the GIF
   * relay (`proxiedGifUrl`), so KLIPY's CDN never sees the searcher either.
   * [media-frame](../../../../../docs/wiki/frontend/media-frame.md)
   */
  interface Props {
    /** Whether the grid is on screen: it loads only then, and starts again from trending each time. */
    active: boolean;
    /** A GIF was tapped. */
    onPick: (gif: GifResult) => void;
    /** The search field gained or lost focus (the phone panel lifts itself above the keyboard). */
    onSearchFocusChange?: (focused: boolean) => void;
    /** Extra trailing control in the search row (the phone panel's "back to the keyboard"). */
    trailing?: import('svelte').Snippet;
  }

  let { active, onPick, onSearchFocusChange, trailing }: Props = $props();

  const GAP = 6;
  const OVERSCAN = 400;
  const LOAD_AHEAD = 600;
  /** Debounce of a typed search - a request per word, not per key. A UX pacing, not a correctness rule. */
  const SEARCH_DEBOUNCE_MS = 350;

  let query = $state('');
  let results = $state<GifResult[]>([]);
  let page = $state(0);
  let hasNext = $state(false);
  let loading = $state(false);
  let failed = $state(false);
  /** The server answered that this estate has no GIF provider key - not a load failure. */
  let unavailable = $state(false);
  let scroller = $state<HTMLElement | null>(null);
  let width = $state(0);
  let viewport = $state(0);
  let scrollTop = $state(0);
  let generation = 0;
  let inFlight: AbortController | null = null;

  const columns = $derived(columnsFor(width));
  const layout = $derived(
    layoutMasonry(
      results.map((g) => g.preview),
      width,
      columns,
      GAP
    )
  );
  const shown = $derived(visibleTiles(layout.tiles, scrollTop, viewport, OVERSCAN));

  async function load(q: string, nextPage: number) {
    inFlight?.abort();
    const controller = new AbortController();
    inFlight = controller;
    const mine = nextPage === 1 ? ++generation : generation;
    failed = false;
    // A page read in the last five minutes is shown at once: reopening the picker is not a wait.
    const remembered = cachedGifPage(q, nextPage);
    if (remembered) {
      Log.d('GifGrid', `page ${nextPage} of "${q.trim() ? 'search' : 'trending'}" from memory`);
      results = mergeGifPages(nextPage === 1 ? [] : results, remembered.gifs);
      page = nextPage;
      hasNext = remembered.hasNext;
      inFlight = null;
      loading = false;
      return;
    }
    loading = true;
    try {
      const result = await fetchGifPage(q, nextPage, controller.signal);
      if (mine !== generation) return;
      rememberGifPage(q, nextPage, result);
      results = mergeGifPages(nextPage === 1 ? [] : results, result.gifs);
      page = nextPage;
      hasNext = result.hasNext;
    } catch (error) {
      if (controller.signal.aborted || mine !== generation) return;
      if (error instanceof GifSearchUnavailableError) {
        console.warn('[GifGrid] the server has no GIF provider key on this estate');
        unavailable = true;
        results = [];
        return;
      }
      console.warn(`[GifGrid] page ${nextPage} failed: ${String(error)}`);
      failed = true;
      if (nextPage === 1) results = [];
    } finally {
      if (inFlight === controller) {
        inFlight = null;
        loading = false;
      }
    }
  }

  // The thumbnails come through the GIF relay, which takes a ticket: minted as the grid opens, in
  // parallel with the first page, and a no-op once one is held.
  $effect(() => {
    if (active) void ensurePreviewTicket();
  });

  // A new search (or the grid opening) starts again at page 1 of that search.
  $effect(() => {
    if (!active || unavailable) return;
    const q = query;
    const timer = setTimeout(
      () => {
        scroller?.scrollTo({ top: 0 });
        scrollTop = 0;
        void load(q, 1);
      },
      q.trim() ? SEARCH_DEBOUNCE_MS : 0
    );
    return () => clearTimeout(timer);
  });

  // The next page, when the reader nears the end - or when the first page does not fill the view.
  $effect(() => {
    if (!active || loading || failed || !hasNext) return;
    if (nearEnd(scrollTop, viewport, layout.height, LOAD_AHEAD)) {
      Log.d('GifGrid', `near the end, page ${page + 1}`);
      void load(query, page + 1);
    }
  });

  // Closing the grid drops what it held: the next opening starts from trending, at the top (the
  // page cache makes that instant).
  $effect(() => {
    if (active) return;
    inFlight?.abort();
    query = '';
    results = [];
    page = 0;
    hasNext = false;
    failed = false;
  });

  /** Asks again after a failure: the first page, or the one that did not come. */
  function retry() {
    Log.d('GifGrid', `retry of page ${page + 1}`);
    void load(query, page === 0 ? 1 : page + 1);
  }

  $effect(() => {
    const el = scroller;
    if (!el) return;
    const measure = () => {
      // The masonry is placed inside the scroller's CONTENT box: `clientWidth` includes the side
      // padding, so measuring it whole laid the columns out that much too wide and the right column
      // ran past the screen edge (horizontal scroll, 2026-12-23).
      const style = getComputedStyle(el);
      const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      width = Math.max(0, el.clientWidth - padding);
      viewport = el.clientHeight;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  });
</script>

<div class="flex min-h-0 flex-1 flex-col">
  <div class="flex items-center gap-2 px-3 pt-2 pb-2">
    <div class="flex-1">
      <Input
        class="w-full"
        bind:value={query}
        type="search"
        enterkeyhint="search"
        placeholder={m.chat_gif_search_placeholder()}
        aria-label={m.chat_gif_search_label()}
        onfocus={() => onSearchFocusChange?.(true)}
        onblur={() => onSearchFocusChange?.(false)}
        onkeydown={(e) => {
          if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
        }}
      >
        {#snippet leading()}<Search size={16} />{/snippet}
        {#snippet trailing()}
          {#if query}
            <Button
              variant="bare"
              type="button"
              onclick={() => (query = '')}
              aria-label={m.chat_gif_clear_search_label()}
              class="ui-icon-button ui-icon-button--sm text-text-muted rounded-full"
            >
              <X size={16} />
            </Button>
          {/if}
        {/snippet}
      </Input>
    </div>
    {@render trailing?.()}
  </div>

  <div
    bind:this={scroller}
    onscroll={(e) => (scrollTop = (e.currentTarget as HTMLElement).scrollTop)}
    class="relative min-h-0 flex-1 [scrollbar-gutter:stable] overflow-y-auto overscroll-contain px-2"
    data-testid="gif-grid-scroller"
  >
    {#if unavailable}
      <EmptyState layout="inline" titleLevel="p" title={m.chat_gif_not_configured()} />
    {:else if failed && results.length === 0}
      <div class="flex flex-col items-center gap-3 py-10">
        <p class="text-center text-sm text-red-500">{m.chat_gif_load_error()}</p>
        <Button variant="secondary" size="compact" onclick={retry} data-testid="gif-grid-retry">
          {m.chat_gif_retry()}
        </Button>
      </div>
    {:else if !loading && results.length === 0 && page > 0}
      <EmptyState layout="inline" titleLevel="p" title={m.chat_no_gif_found()} />
    {:else}
      <div class="relative" style="height: {layout.height}px">
        {#each shown as tile (results[tile.index].id)}
          {const gif = $derived(results[tile.index])}
          <Button
            variant="bare"
            type="button"
            onclick={() => onPick(gif)}
            class="focus-visible:ring-accent-icon absolute overflow-hidden rounded-lg outline-none focus-visible:ring-2 active:opacity-80"
            style="left: {tile.x}px; top: {tile.y}px; width: {tile.width}px; height: {tile.height}px"
            aria-label={m.chat_send_gif_action_label()}
          >
            <!-- The tile's box as the masonry placed it - the provider's ratio, at the column's width -
                 declared to the frame, so the frame IS the tile before and after the GIF loads. -->
            <MediaFrame
              sizing="intrinsic"
              width={tile.width}
              height={tile.height}
              maxHeight="{tile.height}px"
              class="bg-black/5 dark:bg-white/10"
            >
              {#snippet children(frame)}
                {const rendition = $derived(pickGridRendition(gif, tile.width))}
                <GifTileImage
                  src={proxiedGifUrl(rendition.url)}
                  width={rendition.width}
                  height={rendition.height}
                  bytes={rendition.bytes}
                  onLoad={frame.onLoad}
                />
              {/snippet}
            </MediaFrame>
          </Button>
        {/each}
      </div>
      {#if failed && results.length > 0}
        <div class="flex justify-center py-4">
          <Button variant="secondary" size="compact" onclick={retry} data-testid="gif-grid-retry">
            {m.chat_gif_retry()}
          </Button>
        </div>
      {/if}
      {#if loading && results.length === 0}
        <div class="flex justify-center py-10">
          <div
            class="border-accent-icon h-6 w-6 animate-spin rounded-full border-4 border-t-transparent"
          ></div>
        </div>
      {/if}
    {/if}
  </div>

  <!-- Attribution "Powered by KLIPY" required by the KLIPY API terms. -->
  <div class="text-text-muted text-2xs px-3 py-1 text-center">Powered by KLIPY</div>
</div>
