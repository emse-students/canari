<script lang="ts">
  /**
   * THE CROP OF THE PROFILE PHOTO (owner, 2026-12-06): the member's MiGallery photo with a square to
   * move and to resize. The square is held to `legalSquare` at every gesture - inside the photo, never
   * smaller than their face, always holding it - so what is sent is a square the server will accept.
   * The square is three per-mille integers; no image leaves the device, so nothing needs moderating.
   */
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import {
    defaultSquare,
    legalSquare,
    minSidePx,
    squareIsLegal,
    squarePx,
    type FaceBox,
    type Square,
  } from '$lib/avatarChoice/crop';

  interface Props {
    /** The preview picture (a blob URL). */
    src: string;
    /** The member's face in the photo, fractions 0..1. */
    face: FaceBox;
    /** A square already chosen on this very photo, to start from; the default square otherwise. */
    initial?: Square | null;
    /** Every legal square the member lands on, and the first one. */
    onchange: (square: Square) => void;
  }

  let { src, face, initial = null, onchange }: Props = $props();

  let img = $state<HTMLImageElement | null>(null);
  let natW = $state(0);
  let natH = $state(0);
  let square = $state<Square | null>(null);
  let drag: { px: number; py: number; left: number; top: number } | null = null;

  const shorter = $derived(Math.min(natW, natH));
  /** The slider's floor: the face's extent, as per-mille of the shorter side. */
  const minS = $derived(
    natW > 0 ? Math.min(1000, Math.ceil((minSidePx(face, natW, natH) / shorter) * 1000)) : 1
  );
  const box = $derived(square && natW > 0 ? squarePx(square, natW, natH) : null);

  function set(next: Square) {
    square = next;
    onchange(next);
  }

  function loaded() {
    if (!img) return;
    natW = img.naturalWidth;
    natH = img.naturalHeight;
    const start =
      initial && squareIsLegal(initial, face, natW, natH)
        ? initial
        : defaultSquare(face, natW, natH);
    Log.d('AvatarCropper', 'photo loaded, first square set');
    set(start);
  }

  /** Displayed pixels to photo pixels. */
  function scale(): number {
    return img && img.clientWidth > 0 ? natW / img.clientWidth : 1;
  }

  function down(e: PointerEvent) {
    if (!box) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag = { px: e.clientX, py: e.clientY, left: box.left, top: box.top };
  }

  function move(e: PointerEvent) {
    if (!drag || !box) return;
    const k = scale();
    set(
      legalSquare(
        {
          leftPx: drag.left + (e.clientX - drag.px) * k,
          topPx: drag.top + (e.clientY - drag.py) * k,
          sidePx: box.side,
        },
        face,
        natW,
        natH
      )
    );
  }

  function up() {
    drag = null;
  }

  /** Arrow keys nudge the square, so the crop is reachable without a pointer. */
  function key(e: KeyboardEvent) {
    if (!box) return;
    const step = Math.max(2, natW / 100);
    const d: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const delta = d[e.key];
    if (!delta) return;
    e.preventDefault();
    set(
      legalSquare(
        { leftPx: box.left + delta[0], topPx: box.top + delta[1], sidePx: box.side },
        face,
        natW,
        natH
      )
    );
  }

  /** Resizes around the square's centre. */
  function resize(e: Event) {
    if (!box) return;
    const side = (Number((e.currentTarget as HTMLInputElement).value) / 1000) * shorter;
    const cx = box.left + box.side / 2;
    const cy = box.top + box.side / 2;
    set(
      legalSquare({ leftPx: cx - side / 2, topPx: cy - side / 2, sidePx: side }, face, natW, natH)
    );
  }
</script>

<div class="flex flex-col gap-3">
  <div
    class="bg-cn-surface-alt relative mx-auto w-full max-w-md touch-none overflow-hidden rounded-2xl select-none"
  >
    <img
      bind:this={img}
      {src}
      alt=""
      draggable="false"
      class="block h-auto w-full"
      onload={loaded}
    />
    {#if box}
      <!-- The square: everything outside it is dimmed by the box-shadow, so the cut reads as a cut. -->
      <div
        role="slider"
        tabindex="0"
        aria-label={m.avatar_choice_crop_area()}
        aria-valuemin={minS}
        aria-valuemax={1000}
        aria-valuenow={square?.s ?? 0}
        data-testid="avatar-crop-square"
        class="border-accent focus-visible:ring-accent/50 absolute cursor-move rounded-full border-2 shadow-[0_0_0_9999px_rgb(0_0_0/0.55)] outline-none focus-visible:ring-4"
        style="left: {(box.left / natW) * 100}%; top: {(box.top / natH) * 100}%; width: {(box.side /
          natW) *
          100}%; aspect-ratio: 1;"
        onpointerdown={down}
        onpointermove={move}
        onpointerup={up}
        onpointercancel={up}
        onkeydown={key}
      ></div>
    {/if}
  </div>
  <p class="text-text-muted text-sm">{m.avatar_choice_crop_hint()}</p>
  <label class="flex flex-col gap-1 text-sm font-semibold">
    <span class="text-text-main">{m.avatar_choice_crop_size()}</span>
    <input
      type="range"
      min={minS}
      max={1000}
      step={1}
      value={square?.s ?? minS}
      disabled={!box || minS >= 1000}
      oninput={resize}
      class="accent-accent w-full"
    />
  </label>
</div>
