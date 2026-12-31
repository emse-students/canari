<script lang="ts">
  import { associationLogoSrc } from '$lib/associations/api';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import {
    ellipseBox,
    markerStyle,
    nudge,
    percentsOf,
    shareOf,
    type PinArea,
    type PinPoint,
  } from '$lib/canaquiz/pinView';

  /**
   * The picture of a pin question with what is drawn ON it: the player's own pin (interactive), the
   * author's circle, and the pins of a reveal. Everything is positioned in percent of the picture, so
   * the overlay follows the image whatever its size. `onPlace` makes the picture a tap target (and the
   * arrow keys move the pin: the keyboard way to place it); without it the stage only shows.
   */
  interface Props {
    imageUrl: string | null | undefined;
    alt?: string | null;
    /** The circle to draw (the author's area, or the right area at a reveal). */
    area?: PinArea | null;
    /** Pins to draw (a reveal): a `correct` flag colours it. */
    pins?: Array<{ x: number; y: number; correct?: boolean }>;
    /** The caller's own pin. */
    marker?: PinPoint | null;
    /** Accessible name of the tap target. */
    label?: string;
    onPlace?: (point: PinPoint) => void;
    /** Reports the natural size once the picture loaded (the editor derives `ratio` from it). */
    onImageSize?: (naturalWidth: number, naturalHeight: number) => void;
    large?: boolean;
  }

  let {
    imageUrl,
    alt = '',
    area = null,
    pins = [],
    marker = null,
    label = '',
    onPlace,
    onImageSize,
    large = false,
  }: Props = $props();

  const src = $derived(associationLogoSrc(imageUrl));
  let frame = $state<HTMLElement | null>(null);
  const circle = $derived(area ? ellipseBox(area) : null);
  const spoken = $derived(
    marker ? m.canaquiz_pin_placed(percentsOf(marker)) : m.canaquiz_pin_none()
  );

  function place(e: MouseEvent): void {
    // A click with no pointer (Enter or Space on the target) has no position: the arrows place it.
    if (!onPlace || !frame || (e.detail === 0 && e.clientX === 0 && e.clientY === 0)) return;
    const point = shareOf(e.clientX, e.clientY, frame.getBoundingClientRect());
    Log.d('CANAQUIZ', 'a pin is placed by a tap');
    onPlace(point);
  }

  function key(e: KeyboardEvent): void {
    if (!onPlace) return;
    const dir: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const d = dir[e.key];
    if (!d) return;
    e.preventDefault();
    Log.d('CANAQUIZ', 'a pin is moved by the arrow keys');
    onPlace(nudge(marker, d[0], d[1]));
  }
</script>

{#if src}
  <figure class="ps" class:large data-testid="canaquiz-pin-stage">
    <div class="frame" bind:this={frame}>
      <img
        {src}
        alt={alt ?? ''}
        loading="eager"
        decoding="async"
        draggable="false"
        onload={(e) => {
          const img = e.currentTarget as HTMLImageElement;
          onImageSize?.(img.naturalWidth, img.naturalHeight);
        }}
      />
      {#if circle}
        <i
          class="area"
          data-testid="canaquiz-pin-area"
          title={m.canaquiz_pin_area_shown()}
          style="left:{circle.left}%;top:{circle.top}%;width:{circle.width}%;height:{circle.height}%"
        ></i>
      {/if}
      {#each pins as p, i (i)}
        <i
          class="pin"
          class:good={p.correct === true}
          class:bad={p.correct === false}
          data-testid="canaquiz-pin"
          style={markerStyle(p)}
        ></i>
      {/each}
      {#if marker}
        <i
          class="mine"
          data-testid="canaquiz-pin-marker"
          title={m.canaquiz_pin_marker_label()}
          style={markerStyle(marker)}
        ></i>
      {/if}
      {#if onPlace}
        <button type="button" class="hit" aria-label={label} onclick={place} onkeydown={key}
        ></button>
      {/if}
    </div>
    {#if onPlace}<figcaption class="sr" aria-live="polite">{spoken}</figcaption>{/if}
  </figure>
{/if}

<style>
  .ps {
    margin: 0;
    display: flex;
    justify-content: center;
    min-height: 0;
    max-width: 100%;
  }
  .frame {
    position: relative;
    display: inline-block;
    line-height: 0;
    max-width: 100%;
    touch-action: manipulation;
  }
  img {
    display: block;
    width: auto;
    height: auto;
    max-width: 100%;
    max-height: 38vh;
    object-fit: contain;
    border-radius: var(--radius-lg);
    user-select: none;
  }
  .large img {
    max-height: 48vh;
  }
  .hit {
    position: absolute;
    inset: 0;
    background: transparent;
    border: 0;
    cursor: crosshair;
    border-radius: var(--radius-lg);
  }
  .hit:focus-visible {
    outline: 3px solid var(--cq-a, currentColor);
    outline-offset: 2px;
  }
  .area {
    position: absolute;
    border-radius: 50%;
    border: 3px solid var(--cq-b, #3b82f6);
    background: rgb(59 130 246 / 0.22);
    pointer-events: none;
  }
  .pin,
  .mine {
    position: absolute;
    width: 0.9rem;
    height: 0.9rem;
    margin: -0.45rem 0 0 -0.45rem;
    border-radius: 50%;
    background: var(--text-muted, #888);
    border: 2px solid #fff;
    pointer-events: none;
  }
  .pin.good {
    background: var(--cq-green, #22c55e);
  }
  .pin.bad {
    background: var(--text-muted, #888);
  }
  .mine {
    width: 1.5rem;
    height: 1.5rem;
    margin: -0.75rem 0 0 -0.75rem;
    background: var(--cq-a, #ef4444);
    box-shadow: 0 0 0 3px rgb(0 0 0 / 0.35);
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
