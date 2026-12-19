<script lang="ts">
  /**
   * THE HOVER CARD of a desktop pointer: a small card beside the lesson under it, never taking the
   * pointer (the lesson itself stays the target), placed from the lesson's own rectangle.
   *
   * PORTALLED to the body: the card is `fixed` and placed in VIEWPORT coordinates, but a section
   * backdrop or a glass ancestor (`backdrop-filter`, `will-change: transform`) makes that ancestor its
   * containing block, which pushed the card away from the lesson by the ancestor's own offset.
   *
   * PINNED (a desktop click, owner 2026-12-19, "Le clic fige la carte"): the same card at the same
   * place, but it now takes the pointer (its text can be selected and copied), carries the
   * description, is a non-modal dialog and takes the focus; the page lets it go on Escape, a click
   * elsewhere or a click on another lesson (which moves it).
   */
  import TimetableEventDetail from './TimetableEventDetail.svelte';
  import { portal } from '$lib/actions/portal';
  import { Log } from '$lib/utils/Log';
  import type { CalEvent } from '$lib/timetable/timetableLogic';

  interface Props {
    event: CalEvent | null;
    anchor: HTMLElement | null;
    /** Pinned by a click: interactive and focused, instead of a tooltip the pointer passes through. */
    pinned?: boolean;
  }

  let { event, anchor, pinned = false }: Props = $props();

  let card = $state<HTMLElement | null>(null);

  // A pinned card is where the keyboard goes next: Escape (handled by the page) hands it back. It
  // re-runs when the pin MOVES to another lesson (the event changes), so focus follows the card.
  $effect(() => {
    void event;
    if (pinned && card) {
      Log.d('timetable', 'pinned card focused');
      card.focus({ preventScroll: true });
    }
  });

  /** Room the card needs to the right of the lesson before it flips to the left. */
  const CARD_WIDTH = 288;
  const GAP = 8;

  /**
   * Bumped by a scroll (any scroller) or a resize while a card shows: the placement reads the lesson's
   * rectangle, which no state change announces. FOLLOWING (rather than closing) is the one rule, so a
   * pinned card scrolled with its page never floats away from its lesson, and a hover card the pointer
   * has not yet left does the same.
   */
  let layoutTick = $state(0);

  const place = $derived.by(() => {
    void layoutTick;
    if (!event || !anchor) return null;
    const r = anchor.getBoundingClientRect();
    const fitsRight = r.right + GAP + CARD_WIDTH <= window.innerWidth;
    const left = fitsRight ? r.right + GAP : Math.max(GAP, r.left - GAP - CARD_WIDTH);
    const top = Math.max(GAP, Math.min(r.top, window.innerHeight - 200));
    return { left, top };
  });
</script>

<!-- Capture: a scroll does not bubble, and the grid is not the only scroller above a lesson. -->
<svelte:window onscrollcapture={() => layoutTick++} onresize={() => layoutTick++} />

{#if event && place}
  <!-- A pinned card is a focus target of its own (a non-modal dialog the page hands back on Escape). -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div
    use:portal
    bind:this={card}
    class="bg-surface-elevated border-cn-border fixed z-50 w-72 rounded-2xl border p-1 shadow-xl {pinned
      ? 'max-h-[70vh] overflow-y-auto outline-none'
      : 'pointer-events-none'}"
    style:left="{place.left}px"
    style:top="{place.top}px"
    role={pinned ? 'dialog' : 'tooltip'}
    aria-label={pinned ? event.title : undefined}
    tabindex={pinned ? -1 : undefined}
    data-timetable-hover-card
    data-pinned={pinned ? '' : undefined}
  >
    <TimetableEventDetail {event} compact={!pinned} />
  </div>
{/if}
