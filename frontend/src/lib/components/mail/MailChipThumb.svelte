<script lang="ts">
  /**
   * THE THUMBNAIL OF A PICTURE ON A COMPOSER CHIP (owner's benchmark, 2026-12-08: Gmail, Outlook and Apple
   * Mail show what is attached). Drawn from the bytes the composer already holds - no request, no upload
   * read back - as an object URL that is revoked when the chip goes. A file that is not a small raster
   * picture draws nothing here: its chip keeps its name and size.
   */
  import { attachmentBlob } from '$lib/mail/mailAttachmentView.svelte';
  import { chipThumbEligible } from '$lib/mail/mailFormat';
  import { Log } from '$lib/utils/Log';

  interface Props {
    /** The file's bytes, when the composer holds them (a file of a reopened draft not fetched yet has none). */
    bytes?: Uint8Array | Blob;
    contentType: string;
    size: number;
  }

  let { bytes, contentType, size }: Props = $props();

  let url = $state<string | null>(null);

  $effect(() => {
    if (!bytes || !chipThumbEligible(contentType, size)) {
      url = null;
      return;
    }
    let made: string | null = null;
    try {
      made = URL.createObjectURL(attachmentBlob(bytes, contentType));
    } catch (err) {
      Log.w('MAIL-UI', `ERROR: a chip thumbnail could not be made (${String(err)})`);
    }
    url = made;
    return () => {
      if (made) URL.revokeObjectURL(made);
    };
  });
</script>

{#if url}
  <img
    src={url}
    alt=""
    class="bg-cn-surface-alt h-10 w-10 shrink-0 rounded-md object-cover"
    data-mail-chip-thumb
    onerror={() => {
      Log.w('MAIL-UI', 'ERROR: a chip thumbnail did not decode - the chip keeps its name');
      url = null;
    }}
  />
{/if}
