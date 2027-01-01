<script lang="ts">
  import { untrack } from 'svelte';
  import type { PostEntity } from '$lib/posts/api';
  import { currentUserId } from '$lib/stores/user';
  import { Log } from '$lib/utils/Log';
  import LazyOverlay from '$lib/components/shared/LazyOverlay.svelte';
  import { loadReelViewer } from '$lib/components/shared/lazyOverlays';

  /**
   * THE REELS VIEWER OPENED FROM A SHARED LINK (user, 2026-10-23, sharing lot S6): a card that
   * stands for a reel - the generic `LinkPreviewCard` and the chat's `SharedPostCard` - opens the
   * reel in the viewer, started on it and continuing with the others, as Instagram opens a shared
   * reel. ONE implementation for both cards, with a live token read at the open. The viewer is
   * loaded on open (`lazyOverlays.ts`), as by every other caller.
   */
  interface Props {
    /** The reel to show, or `null` while the viewer is closed. Set on the tap. */
    reel: PostEntity | null;
    /** The caller's log tag, so a line names the card that opened the viewer. */
    logTag: string;
    /** Closes the viewer: the caller sets {@link reel} back to `null`. */
    onClose: () => void;
  }

  let { reel, logTag, onClose }: Props = $props();

  /**
   * The reel the viewer was opened on. Never set back to `null`: the viewer's own props are
   * re-read during its teardown, and an `{#if}` does not guard that read (durable-rules, "AN `{#if}`
   * IS A VISUAL GUARD") - the block is closed by {@link reel} going `null` instead.
   */
  let loadedReel = $state<PostEntity | null>(null);

  /** The effect is keyed on the reel's id, never on the object a refetch may hand in anew. */
  const reelId = $derived(reel?.id ?? null);

  $effect(() => {
    if (!reelId) return;
    const target = untrack(() => reel);
    const tag = untrack(() => logTag);
    if (!target) return;
    Log.d(tag, `opening the shared reel ${target.id.slice(0, 8)} in the viewer`);
    loadedReel = target;
  });
</script>

{#if reel && loadedReel?.id === reel.id}
  <LazyOverlay name="shared reel viewer" load={loadReelViewer} {onClose}>
    {#snippet children(Viewer)}
      <Viewer startPost={loadedReel ?? reel} likerId={currentUserId() ?? undefined} {onClose} />
    {/snippet}
  </LazyOverlay>
{/if}
