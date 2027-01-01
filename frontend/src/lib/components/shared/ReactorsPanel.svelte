<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  /**
   * THE HOVER PREVIEW OF "WHO REACTED": a few names and "et N autres", nothing more.
   *
   * It used to be the whole list, in a dark tooltip with no avatars, tabs or actions, unusable on a
   * touch screen (owner, 2026-12-06). The list is now `ReactorsDialog`; this is only the desktop
   * convenience that says who is behind a badge without opening anything. Under WCAG 1.4.13 it is
   * dismissible (Escape, any other action), hoverable (the host keeps it while the pointer is on it)
   * and persistent, and it holds NO control: a click on it is a pointer shortcut to the dialog, and
   * the keyboard and touch reach the dialog through Shift+Enter and a hold on the badge.
   *
   * PLACEMENT IS THE SHARED ACTION'S (`bindFixedPopover`), NEVER THIS COMPONENT'S: it clamps both
   * axes, flips above the anchor and follows scroll (reports of 2026-09-18).
   */
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import { portal } from '$lib/actions/portal';
  import { bindFixedPopover } from '$lib/actions/fixedPopover';
  import { PREVIEW_NAMES } from '$lib/utils/reactors';
  import { userDisplayNames } from '$lib/utils/users/displayNames.svelte';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** The badge the preview belongs to - where it is placed. */
    anchor: HTMLElement | null;
    /** The reaction being named. `null` closes the preview. */
    emoji: string | null;
    /** Label beside the emoji - the reaction's own name where it has one. */
    label?: string;
    /** The VISIBLE reactors (blocked ones already removed), the reader first. */
    userIds: string[];
    currentUserId?: string | null;
    /** DOM id, so the badge can name the preview in `aria-describedby` while it is open. */
    id?: string;
    /** Pointer shortcut to the full dialog. */
    onOpen: () => void;
    /** Called when the preview closes - on the reader's next action, or Escape. */
    onClose: () => void;
    /** The pointer entered or left the preview itself (the host keeps it open while it is on it). */
    onHover?: (inside: boolean) => void;
  }

  let { anchor, emoji, label, userIds, currentUserId, id, onOpen, onClose, onHover }: Props =
    $props();

  let panelEl = $state<HTMLElement | null>(null);

  const shownIds = $derived(userIds.slice(0, PREVIEW_NAMES));
  const hidden = $derived(Math.max(0, userIds.length - shownIds.length));
  const names = userDisplayNames(() => (emoji ? shownIds : []));

  $effect(() => {
    if (!emoji || !panelEl || !anchor) return;
    return bindFixedPopover(panelEl, {
      anchor: () => anchor,
      offset: 6,
      estimatedHeight: window.innerHeight,
    });
  });

  /**
   * THE PREVIEW LIVES UNTIL THE READER'S NEXT ACTION (user, 2026-10-01): a press outside it, a
   * scroll, the wheel, a key and a resize close it. A press INSIDE it is the click that opens the
   * dialog, so it is left alone. Capture, because `scroll` does not bubble.
   */
  $effect(() => {
    if (!emoji) return;
    const close = (e: Event) => {
      if (e.type === 'pointerdown' && e.target instanceof Node && panelEl?.contains(e.target))
        return;
      Log.d('ReactorsPanel.close', { type: e.type });
      onClose();
    };
    const events = ['pointerdown', 'scroll', 'wheel', 'keydown', 'resize'] as const;
    for (const type of events)
      window.addEventListener(type, close, { capture: true, passive: true });
    return () => {
      for (const type of events) window.removeEventListener(type, close, { capture: true });
    };
  });

  function nameOf(userId: string): string {
    return userId === currentUserId ? m.reactors_you_label() : (names.get(userId) ?? userId);
  }
</script>

{#if emoji}
  <!--
    A tooltip holds no control, so this has none: the click is a pointer-only shortcut and the
    keyboard (Shift+Enter on the badge) has its own way to the dialog.
  -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    {@attach fromAction(portal)}
    bind:this={panelEl}
    class="bg-cn-tooltip text-2xs fixed z-(--z-tooltip) max-w-56 min-w-40 cursor-pointer rounded-xl px-3 py-2.5 font-medium text-white shadow-xl"
    role="tooltip"
    {id}
    onclick={onOpen}
    onpointerenter={() => onHover?.(true)}
    onpointerleave={() => onHover?.(false)}
  >
    <p class="text-2xs mb-1.5 font-bold text-white/60">
      <EmojiText text={emoji} />{#if label}&nbsp;{label}{/if}
    </p>
    <ul class="space-y-0.5">
      {#each shownIds as userId (userId)}
        <li class="text-fade"><EmojiText text={nameOf(userId)} /></li>
      {/each}
      {#if hidden > 0}
        <li class="text-fade text-white/60 italic">{m.reactors_and_others({ count: hidden })}</li>
      {/if}
    </ul>
  </div>
{/if}
