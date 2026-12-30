<script lang="ts">
  /**
   * THE FILES OF A FULL-SCREEN PAGE, AS CHIPS UNDER ITS CAPTION (owner, 2026-12-30: "Medias en plein
   * ecran, fichiers en pastilles"). A post of a video and an HTML file is a CanaReel; the file is
   * not dropped (principle 7, the essential is never lost) but drawn as the row the feed card's
   * card zone draws: `PostMedia` in its compact form - icon, name, size - which fetches nothing
   * until the reader taps, then opens or downloads through the app's own file handling (decrypted
   * with the key of its ref, in-app reader, share sheet), exactly as on the card. An audio is a
   * chip too, drawn as the card zone draws it.
   *
   * Pointer-active inside the caption's pointer-transparent block, and out of the double tap, so a
   * tap on a chip opens the file and never likes the post.
   */
  import PostMedia from '$lib/components/posts/PostMedia.svelte';
  import type { PostMediaRef } from '$lib/posts/api';
  import type { MediaViewerInfo } from '$lib/utils/mediaViewerInfo';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** The attachments that are not a picture or a video (`fullScreenFilesOf`), in the post's order. */
    files: PostMediaRef[];
    /** Who published the post and when: the file viewer's title and information panel. */
    postInfo: Pick<MediaViewerInfo, 'senderName' | 'sentAt'>;
    /**
     * The slide is not the one on screen (a preloaded neighbour): the chips draw from metadata and
     * fetch nothing, as the card zone's `deferred` rows do. A compact file already waits for a tap;
     * an audio chip downloads unless this holds it back.
     */
    deferred?: boolean;
  }

  let { files, postInfo, deferred = false }: Props = $props();
</script>

{#if files.length > 0}
  <div
    class="pointer-events-auto mt-2 flex max-h-[30dvh] shrink-0 touch-pan-y flex-col gap-2 overflow-y-auto overscroll-contain"
    role="group"
    aria-label={m.reels_file_chips_label()}
    data-no-double-tap
    data-reel-file-chips
  >
    {#each files as file, i (`${i}:${file.mediaId}`)}
      <PostMedia media={file} compact {deferred} {postInfo} />
    {/each}
  </div>
{/if}
