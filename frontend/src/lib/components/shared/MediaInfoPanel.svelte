<script lang="ts">
  /**
   * THE MEDIA INFORMATION PANEL - who sent it, when, its name, its size and its pixel dimensions
   * (ported from MiGallery's viewer). ONE panel for every media viewer (owner, 2026-11-26: the same
   * thing looks the same everywhere): `MediaLightbox` and the CanaReels slide both draw it, so the
   * lines, the icons and the close are written once.
   *
   * A bottom sheet on a phone; with `column`, a right-hand column from `md` up (Google Photos), a
   * flex sibling of the picture, which narrows beside it instead of hiding under it. The caller
   * decides what is behind it; the panel carries its own close.
   */
  import { CalendarDays, Image as ImageIcon, UserRound, X } from '@lucide/svelte';
  import { fly } from 'svelte/transition';
  import {
    dimensionsParts,
    formatViewerFullDate,
    type MediaViewerInfo,
  } from '$lib/utils/mediaViewerInfo';
  import { formatFileSize } from '$lib/utils/fileSize';
  import { getLocale } from '$lib/paraglide/runtime';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import UserName from './UserName.svelte';
  import EmojiText from './EmojiText.svelte';

  let {
    info,
    title,
    measured = null,
    column = false,
    isolate = false,
    zIndex,
    onClose,
  }: {
    info?: MediaViewerInfo;
    /** The file line when `info` carries no name (a photo still in the composer). */
    title?: string;
    /** The pixel size read off the element on screen, which wins over the declared one. */
    measured?: { width: number; height: number } | null;
    /**
     * A right-hand column from `md` up, instead of the bottom sheet at every width: `true` is a flex
     * sibling of the picture, which narrows beside it (the lightbox); `'overlay'` is the same column
     * laid over the right edge, for a host that is not a flex row (a reel's slide).
     */
    column?: boolean | 'overlay';
    /**
     * The panel takes the touch, the pointer and the wheel for itself: nothing under it - a viewer's
     * pager, a drag - sees them, so scrolling the panel never pages the viewer.
     */
    isolate?: boolean;
    /** The overlay stack's place for it (`useOverlayLayer`); absent, the class's. */
    zIndex?: number;
    onClose: () => void;
  } = $props();

  let panelEl = $state<HTMLElement | null>(null);

  /**
   * NATIVE listeners, not `ontouchstart` attributes: Svelte delegates those to the document root, so
   * a viewer listening on its own frame would hear the touch before the panel could stop it.
   */
  $effect(() => {
    const el = panelEl;
    if (!isolate || !el) return;
    const stop = (e: Event) => e.stopPropagation();
    const types = ['touchstart', 'touchmove', 'touchend', 'pointerdown', 'wheel'];
    for (const type of types) el.addEventListener(type, stop, { passive: true });
    return () => {
      for (const type of types) el.removeEventListener(type, stop);
    };
  });

  const locale = $derived(getLocale());
  const fullDate = $derived(formatViewerFullDate(info?.sentAt, locale));
  const dimensions = $derived(
    dimensionsParts(measured?.width ?? info?.width, measured?.height ?? info?.height, locale)
  );
  const sizeText = $derived(info?.sizeBytes ? formatFileSize(info.sizeBytes) : null);
  const fileName = $derived(info?.fileName ?? title);
  const hasSender = $derived(!!(info?.senderId || info?.senderName));
</script>

<aside
  aria-label={m.media_viewer_info()}
  class="absolute inset-x-0 bottom-0 z-30 max-h-[60%] overflow-y-auto rounded-t-2xl bg-neutral-900 text-white {column ===
  'overlay'
    ? 'md:inset-x-auto md:inset-y-0 md:right-0 md:max-h-none md:w-80 md:rounded-none md:border-l md:border-white/10'
    : column
      ? 'md:relative md:inset-auto md:max-h-none md:w-80 md:shrink-0 md:rounded-none md:border-l md:border-white/10'
      : ''}"
  style="padding-bottom: max(1rem, var(--safe-area-inset-bottom, 1rem));{zIndex === undefined
    ? ''
    : ` z-index: ${zIndex};`}"
  bind:this={panelEl}
  transition:fly={{ y: 32, duration: 200 }}
  onclick={(e) => e.stopPropagation()}
  role="presentation"
  data-media-info-panel
>
  <div
    class="flex items-center justify-between px-4 pt-3 pb-1 {column
      ? 'md:pt-[max(0.75rem,var(--safe-area-inset-top,0.75rem))]'
      : ''}"
  >
    <h2 class="text-lg font-semibold">{m.media_viewer_info()}</h2>
    <Button
      variant="bare"
      class="ui-icon-button rounded-full transition-colors hover:bg-white/15"
      onclick={onClose}
      aria-label={m.common_close_label()}
      title={m.common_close_label()}
    >
      <X size={22} strokeWidth={2.25} />
    </Button>
  </div>

  <dl class="flex flex-col">
    {#if fullDate}
      <div class="flex items-start gap-4 px-4 py-3">
        <dt class="shrink-0 pt-0.5 text-white/70">
          <CalendarDays size={22} strokeWidth={1.75} aria-hidden="true" />
        </dt>
        <dd class="min-w-0 text-sm">{fullDate}</dd>
      </div>
    {/if}
    {#if hasSender}
      <div class="flex items-start gap-4 px-4 py-3">
        <dt class="shrink-0 pt-0.5 text-white/70">
          <UserRound size={22} strokeWidth={1.75} aria-hidden="true" />
        </dt>
        <dd class="min-w-0 text-sm">
          {#if info?.senderId}
            <UserName userId={info.senderId} link={false} />
          {:else if info?.senderName}
            <EmojiText text={info.senderName} />
          {/if}
        </dd>
      </div>
    {/if}
    {#if fileName || sizeText || dimensions}
      <div class="flex items-start gap-4 px-4 py-3">
        <dt class="shrink-0 pt-0.5 text-white/70">
          <ImageIcon size={22} strokeWidth={1.75} aria-hidden="true" />
        </dt>
        <dd class="min-w-0 text-sm">
          {#if fileName}
            <span class="block break-all">{fileName}</span>
          {/if}
          {#if sizeText || dimensions}
            <span class="mt-0.5 flex flex-wrap gap-x-1.5 text-xs text-white/65">
              {#if sizeText}<span>{sizeText}</span>{/if}
              {#if sizeText && dimensions}<span aria-hidden="true">&middot;</span>{/if}
              {#if dimensions}<span>{m.media_viewer_dimensions(dimensions)}</span>{/if}
            </span>
          {/if}
        </dd>
      </div>
    {/if}
  </dl>
</aside>
