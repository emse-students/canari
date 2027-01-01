<script lang="ts">
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import { fade, fly } from 'svelte/transition';
  import { Log } from '$lib/utils/Log';
  import {
    toastStore,
    dismissToast,
    dismissToastByReader,
    pauseToast,
    resumeToast,
    noticeMotionMs,
    type Toast,
  } from '$lib/stores/toast.svelte';

  /**
   * ONE SMALL PILL (a soft surface from the tokens, readable in light and dark), never a stack (owner, 2026-12-10): short text, no icon, no close cross.
   * It sits just above the bottom bar (and the keyboard, and the home indicator) on a phone and at
   * the bottom centre on a desktop. A tap on the pill closes it; an error may carry one action.
   *
   * The countdown stops while the pointer is over the pill or it has the focus, and resumes after.
   *
   * The two live regions are ALWAYS in the DOM, and the pill goes into the one matching its kind:
   * a region added together with its text is announced by few screen readers, one that exists first
   * and then changes is announced by all. A notice is polite, an error assertive.
   *
   * The transitions are `|global`: the pill sits in a `{#key}` nested in an `{#if}`, and a local
   * transition plays only when its OWN block is toggled, so with the `{#if}` ending the pill it was
   * silently skipped and the pill vanished at once (owner, 2026-12-14).
   */
  const current = $derived(toastStore.current);
</script>

{#snippet pill(toast: Toast)}
  <div
    role={toast.type === 'error' ? 'alert' : 'status'}
    data-toast={toast.type}
    data-toast-id={toast.id}
    in:fly|global={{ y: 8, duration: noticeMotionMs(150) }}
    out:fade|global={{ duration: noticeMotionMs(150) }}
    onpointerenter={() => pauseToast(toast.id)}
    onpointerleave={() => resumeToast(toast.id)}
    onfocusin={() => pauseToast(toast.id)}
    onfocusout={() => resumeToast(toast.id)}
    class="bg-surface-elevated text-text-main pointer-events-auto flex max-w-full items-center gap-3 rounded-full border px-4 py-2 shadow-lg {toast.type ===
    'error'
      ? 'border-red-400'
      : 'border-cn-border'}"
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
      {const action = $derived(toast.action)}
      <button
        type="button"
        onclick={(event) => {
          // Read from the store, never from the snippet argument: a fading pill's argument already
          // points at nothing. The pill's own id stays on its element.
          const pillId = Number(
            (event.currentTarget as HTMLElement).closest<HTMLElement>('[data-toast-id]')?.dataset
              .toastId
          );
          const live = toastStore.current;
          if (!live || live.id !== pillId || !live.action) {
            // The pill is fading out: its stay already ended, so its action no longer acts.
            Log.d('TOAST', 'an action tapped while its pill fades out - ignored');
            return;
          }
          const run = live.action.run;
          dismissToast(live.id);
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
