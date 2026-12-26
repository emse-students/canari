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
   *
   * A VIDEO is never downloaded for a back card (owner report, 2026-12-25: an empty outline behind
   * the fan): it paints the sender's ThumbHash (`media.placeholder`, decoded by the same helper the
   * front frame uses) with the video glyph. A ref without one (an old message) stays plain and says
   * so once.
   */
  import { onDestroy, untrack } from 'svelte';
  import { MediaService, type MediaRef } from '$lib/media';
  import { releaseDecryptedMediaBlobUrl } from '$lib/utils/mediaBlobCache';
  import { retryMediaOnReconnect } from '$lib/composables/useMediaReconnectRetry.svelte';
  import {
    logMediaFailure,
    mediaFailureCause,
    type MediaFailureCause,
  } from '$lib/utils/mediaErrors';
  import { Log } from '$lib/utils/Log';
  import { placeholderDataUrl } from '$lib/utils/mediaPlaceholder';
  import { Video as VideoIcon } from '@lucide/svelte';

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

  // What a device reading needs to name WHY a sheet is empty (owner report, 2026-12-14): the card's
  // life as plain, non-reactive facts, a healthy card logs NOTHING; only a card that leaves without having painted says so, once, at
  // info (the in-app ring records info, never debug).
  type CardState = 'never-enabled' | 'requested' | 'loaded' | 'failed' | 'not-drawable';
  let cardState: CardState = 'never-enabled';
  let enabledAt: number | null = null;
  let failedCause: MediaFailureCause | null = null;
  let painted = false;
  const short = () => (media.mediaId || '?').slice(0, 8);
  const sinceEnabled = () => (enabledAt === null ? -1 : Math.round(performance.now() - enabledAt));

  const mediaId = $derived(media.mediaId || null);
  const isImage = $derived(media.type === 'image');
  /** A video's stand-in: the sender-made ThumbHash, decoded once per ref (null without one). */
  const videoPlaceholder = $derived(
    media.type === 'video' ? placeholderDataUrl(media.placeholder) : null
  );

  // A card that was never going to draw says so once, at debug (a swallowed branch still logs).
  $effect(() => {
    if (!enabled) return;
    enabledAt ??= performance.now();
    if (!mediaId) {
      cardState = 'not-drawable';
      Log.d('MESSAGE', 'fan card: no media id yet, left plain');
    } else if (videoPlaceholder) {
      // Painted by the ThumbHash alone: nothing to download, nothing to report as unpainted.
      cardState = 'loaded';
      painted = true;
      Log.d('MESSAGE', `fan card ${mediaId.slice(0, 8)}: video, drawn from its placeholder`);
    } else if (!isImage) {
      cardState = 'not-drawable';
      if (media.type === 'video') {
        Log.i('MESSAGE', `fan card ${mediaId.slice(0, 8)}: video with no placeholder, left plain`);
      } else {
        Log.d('MESSAGE', `fan card ${mediaId.slice(0, 8)}: not an image, left plain`);
      }
    }
  });

  $effect(() => {
    if (!enabled || !mediaId || !isImage) return;
    void attempt;
    const ref = untrack(() => media);
    // The getter is read once, untracked: a new closure from the parent must not restart the load.
    const rank = untrack(() => distance);
    cardState = 'requested';
    let destroyed = false;
    let acquired = false;
    failure = null;
    const abort = new AbortController();
    Log.d('MESSAGE', `fan card ${mediaId.slice(0, 8)}: thumbnail requested`);
    new MediaService()
      .downloadAndDecrypt(ref, abort.signal, rank)
      .then((blob) => {
        if (destroyed) {
          releaseDecryptedMediaBlobUrl(ref);
        } else {
          url = blob;
          acquired = true;
          cardState = 'loaded';
        }
      })
      .catch((error) => {
        if (destroyed) return;
        failure = mediaFailureCause(error);
        cardState = 'failed';
        failedCause = failure;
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

  // ONE line per card that leaves without having painted, saying where it stopped. "loaded" here
  // means the blob URL was set but the image never decoded (a paint defect, not a fetch one).
  onDestroy(() => {
    if (painted) return;
    const cause = cardState === 'failed' ? ` (${failedCause})` : '';
    Log.i(
      'MESSAGE',
      `fan card ${short()}: left without painting, state ${cardState}${cause}, ${sinceEnabled()} ms since enabled`
    );
  });

  /** The image decoded: silent on the happy path, it only tells "left without painting" apart. */
  function onPainted(): void {
    painted = true;
  }

  /** The blob URL was set but the browser could not decode it. */
  function onPaintFailed(): void {
    Log.w('MESSAGE', `fan card ${short()}: thumbnail blob set but not decodable`);
  }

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
    onload={onPainted}
    onerror={onPaintFailed}
    class="absolute inset-0 h-full w-full object-cover object-center"
  />
{/if}
{#if videoPlaceholder}
  <div
    data-media-stack-video-placeholder
    aria-hidden="true"
    class="absolute inset-0 flex items-center justify-center text-white/80"
    style="background: center / cover no-repeat url('{videoPlaceholder}')"
  >
    <VideoIcon size={28} />
  </div>
{/if}
