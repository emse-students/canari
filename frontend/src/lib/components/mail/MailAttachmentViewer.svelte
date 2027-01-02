<script lang="ts">
  /**
   * Opens a mail attachment inside the app, without saving it: the PDF reader and the lightbox that
   * posts and conversations already use (`PdfViewerModal`, `MediaLightbox`, `VoiceMessagePlayer`,
   * `VideoPlayer`), nothing mail-specific drawn here. Its own Download goes through the one reporting
   * path of every download (`downloadDecryptedFile`).
   */
  import LazyOverlay from '$lib/components/shared/LazyOverlay.svelte';
  import { loadPdfViewer } from '$lib/components/shared/lazyOverlays';
  import MediaLightbox from '$lib/components/shared/MediaLightbox.svelte';
  import VideoPlayer from '$lib/components/shared/VideoPlayer.svelte';
  import VoiceMessagePlayer from '$lib/components/messages/VoiceMessagePlayer.svelte';
  import { downloadDecryptedFile } from '$lib/utils/fileDownload';
  import { Log } from '$lib/utils/Log';
  import type { AttachmentViewKind } from '$lib/mail/mailFormat';

  interface Props {
    /** Object URL of the downloaded bytes; the caller owns and revokes it. */
    url: string;
    /** The sanitised name, shown and used when saving. */
    fileName: string;
    kind: AttachmentViewKind;
    onClose: () => void;
  }

  let { url, fileName, kind, onClose }: Props = $props();

  function save() {
    Log.d('MAIL-UI', `attachment saved from the viewer (${kind})`);
    void downloadDecryptedFile(url, fileName);
  }
</script>

{#if kind === 'pdf'}
  <LazyOverlay name="PDF reader" load={loadPdfViewer} {onClose}>
    {#snippet children(PdfViewer)}
      <PdfViewer {url} {fileName} {onClose} onDownload={save} />
    {/snippet}
  </LazyOverlay>
{:else}
  <MediaLightbox open {onClose} title={fileName} onDownload={save}>
    {#if kind === 'image'}
      <img src={url} alt={fileName} class="h-full w-full object-contain select-none" />
    {:else if kind === 'video'}
      <VideoPlayer src={url} class="h-full w-full" />
    {:else}
      <div class="w-full max-w-md overflow-hidden rounded-3xl bg-white/10" data-mail-audio>
        <VoiceMessagePlayer src={url} onDownload={save} />
      </div>
    {/if}
  </MediaLightbox>
{/if}
