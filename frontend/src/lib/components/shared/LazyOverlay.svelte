<script lang="ts" generics="P extends Record<string, unknown>">
  /**
   * AN OVERLAY WHOSE CODE IS FETCHED WHEN IT IS OPENED (WP-W5): the CanaReel viewer, the camera and
   * the PDF reader serve no first screen, so no route pays for them at boot. A spinner stands in
   * while the chunk arrives (a tap on it closes), and a load that fails says so and closes, so a
   * weak link never leaves a dead tap. The failed address is classified by `vite:preloadError`
   * (`chunkTransport.ts`); nothing is retried here, because an engine may keep a failed import for
   * the life of the document.
   *
   * Mount it only while the overlay is wanted (`{#if open}`): the load starts on mount.
   */
  import { untrack, type Component } from 'svelte';
  import { LoaderCircle } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { fromAction } from 'svelte/attachments';
  import { portal } from '$lib/actions/portal';
  import { useOverlayLayer } from '$lib/utils/overlayLayer.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';

  interface Props {
    /** One of the loaders of `lazyOverlays.ts`. Read once, on mount. */
    load: () => Promise<{ default: Component<P> }>;
    /** The loaded component's props; they stay reactive. */
    props: P;
    /** Closes the overlay: the caller's own close. */
    onClose: () => void;
    /** Names the overlay in the logs. */
    name: string;
  }

  let { load, props, onClose, name }: Props = $props();

  let loading = $state(true);
  const layer = useOverlayLayer(() => loading, 'LazyOverlay');

  const pending = untrack(() => {
    Log.d('LazyOverlay', `loading ${name}`);
    return load()
      .catch((error: unknown) => {
        Log.w('LazyOverlay', `${name} did not load, closing`, error);
        showToast(m.overlay_load_failed(), 'error');
        onClose();
        return null;
      })
      .finally(() => {
        loading = false;
      });
  });
</script>

{#await pending}
  <div
    {@attach fromAction(portal)}
    class="fixed inset-0 bg-black/60 text-white/80"
    style:z-index={layer.z}
  >
    <Button
      variant="bare"
      class="h-full w-full"
      aria-label={m.overlay_loading_cancel()}
      onclick={onClose}
    >
      <LoaderCircle size={36} strokeWidth={2} class="animate-spin motion-reduce:animate-none" />
    </Button>
  </div>
{:then mod}
  {#if mod}
    <mod.default {...props} />
  {/if}
{/await}
