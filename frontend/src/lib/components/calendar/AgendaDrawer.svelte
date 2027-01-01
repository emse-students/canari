<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import { X } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import type { Snippet } from 'svelte';
  import { portal } from '$lib/actions/portal';
  import { focusTrap } from '$lib/actions/focusTrap.svelte';
  import { bindHistoryOverlay } from '$lib/utils/bindHistoryOverlay.svelte';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  /**
   * THE "A VENIR" COLUMN WHEN THERE IS NO ROOM FOR IT (owner, 2026-12-18): from the right edge, over
   * the page, opened by a button. The system Back closes it (the history stack), like every overlay.
   */
  interface Props {
    open: boolean;
    title: string;
    onClose: () => void;
    children: Snippet;
  }

  let { open, title, onClose, children }: Props = $props();

  bindHistoryOverlay(
    () => open,
    () => {
      Log.d('calendar.drawer: closed by Back');
      onClose();
    }
  );

  let dialog = $state<HTMLElement | null>(null);

  /**
   * FOCUS MOVES IN AFTER THE PORTAL HAS MOVED THE DRAWER: `focusTrap` focuses on mount, but the portal
   * then re-parents the node, and re-parenting drops focus. An effect runs once the node is in place.
   * `focusTrap` keeps Tab inside and gives the focus back to the opener on close.
   */
  $effect(() => {
    if (!dialog) return;
    Log.d('calendar.drawer: opened, focus moved inside');
    dialog
      .querySelector<HTMLElement>('button:not([tabindex="-1"])')
      ?.focus({ preventScroll: true });
  });

  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    onClose();
  }
</script>

{#if open}
  <div {@attach fromAction(portal)} class="fixed inset-0 z-(--z-page-overlay)" data-agenda-drawer>
    <Button
      variant="bare"
      class="absolute inset-0 cursor-default bg-black/40"
      aria-label={m.common_close_label()}
      onclick={onClose}
      tabindex={-1}
    />
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabindex="-1"
      bind:this={dialog}
      {@attach fromAction(focusTrap)}
      onkeydown={onKeydown}
      class="bg-cn-surface absolute inset-y-0 right-0 flex w-96 max-w-full flex-col shadow-xl"
    >
      <div class="flex items-center justify-between gap-2 px-5 pt-5 pb-2">
        <h2 class="text-text-main text-lg font-bold">{title}</h2>
        <Button variant="ghost" icon aria-label={m.common_close_label()} onclick={onClose}>
          <X size={20} />
        </Button>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        {@render children()}
      </div>
    </div>
  </div>
{/if}
