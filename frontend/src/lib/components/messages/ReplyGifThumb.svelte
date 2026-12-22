<!--
  @component
  A QUOTED GIF, SMALL AND DIMMED (user, 2026-10-05: Messenger shows the picture, not its address).

  A reply to a GIF used to quote the GIF's raw URL as text. `gifPreviewUrl` decides what is a GIF -
  the one test the bubble and the list preview already share - and this draws it: capped in height,
  at reduced opacity so it reads as a quote and not as the message. The size the sender wrote into
  the URL (`#cn-size`) reserves the box before the picture arrives, so the quote does not grow when
  it loads. A GIF that cannot load becomes its `[GIF]` label, as `GifEmbed` becomes its link.
  A KLIPY GIF's bytes come through Canari (`proxiedGifUrl`), never from KLIPY's CDN; until the
  ticket lands the label stands in, since an empty `src` would fire `error` and latch it.
  docs/wiki/frontend/modules/chat.md
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { gifSizeFromUrl, MEDIA_CORNER_CLASS } from '$lib/utils/chat/messageDisplay';
  import { proxiedGifUrl } from '$lib/utils/gifMediaProxy';
  import { ensurePreviewTicket } from '$lib/utils/previewTicket.svelte';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** The picture's address, as `gifPreviewUrl` returned it (fragment included). */
    url: string;
    /** Extra classes for the box. */
    class?: string;
    /** The corner; the quote default is the original media's, a composer preview passes its own. */
    cornerClass?: string;
  }

  let { url, class: className = '', cornerClass = MEDIA_CORNER_CLASS }: Props = $props();

  const declared = $derived(gifSizeFromUrl(url));
  const src = $derived(proxiedGifUrl(url));
  let failed = $state(false);

  onMount(() => {
    void ensurePreviewTicket();
  });

  function onError(): void {
    Log.d('ReplyGifThumb', 'the quoted GIF did not load - showing its label instead');
    failed = true;
  }
</script>

{#if failed || !src}
  <span class={className}>{m.chat_preview_gif()}</span>
{:else}
  <img
    {src}
    alt={m.chat_preview_gif()}
    width={declared?.width}
    height={declared?.height}
    loading="lazy"
    draggable="false"
    data-testid="reply-gif-thumb"
    class="block h-auto max-h-20 w-auto max-w-40 {cornerClass} object-contain opacity-60 select-none {className}"
    onerror={onError}
  />
{/if}
