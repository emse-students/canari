<script lang="ts">
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import { fade, fly } from 'svelte/transition';
  import {
    toastStore,
    dismissToast,
    dismissToastByReader,
    noticeMotionMs,
    type Toast,
  } from '$lib/stores/toast.svelte';

  /**
   * ONE SMALL DARK PILL, never a stack (owner, 2026-12-10): short text, no icon, no close cross.
   * It sits just above the bottom bar (and the keyboard, and the home indicator) on a phone and at
   * the bottom centre on a desktop. A tap on the pill closes it; an error may carry one action.
   *
   * The two live regions are ALWAYS in the DOM, and the pill goes into the one matching its kind:
   * a region added together with its text is announced by few screen readers, one that exists first
   * and then changes is announced by all. A notice is polite, an error assertive.
   */
  const current = $derived(toastStore.current);
</script>

{#snippet pill(toast: Toast)}
  <div
    role={toast.type === 'error' ? 'alert' : 'status'}
    data-toast={toast.type}
    in:fly={{ y: 8, duration: noticeMotionMs(150) }}
    out:fade={{ duration: noticeMotionMs(150) }}
    class="pointer-events-auto flex max-w-full items-center gap-3 rounded-full border bg-neutral-900 px-4 py-2 text-white shadow-lg {toast.type ===
    'error'
      ? 'border-red-400'
      : 'border-white/10'}"
  >
    <button
      type="button"
      disabled={toast.pinned}
      onclick={() => dismissToastByReader(toast.id)}
      class="min-w-0 flex-1 text-left text-sm leading-snug font-medium"
    >
      <EmojiText text={toast.message} />
    </button>
    {#if toast?.action}
      {@const action = toast.action}
      <button
        type="button"
        onclick={() => {
          const run = action.run;
          dismissToast(toast.id);
          run();
        }}
        class="-my-1 shrink-0 rounded-full px-2 py-1 text-sm font-bold underline-offset-2 hover:underline"
      >
        {action.label}
      </button>
    {/if}
  </div>
{/snippet}

<!-- ABOVE THE BOTTOM BAR on a phone (`--bottom-nav-reserve` already carries the home indicator),
     and above the keyboard; bottom centre on a desktop. The container never takes a touch itself. -->
<div
  class="pointer-events-none fixed right-4 bottom-[calc(var(--bottom-nav-reserve)+var(--keyboard-occlusion-bottom,0px)+0.75rem)] left-4 z-(--z-toast) flex justify-center md:right-auto md:bottom-[calc(1.5rem+var(--keyboard-occlusion-bottom,0px))] md:left-1/2 md:w-auto md:max-w-md md:-translate-x-1/2"
>
  <div aria-live="polite" aria-atomic="true" class="flex max-w-full justify-center">
    {#if current && current.type === 'info'}
      {#key current.id}{@render pill(current)}{/key}
    {/if}
  </div>
  <div aria-live="assertive" aria-atomic="true" class="flex max-w-full justify-center">
    {#if current && current.type === 'error'}
      {#key current.id}{@render pill(current)}{/key}
    {/if}
  </div>
</div>
