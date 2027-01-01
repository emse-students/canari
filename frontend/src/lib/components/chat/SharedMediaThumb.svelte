<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import Button from '$lib/components/ui/Button.svelte';
  import { retryMediaOnReconnect } from '$lib/composables/useMediaReconnectRetry.svelte';
  import { MediaService } from '$lib/media';
  import type { MediaRef } from '$lib/media';
  import { releaseDecryptedMediaBlobUrl } from '$lib/utils/mediaBlobCache';
  import {
    logMediaFailure,
    mediaFailureCause,
    type MediaFailureCause,
  } from '$lib/utils/mediaErrors';
  import { mediaFailureLabel } from '$lib/utils/mediaFailureLabel';
  import { ImageOff } from '@lucide/svelte';
  import VideoRestingPlay from '$lib/components/ui/player/VideoRestingPlay.svelte';
  import { m } from '$lib/paraglide/messages';
  import { nearViewport } from '$lib/actions/nearViewport';
  import { Log } from '$lib/utils/Log';

  interface Props {
    /** Encrypted media reference to decrypt and preview. */
    media: MediaRef;
    /** Called when the thumbnail is clicked (opens the gallery lightbox). */
    onClick?: () => void;
    /** What a tap does, when it is not "open the media" (the attachments tab shows the message). */
    label?: string;
  }

  let { media, onClick, label }: Props = $props();

  let blobUrl = $state<string | null>(null);
  /** The video tile holds its first frame (until then it stays transparent, see the template). */
  let videoReady = $state(false);
  /** Why the tile has no picture, typed at the throw; the viewer it opens offers the retry. */
  let failure = $state<MediaFailureCause | null>(null);
  /** Bumped to download again (the link came back). */
  let attempt = $state(0);
  /** Purged by the 30-day retention: permanent, and worth saying so rather than showing a gap. */
  const expired = $derived(failure === 'expired');
  /** The tile is ~5rem wide: the sentence goes on its name and tooltip. */
  const failureLabel = $derived(
    failure
      ? mediaFailureLabel(failure, {
          expired: m.msg_media_expired_label(),
          other: m.msg_image_load_error(),
        })
      : undefined
  );

  /**
   * Whether this tile has come near the viewport. The panel mounts its grid in a window of 60,
   * and that is a BOUND, not a concurrency limit: every one of the sixty used to fire a full-size
   * download in the same frame, and they are originals rather than thumbnails. A tile nobody has
   * scrolled to now asks for nothing at all, and what it does ask for goes through
   * `mediaRequestGate` three at a time.
   */
  let isNear = $state(false);

  // The link coming back repairs an `unreachable` tile.
  retryMediaOnReconnect(
    () => failure,
    () => (attempt += 1)
  );

  // Decrypt this single item; released on destroy.
  $effect(() => {
    void attempt;
    const ref = media;
    // Gate on the session being authenticated; the download resolves its own live token.
    if (!isNear) return;
    let destroyed = false;
    let acquired = false;
    failure = null;
    // Abandons the request while it is still QUEUED, so a tile scrolled past never asks.
    const abort = new AbortController();
    new MediaService()
      .downloadAndDecrypt(ref, abort.signal)
      .then((url) => {
        if (destroyed) releaseDecryptedMediaBlobUrl(ref);
        else {
          blobUrl = url;
          acquired = true;
        }
      })
      .catch((err) => {
        if (destroyed) return;
        failure = mediaFailureCause(err);
        logMediaFailure('SharedMediaThumb', failure, ref.mediaId, err);
      });
    return () => {
      destroyed = true;
      abort.abort();
      if (acquired) releaseDecryptedMediaBlobUrl(ref);
      blobUrl = null;
    };
  });
</script>

<Button
  variant="bare"
  type="button"
  onclick={onClick}
  {@attach fromAction(nearViewport, () => ({ onnear: () => (isNear = true) }))}
  class="focus-visible:ring-accent-icon relative aspect-square w-full overflow-hidden rounded-lg bg-black/5 transition-opacity outline-none hover:opacity-90 focus-visible:ring-2 dark:bg-white/10"
  aria-label={failureLabel ?? label ?? m.chat_open_media_label()}
  title={failureLabel}
>
  {#if failure}
    <div
      class="text-text-muted flex h-full w-full flex-col items-center justify-center gap-1 px-1 text-center"
    >
      <ImageOff size={18} />
      {#if expired}
        <!-- The tile is ~5rem wide: the short label fits, the sentence is on the tooltip. -->
        <span class="text-2xs leading-tight">{m.msg_expired_label()}</span>
      {/if}
    </div>
  {:else if blobUrl}
    {#if media.type === 'video'}
      <!-- ONE PLAY AFFORDANCE: the overlay below. The engine's own (the Android WebView's grey default
           poster, drawn inside the element until its first frame) stays hidden by keeping the element
           transparent until `loadeddata`; `#t=0.1` makes the engine decode that frame at all. -->
      <video
        src="{blobUrl}#t=0.1"
        class="h-full w-full object-cover {videoReady ? '' : 'opacity-0'}"
        muted
        playsinline
        preload="metadata"
        onloadstart={() => (videoReady = false)}
        onloadeddata={() => (videoReady = true)}
        onerror={(e) =>
          Log.w('SharedMediaThumb', 'the video tile cannot decode its first frame', {
            code: (e.currentTarget as HTMLVideoElement).error?.code ?? null,
          })
        }
      ></video>
      <span class="pointer-events-none absolute inset-0 flex items-center justify-center">
        <VideoRestingPlay size={32} />
      </span>
    {:else}
      <img src={blobUrl} alt={media.fileName ?? 'media'} class="h-full w-full object-cover" />
    {/if}
  {:else}
    <div class="h-full w-full animate-pulse bg-black/10 dark:bg-white/10"></div>
  {/if}
</Button>
