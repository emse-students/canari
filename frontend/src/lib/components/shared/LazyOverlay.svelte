<script lang="ts" generics="C">
  /**
   * AN OVERLAY WHOSE CODE IS FETCHED WHEN IT IS OPENED (WP-W5): the CanaReel viewer, the camera and
   * the PDF reader serve no first screen, so no route pays for them at boot.
   *
   * THE CALLER WRITES THE CHILD'S PROPS ITSELF, in the `children` snippet, never as one object this
   * component spreads: a spread makes every prop of the child depend on every field, so one busy flag
   * rebuilt the reel list and sent the viewer back to its first reel.
   *
   * WHILE THE CHUNK ARRIVES it is an overlay like the one it stands for: it holds a history entry
   * (Back closes it), answers Escape and a tap, takes the focus and takes the keyboard down. A load
   * that fails says so and closes; one the reader already closed says nothing. The failed address is
   * classified by `vite:preloadError` (`chunkTransport.ts`); nothing is retried here, because an
   * engine may keep a failed import for the life of the document.
   *
   * Mount it only while the overlay is wanted (`{#if open}`): the load starts on mount.
   */
  import { onDestroy, untrack, type Snippet } from 'svelte';
  import { LoaderCircle } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { fromAction } from 'svelte/attachments';
  import { portal } from '$lib/actions/portal';
  import { coversScreen } from '$lib/actions/coversScreen.svelte';
  import { useOverlayLayer } from '$lib/utils/overlayLayer.svelte';
  import { bindHistoryOverlay } from '$lib/utils/bindHistoryOverlay.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';

  interface Props {
    /** One of the loaders of `lazyOverlays.ts`. Read once, on mount. */
    load: () => Promise<{ default: C }>;
    /** Draws the loaded component, handed to it, with its props written out. */
    children: Snippet<[C]>;
    /** Closes the overlay: the caller's own close. */
    onClose: () => void;
    /** Names the overlay in the logs. */
    name: string;
  }

  let { load, children, onClose, name }: Props = $props();

  let loading = $state(true);
  let spinner = $state<HTMLButtonElement | null>(null);
  /** False once the reader closed the wait or the caller removed it: nothing is said after that. */
  let wanted = true;

  const layer = useOverlayLayer(() => loading, 'LazyOverlay');
  const history = bindHistoryOverlay(
    () => loading,
    () => cancel()
  );

  // THE KEYBOARD GOES AT THE TAP, not when the chunk lands: a focused composer would keep it up.
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  opener?.blur();

  /**
   * Gives the focus back to what opened the overlay, when the wait ends either way. Never to a text
   * field: that would raise the keyboard under the overlay. What happens when the LOADED component
   * closes is its own: the PDF reader's focus trap (`FullScreenViewer`) records this element and
   * returns to it; the reel viewer and the camera restore nothing.
   */
  function handFocusBack() {
    if (!opener?.isConnected || opener.matches('input, textarea, [contenteditable]')) return;
    opener.focus({ preventScroll: true });
  }

  /** The reader's own close of the wait (tap, Escape, Back). */
  function cancel() {
    if (!wanted) return;
    Log.d('LazyOverlay', `${name} closed while loading`);
    wanted = false;
    handFocusBack();
    onClose();
  }

  /** Releases what the wait held, before the loaded component takes its own history entry. */
  function settle() {
    loading = false;
    history.syncOpen();
    if (wanted) handFocusBack();
  }

  const pending = untrack(() => {
    Log.d('LazyOverlay', `loading ${name}`);
    return load().then(
      (mod) => {
        settle();
        return wanted ? mod : null;
      },
      (error: unknown) => {
        settle();
        if (!wanted) {
          Log.d('LazyOverlay', `${name} did not load, after the reader closed it`, error);
          return null;
        }
        Log.w('LazyOverlay', `${name} did not load, closing`, error);
        showToast(m.overlay_load_failed(), 'error');
        onClose();
        return null;
      }
    );
  });

  onDestroy(() => (wanted = false));

  $effect(() => spinner?.focus({ preventScroll: true }));

  function onKeydown(e: KeyboardEvent) {
    if (!loading || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
  }
</script>

<svelte:window onkeydowncapture={onKeydown} />

{#await pending}
  <div
    {@attach fromAction(portal)}
    {@attach fromAction(coversScreen, () => true)}
    class="fixed inset-0 bg-black/60 text-white/80"
    style:z-index={layer.z}
  >
    <Button
      variant="bare"
      class="h-full w-full"
      bind:el={spinner}
      aria-label={m.overlay_loading_cancel()}
      onclick={cancel}
    >
      <LoaderCircle size={36} strokeWidth={2} class="animate-spin motion-reduce:animate-none" />
    </Button>
  </div>
{:then mod}
  {#if mod}
    {@render children(mod.default)}
  {/if}
{/await}
