<script lang="ts">
  /**
   * One card BEHIND the front photo of a fan: its own thumbnail, not an empty rectangle (owner,
   * 2026-12-13). It asks for its blob only once `enabled` (the front card is near the screen and
   * loaded), through the ordinary decrypted-media pool, so a send of ten photos pays for the cards
   * the fan DRAWS (at most three behind the front), never for all ten.
   *
   * It loads in the FOREGROUND lane ranked by the front row's distance (2026-12-14): the background
   * lane waits behind every foreground waiter, and a tall screenshot is a LARGE body, so on a busy
   * thread a visible back card could stay plain. The effect is keyed on the media id, a
   * string, with the ref read untracked: a refetch or a reaction hands the row a fresh `media`
   * object with the same content, and tracking the object released, blanked and re-requested the
   * card (the same defect as `MessageBubble`'s download effect). A video or a failure leaves the
   * card plain: the viewer is where the files are read.
   */
  import { untrack } from 'svelte';
  import { MediaService, type MediaRef } from '$lib/media';
  import { releaseDecryptedMediaBlobUrl } from '$lib/utils/mediaBlobCache';
  import { retryMediaOnReconnect } from '$lib/composables/useMediaReconnectRetry.svelte';
  import {
    logMediaFailure,
    mediaFailureCause,
    type MediaFailureCause,
  } from '$lib/utils/mediaErrors';
  import { Log } from '$lib/utils/Log';

  interface Props {
    media: MediaRef;
    /** Whether the fan may fetch this card now (the front card is loaded). */
    enabled: boolean;
    /**
     * How far the fan's row is from the screen, the SAME getter the front card ranks by: a back
     * card is on screen whenever its front card is, so it queues like that photo (foreground lane,
     * nearest first), never behind every real photo in the background lane.
     */
    distance?: () => number;
  }
  let { media, enabled, distance }: Props = $props();

  let url = $state<string | null>(null);
  let failure = $state<MediaFailureCause | null>(null);
  let attempt = $state(0);

  const mediaId = $derived(media.mediaId || null);
  const isImage = $derived(media.type === 'image');

  // A card that was never going to draw says so once, at debug (a swallowed branch still logs).
  $effect(() => {
    if (!enabled) return;
    if (!mediaId) Log.d('MESSAGE', 'fan card: no media id yet, left plain');
    else if (!isImage)
      Log.d('MESSAGE', `fan card ${mediaId.slice(0, 8)}: not an image, left plain`);
  });

  $effect(() => {
    if (!enabled || !mediaId || !isImage) return;
    void attempt;
    const ref = untrack(() => media);
    let destroyed = false;
    let acquired = false;
    failure = null;
    const abort = new AbortController();
    Log.d('MESSAGE', `fan card ${mediaId.slice(0, 8)}: thumbnail requested`);
    new MediaService()
      .downloadAndDecrypt(ref, abort.signal, distance)
      .then((blob) => {
        if (destroyed) {
          releaseDecryptedMediaBlobUrl(ref);
        } else {
          url = blob;
          acquired = true;
        }
      })
      .catch((error) => {
        if (destroyed) return;
        failure = mediaFailureCause(error);
        logMediaFailure('StackBackCard', failure, ref.mediaId, error);
      });
    return () => {
      destroyed = true;
      abort.abort();
      if (acquired) releaseDecryptedMediaBlobUrl(ref);
      acquired = false;
      url = null;
    };
  });

  // The card is drawn again when the link returns after an outage, like every media surface.
  retryMediaOnReconnect(
    () => failure,
    () => (attempt += 1)
  );
</script>

{#if url}
  <img
    src={url}
    alt=""
    data-media-stack-thumb
    class="absolute inset-0 h-full w-full object-cover object-center"
  />
{/if}
