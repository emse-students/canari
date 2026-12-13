<script lang="ts">
  /**
   * One card BEHIND the front photo of a fan: its own thumbnail, not an empty rectangle (owner,
   * 2026-12-13). It asks for its blob only once `enabled` (the front card is near the screen and
   * loaded), through the ordinary decrypted-media pool, so a send of ten photos pays for the cards
   * the fan DRAWS (at most three behind the front), never for all ten. A video or a failure leaves
   * the card plain: the fan is a picture of the send, the viewer is where the files are read.
   */
  import { MediaService, type MediaRef } from '$lib/media';
  import { releaseDecryptedMediaBlobUrl } from '$lib/utils/mediaBlobCache';
  import { Log } from '$lib/utils/Log';

  interface Props {
    media: MediaRef;
    /** Whether the fan may fetch this card now (the front card is loaded). */
    enabled: boolean;
  }
  let { media, enabled }: Props = $props();

  let url = $state<string | null>(null);

  $effect(() => {
    const ref = media;
    if (!enabled || ref.type !== 'image' || !ref.mediaId) return;
    let destroyed = false;
    let acquired = false;
    const abort = new AbortController();
    Log.d('MESSAGE', `fan card ${ref.mediaId.slice(0, 8)}: thumbnail requested`);
    new MediaService()
      .downloadAndDecrypt(ref, abort.signal)
      .then((blob) => {
        if (destroyed) {
          releaseDecryptedMediaBlobUrl(ref);
        } else {
          url = blob;
          acquired = true;
        }
      })
      .catch((error) => {
        if (!destroyed)
          Log.w('MESSAGE', `fan card ${ref.mediaId.slice(0, 8)}: no thumbnail`, error);
      });
    return () => {
      destroyed = true;
      abort.abort();
      if (acquired) releaseDecryptedMediaBlobUrl(ref);
      acquired = false;
      url = null;
    };
  });
</script>

{#if url}
  <img
    src={url}
    alt=""
    data-media-stack-thumb
    class="absolute inset-0 h-full w-full rounded-[inherit] object-cover object-center"
  />
{/if}
