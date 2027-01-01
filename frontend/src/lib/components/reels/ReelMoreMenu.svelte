<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  /**
   * THE "..." OF THE CANAREELS ACTION COLUMN (owner, 2026-12-14, Instagram's Reels): the column keeps
   * the heart, the comments and the share; everything else - the download, the information, the
   * report - is one entry of this menu, so a landscape phone's short screen never clips the column.
   *
   * It only DRAWS the button and the popover; the rows are the caller's (`items`), so the menu knows
   * no action. A popover drawn in place and anchored to the button (opening LEFT of it, upward from
   * its bottom edge), not a portal: the column sits in a transformed track where a `fixed` box is
   * laid out against the track, and the rail's reaction drawer made the same choice.
   *
   * KEYBOARD AND SCREEN READER: the button is `aria-haspopup="menu"` with `aria-expanded`; the open
   * popover is a `role="menu"` of `menuitem`s, focus moves to the first row, the arrows, Home and End
   * walk it, Escape closes it WITHOUT closing the viewer (a capture listener, as the reaction
   * drawer's) and returns the focus to the button; a click outside closes it. On a phone it holds a
   * history entry, so Back closes the menu before the viewer.
   */
  import { tick, type Snippet } from 'svelte';
  import { Ellipsis } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { clickOutside } from '$lib/actions/clickOutside';
  import { bindHistoryOverlay } from '$lib/utils/bindHistoryOverlay.svelte';
  import { useOverlayLayer } from '$lib/utils/overlayLayer.svelte';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** The rows, drawn inside the menu; `close` shuts the menu (a row that finished its work). */
    items: Snippet<[() => void]>;
  }

  let { items }: Props = $props();

  let open = $state(false);
  let rootEl = $state<HTMLElement | null>(null);
  /** The "..." button, found from the root (`Button` keeps its element to itself). */
  const buttonEl = () => rootEl?.querySelector<HTMLElement>('[data-reel-more-button]') ?? null;
  let menuEl = $state<HTMLElement | null>(null);

  /** Registered while open: z-index by open order, the last opened on top (`utils/overlayStack.ts`). */
  const layer = useOverlayLayer(() => open, 'ReelMoreMenu');

  const overlay = bindHistoryOverlay(
    () => open,
    () => close(false)
  );

  function rows(): HTMLElement[] {
    return [...(menuEl?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])];
  }

  async function openMenu() {
    console.debug('[reel-more] menu opened');
    open = true;
    await tick();
    rows()[0]?.focus();
  }

  function close(refocus: boolean) {
    if (!open) return;
    console.debug('[reel-more] menu closed');
    open = false;
    if (refocus) buttonEl()?.focus();
  }

  /** Escape closes the menu wherever the focus is, before the viewer's own Escape sees the key. */
  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !open) return;
    e.preventDefault();
    e.stopPropagation();
    overlay.dismissFromUi();
    buttonEl()?.focus();
  }

  $effect(() => {
    if (!open) return;
    window.addEventListener('keydown', onWindowKeydown, true);
    return () => window.removeEventListener('keydown', onWindowKeydown, true);
  });

  function onMenuKeydown(e: KeyboardEvent) {
    const all = rows();
    const at = all.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === 'ArrowDown') next = at < 0 ? 0 : (at + 1) % all.length;
    else if (e.key === 'ArrowUp')
      next = at < 0 ? all.length - 1 : (at - 1 + all.length) % all.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = all.length - 1;
    if (next < 0) return;
    e.preventDefault();
    all[next]?.focus();
  }
</script>

<div
  bind:this={rootEl}
  class="relative flex flex-col items-center"
  {@attach fromAction(clickOutside, () => () => close(false))}
  data-reel-more
>
  <Button
    variant="bare"
    class="ui-icon-button motion-press focus-visible:ring-accent-icon rounded-full outline-none focus-visible:ring-2"
    aria-haspopup="menu"
    aria-expanded={open}
    aria-label={m.post_more_actions_label()}
    title={m.post_more_actions_label()}
    onclick={() => (open ? close(false) : void openMenu())}
    data-reel-more-button
  >
    <Ellipsis size={28} strokeWidth={2} class="drop-shadow-md" aria-hidden="true" />
  </Button>
  {#if open}
    <div
      bind:this={menuEl}
      style:z-index={layer.z}
      class="glass-chrome border-cn-border absolute right-full bottom-0 mr-2 flex max-h-[calc(100dvh-4rem)] w-56 max-w-[70vw] flex-col gap-0.5 overflow-y-auto rounded-xl p-1.5"
      role="menu"
      aria-label={m.post_more_actions_label()}
      tabindex="-1"
      onkeydown={onMenuKeydown}
      data-reel-more-menu
    >
      {@render items(() => close(true))}
    </div>
  {/if}
</div>
