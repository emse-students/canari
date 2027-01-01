<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import BackArrow from '$lib/components/layout/BackArrow.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  /**
   * The post-capture editor (CanaReels, docs/wiki/frontend/modules/reel-editor.md): text and emoji
   * the member places, moves, pinches, twists and drops on a trash zone, plus a freehand pen whose
   * strokes are overlays too (an eraser wipes them, undo steps back). What is drawn here is baked
   * into the file by `renderEditedReelMedia`.
   *
   * WHAT YOU SEE IS WHAT IS PUBLISHED: the media sits in a frame of ITS OWN aspect ratio (never a
   * letterboxed one), every overlay is placed in 0..1 of that frame and sized from its short side
   * (`reelOverlays.ts`), and the export uses the same numbers on the media's own pixels.
   *
   * LAYOUT (user, 2026-10-11: the picture never moves or resizes while editing, and what is captured,
   * edited and published is ONE rectangle): the media sits in `ReelFrame`, whole - edge to edge when
   * the screen has its shape, rounded over a blurred backdrop otherwise - at the largest height seen,
   * so the keyboard cannot move it. The header and the tool tray are overlays on translucent scrims;
   * the tray, anchored to the shrunken box, rides above the keyboard. Overlays live inside the frame.
   * The scrims let touches through (only the real controls take them); the trash sits above the tray.
   *
   * REACH (`overlayReach.ts`): an overlay's whole box stays inside the frame on every move, so it is
   * never published clipped; released anywhere but the trash, it settles with its centre clear of
   * the header and the tray, so it can always be grabbed again away from the screen edge.
   *
   * GESTURES: ONE `TransformGesture` for every overlay kind. A finger on an overlay selects and
   * drags it; a second finger anywhere pinches and twists the same one; a tap on empty space
   * deselects; a tap on the already-selected text edits it; releasing over the trash deletes.
   */
  import { tick } from 'svelte';
  import { TRANSPARENT_VIDEO_POSTER } from '$lib/utils/videoPoster';
  import {
    ArrowRight,
    Eraser,
    Pencil,
    RectangleHorizontal,
    Smile,
    Trash2,
    Type,
    Undo2,
  } from '@lucide/svelte';
  import { TAP_SLOP_PX, TransformGesture, pointInRect } from '$lib/gestures/transformGesture';
  import type { ReelClip } from '$lib/reels/reelCapture';
  import ReelFrame from './ReelFrame.svelte';
  import { ReelExportError, renderEditedReelMedia } from '$lib/reels/reelEditor';
  import {
    controlBands,
    keptInFrame,
    overlayExtent,
    placedAfterResize,
    settledClearOfControls,
    settlesOnRelease,
    type OverlayExtent,
  } from '$lib/reels/overlayReach';
  import {
    STROKE_WIDTHS,
    createStrokeOverlay,
    erasedAt,
    layoutChanged,
    pushedHistory,
    strokeBox,
    type FramePoint,
  } from '$lib/reels/reelStrokes';
  import {
    EMOJI_BASE_SIZE,
    TEXT_BASE_SIZE,
    emojiShelf,
    broughtToFront,
    createEmojiOverlay,
    createTextOverlay,
    PILL_PAD_X_EM,
    PILL_PAD_Y_EM,
    PILL_RADIUS_EM,
    TEXT_FONTS,
    TEXT_LINE_HEIGHT,
    fontStack,
    textPaint,
    withTextEdit,
    withTransform,
    withoutOverlay,
    type ReelOverlay,
    type ReelTextBackground,
    type ReelTextFont,
  } from '$lib/reels/reelOverlays';
  import EmojiGrid from '$lib/components/messages/EmojiGrid.svelte';
  import { getRecentEmojis, persistRecentEmoji } from '$lib/components/messages/emojiPickerShared';
  import { emojiSvgSrc } from '$lib/utils/emojiSvg';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    clip: ReelClip;
    oncancel: () => void;
    /**
     * "Next": on to the publish step. The edited media when the member added anything, null when
     * the take is untouched (nothing is re-encoded for it).
     */
    onnext: (blob: Blob | null) => void;
  }

  let { clip, oncancel, onnext }: Props = $props();
  let frame = $state<HTMLElement | null>(null);
  let trash = $state<HTMLElement | null>(null);
  let header = $state<HTMLElement | null>(null);
  let tray = $state<HTMLElement | null>(null);
  let draftInput = $state<HTMLInputElement | null>(null);
  let color = $state('#ffffff');
  /** The text style in hand: what a new text starts with, and what the row edits on a selected one. */
  let font = $state<ReelTextFont>('sans');
  let background = $state<ReelTextBackground>('none');
  let busy = $state(false);
  let error = $state(false);
  let overlays = $state<ReelOverlay[]>([]);
  /** The layouts before each change, newest last: what "undo" steps back through. */
  let history = $state<ReelOverlay[][]>([]);
  let selectedId = $state<string | null>(null);
  /** arrange = move what is there; draw = a new stroke; erase = wipe the strokes the finger crosses. */
  let mode = $state<'arrange' | 'draw' | 'erase'>('arrange');
  let penWidth = $state<number>(STROKE_WIDTHS[1]);
  /** The stroke being drawn, in frame pixels: shown live, turned into an overlay on release. */
  let livePath = $state<FramePoint[]>([]);
  let frameSize = $state({ width: 0, height: 0 });
  let trayOpen = $state(false);
  /** The full picker (categories, search) is open under the quick shelf. */
  let gridOpen = $state(false);
  /** What the member used lately, shared with the chat's pickers; read when the tray opens. */
  let recents = $state<string[]>([]);
  const shelf = $derived(emojiShelf(recents));
  /** The text field is open: for a new text (`id` null) or to reword the one with that id. */
  let composing = $state<{ id: string | null } | null>(null);
  let draft = $state('');
  let dragging = $state(false);
  let overTrash = $state(false);
  /** The media's width / height, known once it has loaded; the frame takes this shape. */
  let ratio = $state(9 / 16);
  /** The pointer running a draw or erase pass, and whether that erase pass already took its undo step. */
  let paintingPointer: number | null = null;
  let erasedSomething = false;
  /** The layout when the running arrange gesture began, to tell a move from a mere tap. */
  let gestureStart: ReelOverlay[] = [];
  /** The handled overlay's placement when the running gesture began: the reach bounds include it. */
  let gestureFrom: ReelOverlay | undefined;

  const colors = ['#ffffff', '#050505', '#ffcf33', '#f05b5b', '#5bd0f0'];
  const source = $derived(URL.createObjectURL(clip.blob));
  const isImage = $derived(clip.blob.type.startsWith('image/'));
  const selected = $derived(overlays.find((overlay) => overlay.id === selectedId) ?? null);
  const textToolsVisible = $derived(composing !== null || selected?.kind === 'text');
  const colorToolsVisible = $derived(mode === 'draw' || textToolsVisible);
  const widthLabels = [
    () => m.reels_editor_width_thin(),
    () => m.reels_editor_width_medium(),
    () => m.reels_editor_width_thick(),
  ];
  const fontLabels: Record<ReelTextFont, () => string> = {
    sans: () => m.reels_editor_font_sans(),
    serif: () => m.reels_editor_font_serif(),
    mono: () => m.reels_editor_font_mono(),
  };

  // Each URL is revoked by the effect that saw it made, from a value captured in its body: a
  // teardown that read `source` would re-run the derived there - minting a URL nobody revokes -
  // when the clip changed in the same flush (frontend/architecture, on teardowns).
  $effect(() => {
    const url = source;
    return () => URL.revokeObjectURL(url);
  });

  const gesture = new TransformGesture(liveFrameSize);
  /** The overlay the running gesture handles, and whether it was already selected when it began. */
  let gestureId: string | null = null;
  let wasSelected = false;

  $effect(() => {
    if (composing && draftInput) draftInput.focus();
  });

  function setRatio(width: number, height: number) {
    if (width > 0 && height > 0) {
      ratio = width / height;
      console.debug(`[reel-editor] frame is ${width}x${height}`);
    }
  }

  /** The frame's size in CSS px, read now (the gesture and the reach rules work in it). */
  function liveFrameSize() {
    const bounds = frame?.getBoundingClientRect();
    return { width: bounds?.width ?? 0, height: bounds?.height ?? 0 };
  }

  /** An overlay's extent; a text's is the box the screen drew for it (its span, untransformed). */
  function extentOf(overlay: ReelOverlay): OverlayExtent {
    const size = liveFrameSize();
    const span =
      overlay.kind === 'text'
        ? frame?.querySelector<HTMLElement>(`[data-overlay-id="${overlay.id}"] > span`)
        : null;
    const measured = span ? { width: span.offsetWidth, height: span.offsetHeight } : null;
    return overlayExtent(overlay, measured, Math.min(size.width, size.height));
  }

  /**
   * THE ONE RULE FOR A RELEASE THAT IS NOT ON THE TRASH: the overlay stays, whole inside the frame,
   * its centre moved clear of the header and the tray, measured as they stand with the keyboard
   * closed (`controlBands`). Never while the text field is open: the commit settles once it closes.
   */
  function settle(id: string, from?: ReelOverlay) {
    if (composing) return;
    place(id, from);
  }

  /**
   * Puts an overlay where the reach rules want it now (`placedAfterResize`): with the text field
   * open, only inside the frame - a restyle that widens it is pulled in as it grows, not at "OK";
   * with the field closed, the full release rule (`settledClearOfControls`).
   */
  function place(id: string, from?: ReelOverlay) {
    const overlay = overlays.find((candidate) => candidate.id === id);
    if (!overlay || !frame) return;
    const bounds = frame.getBoundingClientRect();
    const stage = frame.closest('[data-reel-stage]')?.getBoundingClientRect();
    const bands = controlBands(
      bounds,
      stage?.top ?? bounds.top,
      header?.getBoundingClientRect() ?? null,
      tray?.offsetHeight ?? 0
    );
    const settled = from
      ? settledClearOfControls(overlay, extentOf(overlay), bounds, bands, from)
      : placedAfterResize(overlay, extentOf(overlay), bounds, bands, composing !== null);
    if (settled.x === overlay.x && settled.y === overlay.y && settled.scale === overlay.scale)
      return;
    console.debug(
      `[reel-editor] overlay ${id} ${composing ? 'kept in the frame' : 'settled'} at ${settled.x.toFixed(3)},${settled.y.toFixed(3)} x${settled.scale.toFixed(3)} (bands ${bands.top.toFixed(2)}/${bands.bottom.toFixed(2)})`
    );
    overlays = withTransform(overlays, id, settled);
  }

  /**
   * A text whose words or face changed takes a new width: once drawn, it is placed again - kept in
   * the frame while the field is open, settled once it is closed.
   */
  async function settleAfterRender(id: string) {
    await tick();
    place(id);
  }

  function overOverlayTrash(x: number, y: number): boolean {
    if (!trash) return false;
    return pointInRect({ x, y }, trash.getBoundingClientRect(), 12);
  }

  function arrangeDown(event: PointerEvent) {
    if (mode !== 'arrange' || !frame) return;
    if (!gesture.active) {
      const hit =
        (event.target as Element).closest<HTMLElement>('[data-overlay-id]')?.dataset.overlayId ??
        null;
      if (!hit) {
        selectedId = null;
        return;
      }
      wasSelected = selectedId === hit;
      selectedId = hit;
      gestureId = hit;
      gestureStart = overlays;
      overlays = broughtToFront(overlays, hit);
      const handled = overlays.find((overlay) => overlay.id === hit)!;
      // The swatches show (and a reword keeps) the colour of the text in hand.
      if (handled.kind === 'text') {
        color = handled.color;
        font = handled.font;
        background = handled.background;
      }
      const extent = extentOf(handled);
      const from = handled;
      gestureFrom = from;
      gesture.begin(handled, (next) => keptInFrame(next, extent, liveFrameSize(), from));
    }
    // A second finger joins the running gesture wherever it lands: that is the pinch.
    if (!gestureId) return;
    frame.setPointerCapture(event.pointerId);
    gesture.down(event.pointerId, { x: event.clientX, y: event.clientY });
    event.preventDefault();
  }

  function arrangeMove(event: PointerEvent) {
    if (!gestureId) return;
    const next = gesture.move(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!next) return;
    overlays = withTransform(overlays, gestureId, next);
    dragging = gesture.travel > TAP_SLOP_PX;
    overTrash = dragging && overOverlayTrash(event.clientX, event.clientY);
  }

  function arrangeUp(event: PointerEvent) {
    if (!gestureId) return;
    const id = gestureId;
    gesture.up(event.pointerId);
    if (gesture.active) return;
    gestureId = null;
    const dropped =
      event.type === 'pointerup' && dragging && overOverlayTrash(event.clientX, event.clientY);
    if (dropped) {
      console.debug(`[reel-editor] overlay ${id} dropped on the trash`);
      overlays = withoutOverlay(overlays, id);
      selectedId = null;
    } else if (settlesOnRelease(composing !== null, layoutChanged(gestureStart, overlays))) {
      settle(id, gestureFrom);
    }
    if (!dropped && event.type === 'pointerup' && gesture.travel <= TAP_SLOP_PX && wasSelected) {
      const tapped = overlays.find((overlay) => overlay.id === id);
      if (tapped?.kind === 'text') {
        draft = tapped.text;
        font = tapped.font;
        background = tapped.background;
        composing = { id };
      }
    }
    // A tap or a reselection is not a change; a move, a pinch or a drop on the trash is, and is undoable.
    if (layoutChanged(gestureStart, overlays)) remember(gestureStart);
    dragging = false;
    overTrash = false;
  }

  /** Takes `before` (default: the layout now) as the state "undo" returns to. */
  function remember(before: ReelOverlay[] = overlays) {
    history = pushedHistory(history, before);
  }

  function undo() {
    const previous = history[history.length - 1];
    if (!previous) return;
    console.debug(`[reel-editor] undo: ${overlays.length} -> ${previous.length} overlays`);
    history = history.slice(0, -1);
    overlays = previous;
    selectedId = null;
  }

  /** A pointer position in the frame's own pixels, clamped to the frame. */
  function framePoint(event: PointerEvent): FramePoint | null {
    if (!frame) return null;
    const bounds = frame.getBoundingClientRect();
    frameSize = { width: bounds.width, height: bounds.height };
    return {
      x: Math.max(0, Math.min(bounds.width, event.clientX - bounds.left)),
      y: Math.max(0, Math.min(bounds.height, event.clientY - bounds.top)),
    };
  }

  /** Erase mode: every stroke under the finger goes; the first one of a pass takes the undo step. */
  function eraseAt(next: FramePoint) {
    const kept = erasedAt(overlays, next, frameSize.width, frameSize.height);
    if (kept === overlays) return;
    if (!erasedSomething) {
      remember();
      erasedSomething = true;
    }
    console.debug(`[reel-editor] erased ${overlays.length - kept.length} stroke(s)`);
    overlays = kept;
  }

  function paintDown(event: PointerEvent) {
    if (paintingPointer !== null) return;
    const next = framePoint(event);
    if (!next || !frame) return;
    paintingPointer = event.pointerId;
    frame.setPointerCapture(event.pointerId);
    event.preventDefault();
    erasedSomething = false;
    if (mode === 'erase') eraseAt(next);
    else livePath = [next];
  }

  function paintMove(event: PointerEvent) {
    if (paintingPointer !== event.pointerId) return;
    const next = framePoint(event);
    if (!next) return;
    if (mode === 'erase') eraseAt(next);
    else livePath = [...livePath, next];
  }

  function paintUp(event: PointerEvent) {
    if (paintingPointer !== event.pointerId) return;
    paintingPointer = null;
    const path = livePath;
    livePath = [];
    // A cancelled pointer (a call, a system gesture) never leaves half a line behind.
    if (mode !== 'draw' || event.type === 'pointercancel') return;
    const created = createStrokeOverlay(path, frameSize.width, frameSize.height, color, penWidth);
    if (!created) return;
    remember();
    overlays = [...overlays, created];
  }

  function openText() {
    mode = 'arrange';
    trayOpen = false;
    draft = '';
    composing = { id: null };
  }

  function commitText() {
    if (!composing) return;
    if (composing.id) {
      remember();
      overlays = withTextEdit(overlays, composing.id, { text: draft, color, font, background });
      void settleAfterRender(composing.id);
    } else {
      const created = createTextOverlay(draft, color, { font, background });
      if (created) {
        remember();
        overlays = [...overlays, created];
        selectedId = created.id;
        void settleAfterRender(created.id);
      }
    }
    composing = null;
    draft = '';
  }

  function addEmoji(emoji: string) {
    const created = createEmojiOverlay(emoji);
    remember();
    overlays = [...overlays, created];
    selectedId = created.id;
    recents = persistRecentEmoji(emoji);
    trayOpen = false;
    gridOpen = false;
    mode = 'arrange';
  }

  function pickColor(swatch: string) {
    color = swatch;
    if (selected?.kind === 'text') {
      remember();
      overlays = withTextEdit(overlays, selected.id, { color: swatch });
    }
  }

  function pickWidth(width: number) {
    penWidth = width;
    console.debug(`[reel-editor] pen width ${width}`);
  }

  /** A style change applies at once to the text in hand (selected, or being reworded). */
  function pickStyle(edit: { font?: ReelTextFont; background?: ReelTextBackground }) {
    if (edit.font) font = edit.font;
    if (edit.background) background = edit.background;
    console.debug(`[reel-editor] text style ${font}/${background}`);
    const id = composing?.id ?? (selected?.kind === 'text' ? selected.id : null);
    if (id) {
      remember();
      overlays = withTextEdit(overlays, id, edit);
      void settleAfterRender(id);
    }
  }

  /** Draw and erase are modes the same tool button toggles; leaving one returns to arranging. */
  function toggleMode(target: 'draw' | 'erase') {
    mode = mode === target ? 'arrange' : target;
    trayOpen = false;
    composing = null;
    selectedId = null;
  }

  function clearAll() {
    if (overlays.length === 0) return;
    remember();
    overlays = [];
    selectedId = null;
  }

  /**
   * Leaves the editor for the review. Edits are work: leaving with some asks first, and an export
   * in progress is never interrupted. Also the target of the system Back (`ReelCapture` calls it
   * through the component's handle), so the arrow and the gesture share ONE answer.
   *
   * @returns whether the editor was left.
   */
  export async function requestLeave(): Promise<boolean> {
    if (busy) {
      console.debug('[reel-editor] leaving ignored: the export is running');
      return false;
    }
    if (overlays.length > 0) {
      const discard = await showConfirm(m.reels_editor_discard_confirm(), {
        danger: true,
        confirmLabel: m.reels_editor_discard_button(),
        cancelLabel: m.reels_editor_discard_keep(),
      });
      console.debug(
        `[reel-editor] ${overlays.length} edit(s) pending: ${discard ? 'discarded' : 'kept'}`
      );
      if (!discard) return false;
    }
    oncancel();
    return true;
  }

  async function next() {
    if (overlays.length === 0) {
      console.debug('[reel-editor] nothing was added: on to publish with the take as it was');
      onnext(null);
      return;
    }
    busy = true;
    error = false;
    selectedId = null;
    try {
      const fontFamily = frame ? getComputedStyle(frame).fontFamily : 'Nunito Variable, sans-serif';
      const edited = await renderEditedReelMedia(clip.blob, { overlays }, fontFamily);
      onnext(edited.blob);
    } catch (cause) {
      console.error(
        `[reel-editor] export failed (${cause instanceof ReelExportError ? cause.fault : 'unclassified'})`,
        cause
      );
      error = true;
      busy = false;
    }
  }

  const toolClass =
    'inline-flex h-11 w-11 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent-icon';
</script>

<div class="absolute inset-0 z-20 overflow-hidden bg-black text-white" data-reel-editor>
  <!-- THE FRAME (ReelFrame, shared with the camera, the review and the viewer): the media shown whole,
       edge to edge when the screen has its shape, rounded over a blurred backdrop otherwise. It keeps
       the largest height seen, so the keyboard never moves it. Overlays live INSIDE it. -->
  <ReelFrame {ratio} latch={composing !== null}>
    <!-- Pointer-only by nature (a drag, a pinch): the keyboard and the screen reader reach the same
         actions through the tool buttons below, which add and clear what the gestures arrange. -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      bind:this={frame}
      data-reel-surface
      class="absolute inset-0 touch-none overflow-hidden select-none"
      style="container-type: size"
      onpointerdown={(event) => (mode === 'arrange' ? arrangeDown(event) : paintDown(event))}
      onpointermove={(event) => (mode === 'arrange' ? arrangeMove(event) : paintMove(event))}
      onpointerup={(event) => (mode === 'arrange' ? arrangeUp(event) : paintUp(event))}
      onpointercancel={(event) => (mode === 'arrange' ? arrangeUp(event) : paintUp(event))}
    >
      {#if isImage}
        <img
          src={source}
          alt=""
          draggable="false"
          class="absolute inset-0 h-full w-full"
          onload={(event) => {
            const picture = event.currentTarget as HTMLImageElement;
            setRatio(picture.naturalWidth, picture.naturalHeight);
          }}
        />
      {:else}
        <video
          src={source}
          poster={TRANSPARENT_VIDEO_POSTER}
          autoplay
          muted
          loop
          playsinline
          class="absolute inset-0 h-full w-full"
          onloadedmetadata={(event) =>
            setRatio(event.currentTarget.videoWidth, event.currentTarget.videoHeight)
          }
        ></video>
      {/if}
      {#each overlays as overlay (overlay.id)}
        {const picked = $derived(overlay.id === selectedId)}
        <div
          data-overlay-id={overlay.id}
          data-overlay-kind={overlay.kind}
          data-overlay-scale={overlay.scale.toFixed(3)}
          class="absolute p-2 {mode !== 'arrange' ? 'pointer-events-none' : ''} {picked
            ? 'outline-2 outline-white/80 outline-dashed'
            : ''} rounded-lg"
          style={`left:${overlay.x * 100}%;top:${overlay.y * 100}%;transform:translate(-50%,-50%) rotate(${overlay.rotation}rad)`}
        >
          {#if overlay.kind === 'text'}
            {const paint = $derived(textPaint(overlay))}
            <!-- The size undoes the system text size (`--text-zoom`, Android's WebView scales FONT sizes
                 only): this text is part of the picture, and the export's canvas never scales it. -->
            <span
              class="block font-bold whitespace-nowrap {paint.pill
                ? ''
                : 'drop-shadow-[0_1px_3px_rgb(0_0_0/0.6)]'}"
              style={`color:${paint.fill};font-family:${fontStack(overlay.font, 'inherit')};font-size:calc(${TEXT_BASE_SIZE * overlay.scale * 100}cqmin / var(--text-zoom, 1));line-height:${TEXT_LINE_HEIGHT};${paint.pill ? `background:${paint.pill};padding:${PILL_PAD_Y_EM}em ${PILL_PAD_X_EM}em;border-radius:${PILL_RADIUS_EM}em` : ''}`}
            >
              {overlay.text}
            </span>
          {:else if overlay.kind === 'stroke'}
            {const box = $derived(strokeBox(overlay))}
            <!-- The stroke is drawn in short-side units: the viewBox is its padded box, the size the
                 same box times the scale in `cqmin`, as the export multiplies by the short side. -->
            <svg
              viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`}
              class="block max-w-none"
              style={`width:${box.width * overlay.scale * 100}cqmin;height:${box.height * overlay.scale * 100}cqmin`}
              aria-hidden="true"
            >
              <rect x={box.x} y={box.y} width={box.width} height={box.height} fill="transparent" />
              <polyline
                points={overlay.points.map((p) => `${p.x},${p.y}`).join(' ')}
                fill="none"
                stroke={overlay.color}
                stroke-width={overlay.width}
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          {:else}
            <img
              src={emojiSvgSrc(overlay.emoji) ?? ''}
              alt={overlay.emoji}
              draggable="false"
              class="block max-w-none"
              style={`width:${EMOJI_BASE_SIZE * overlay.scale * 100}cqmin;height:${EMOJI_BASE_SIZE * overlay.scale * 100}cqmin`}
            />
          {/if}
        </div>
      {/each}
      {#if livePath.length > 1}
        <svg class="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
          <polyline
            points={livePath.map((p) => `${p.x},${p.y}`).join(' ')}
            fill="none"
            stroke={color}
            stroke-width={penWidth * Math.min(frameSize.width, frameSize.height)}
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      {/if}
    </div>
  </ReelFrame>

  {#if dragging}
    <div
      bind:this={trash}
      class="absolute bottom-48 left-1/2 z-20 flex h-14 w-14 -translate-x-1/2 items-center justify-center rounded-full transition-transform {overTrash
        ? 'scale-125 bg-red-500'
        : 'bg-black/60'}"
      role="img"
      aria-label={m.reels_editor_trash()}
      data-reel-trash
    >
      <Trash2 size={24} strokeWidth={2.25} />
    </div>
  {/if}

  <header
    bind:this={header}
    class="from-cn-scrim/60 pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-between gap-2 bg-gradient-to-b to-transparent px-3 pt-[calc(var(--safe-area-inset-top,0px)+0.5rem)] pb-6 [&>*]:pointer-events-auto"
  >
    <BackArrow
      variant="bare"
      iconSize={24}
      class="ui-icon-button"
      label={m.reels_editor_back()}
      title={m.reels_editor_back()}
      strokeWidth={2.5}
      onclick={() => void requestLeave()}
    />
    <h1 class="font-body min-w-0 text-base font-bold">{m.reels_editor_title()}</h1>
    <Button
      variant="bare"
      class="text-on-accent bg-accent hover:bg-accent-hover inline-flex h-11 items-center gap-1.5 rounded-full px-4 text-sm font-bold outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-50"
      disabled={busy}
      onclick={next}
      data-reel-editor-next
    >
      {busy ? m.reels_editor_exporting() : m.reels_review_next()}
      <ArrowRight size={18} strokeWidth={2.5} />
    </Button>
  </header>

  <div
    bind:this={tray}
    data-reel-tray
    class="from-cn-scrim/70 pointer-events-none absolute inset-x-0 bottom-(--keyboard-occlusion-bottom,0px) z-10 flex flex-col gap-2 bg-gradient-to-t to-transparent px-3 pt-6 pb-[calc(var(--safe-area-inset-bottom,0px)+0.5rem)] [&>*]:pointer-events-auto"
  >
    {#if composing}
      <form
        class="flex gap-2"
        onsubmit={(event) => {
          event.preventDefault();
          commitText();
        }}
      >
        <Input
          bind:el={draftInput}
          bind:value={draft}
          maxlength="80"
          class="min-w-0 flex-1"
          inputClass="border-transparent! bg-white/15! text-white! placeholder:text-white/60!"
          placeholder={m.reels_editor_text_placeholder()}
          aria-label={m.reels_editor_text_label()}
        />
        <Button
          variant="bare"
          type="submit"
          class="focus-visible:ring-accent-icon inline-flex items-center gap-2 rounded-lg bg-white/15 px-4 py-2 text-sm font-semibold outline-none hover:bg-white/25 focus-visible:ring-2"
        >
          {m.reels_editor_text_done()}
        </Button>
      </form>
    {:else if trayOpen}
      <div class="flex gap-1 overflow-x-auto" role="group" aria-label={m.reels_editor_tool_emoji()}>
        {#each shelf as emoji (emoji)}
          <Button
            variant="bare"
            class="focus-visible:ring-accent-icon inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg outline-none hover:bg-white/15 focus-visible:ring-2"
            aria-label={m.reels_editor_emoji_add({ emoji })}
            onclick={() => addEmoji(emoji)}
          >
            <img src={emojiSvgSrc(emoji) ?? ''} alt="" draggable="false" class="h-7 w-7" />
          </Button>
        {/each}
        <Button
          variant="bare"
          class="focus-visible:ring-accent-icon inline-flex h-11 shrink-0 items-center justify-center rounded-lg px-3 text-sm font-semibold outline-none focus-visible:ring-2 {gridOpen
            ? 'bg-white/25'
            : 'hover:bg-white/15'}"
          aria-pressed={gridOpen}
          onclick={() => (gridOpen = !gridOpen)}
          data-reel-emoji-all
        >
          {m.reels_editor_emoji_all()}
        </Button>
      </div>
      {#if gridOpen}
        <!-- The chat's own picker body (categories, search, skin tone), on a surface of its own. -->
        <div
          class="bg-cn-surface text-cn-ink flex h-64 min-h-0 flex-col overflow-hidden rounded-2xl"
          data-reel-emoji-grid
        >
          <EmojiGrid onPick={(emoji) => addEmoji(emoji)} emojiStyle="canari" />
        </div>
      {/if}
    {/if}

    {#if textToolsVisible}
      <div class="flex items-center gap-1" role="group" aria-label={m.reels_editor_text_style()}>
        {#each TEXT_FONTS as face (face)}
          <Button
            variant="bare"
            class="focus-visible:ring-accent-icon inline-flex h-9 min-w-11 items-center justify-center rounded-lg px-2 text-base font-bold outline-none focus-visible:ring-2 {font ===
            face
              ? 'bg-white/25'
              : 'hover:bg-white/15'}"
            style={`font-family:${fontStack(face, 'inherit')}`}
            aria-label={fontLabels[face]()}
            aria-pressed={font === face}
            title={fontLabels[face]()}
            onclick={() => pickStyle({ font: face })}
            data-reel-font={face}
          >
            Aa
          </Button>
        {/each}
        <Button
          variant="bare"
          class="focus-visible:ring-accent-icon inline-flex h-9 min-w-11 items-center justify-center rounded-lg px-2 outline-none focus-visible:ring-2 {background ===
          'pill'
            ? 'bg-white/25'
            : 'hover:bg-white/15'}"
          aria-label={m.reels_editor_text_pill()}
          aria-pressed={background === 'pill'}
          title={m.reels_editor_text_pill()}
          onclick={() => pickStyle({ background: background === 'pill' ? 'none' : 'pill' })}
          data-reel-pill
        >
          <RectangleHorizontal size={20} strokeWidth={2.25} />
        </Button>
      </div>
    {/if}

    {#if colorToolsVisible}
      <div class="flex items-center gap-2" role="group" aria-label={m.reels_editor_tool_color()}>
        {#each colors as swatch (swatch)}
          <Button
            variant="bare"
            class="focus-visible:ring-accent-icon h-8 w-8 rounded-full border-2 outline-none focus-visible:ring-2 {color ===
            swatch
              ? 'border-white'
              : 'border-white/30'}"
            style={`background:${swatch}`}
            aria-label={m.reels_editor_color({ color: swatch })}
            aria-pressed={color === swatch}
            onclick={() => pickColor(swatch)}
          ></Button>
        {/each}
      </div>
    {/if}

    {#if mode === 'draw'}
      <div class="flex items-center gap-2" role="group" aria-label={m.reels_editor_tool_width()}>
        {#each STROKE_WIDTHS as width, index (width)}
          <Button
            variant="bare"
            class="focus-visible:ring-accent-icon inline-flex h-9 w-11 items-center justify-center rounded-lg outline-none focus-visible:ring-2 {penWidth ===
            width
              ? 'bg-white/25'
              : 'hover:bg-white/15'}"
            aria-label={widthLabels[index]()}
            aria-pressed={penWidth === width}
            title={widthLabels[index]()}
            onclick={() => pickWidth(width)}
            data-reel-width={index}
          >
            <span class="block w-6 rounded-full bg-white" style={`height:${width * 60}rem`}></span>
          </Button>
        {/each}
      </div>
    {/if}

    {#if error}<p role="alert" class="text-sm text-red-300">{m.reels_editor_error()}</p>{/if}

    <div class="flex items-center justify-center gap-3">
      <Button
        variant="bare"
        class="{toolClass} hover:bg-white/15"
        aria-label={m.reels_editor_tool_text()}
        title={m.reels_editor_tool_text()}
        onclick={openText}
        data-reel-tool-text
      >
        <Type size={22} strokeWidth={2.25} />
      </Button>
      <Button
        variant="bare"
        class="{toolClass} {trayOpen ? 'bg-white/25' : 'hover:bg-white/15'}"
        aria-label={m.reels_editor_tool_emoji()}
        aria-pressed={trayOpen}
        title={m.reels_editor_tool_emoji()}
        onclick={() => {
          trayOpen = !trayOpen;
          gridOpen = false;
          if (trayOpen) recents = getRecentEmojis();
          composing = null;
          mode = 'arrange';
        }}
        data-reel-tool-emoji
      >
        <Smile size={22} strokeWidth={2.25} />
      </Button>
      <Button
        variant="bare"
        class="{toolClass} {mode === 'draw' ? 'bg-white/25' : 'hover:bg-white/15'}"
        aria-label={m.reels_editor_tool_draw()}
        aria-pressed={mode === 'draw'}
        title={m.reels_editor_tool_draw()}
        onclick={() => toggleMode('draw')}
        data-reel-tool-draw
      >
        <Pencil size={22} strokeWidth={2.25} />
      </Button>
      <Button
        variant="bare"
        class="{toolClass} {mode === 'erase' ? 'bg-white/25' : 'hover:bg-white/15'}"
        aria-label={m.reels_editor_tool_erase()}
        aria-pressed={mode === 'erase'}
        title={m.reels_editor_tool_erase()}
        onclick={() => toggleMode('erase')}
        data-reel-tool-erase
      >
        <Eraser size={22} strokeWidth={2.25} />
      </Button>
      <Button
        variant="bare"
        class="{toolClass} hover:bg-white/15 disabled:opacity-40"
        aria-label={m.reels_editor_undo()}
        title={m.reels_editor_undo()}
        disabled={history.length === 0}
        onclick={undo}
        data-reel-tool-undo
      >
        <Undo2 size={22} strokeWidth={2.25} />
      </Button>
      <Button
        variant="bare"
        class="{toolClass} hover:bg-white/15 disabled:opacity-40"
        aria-label={m.reels_editor_clear()}
        title={m.reels_editor_clear()}
        disabled={overlays.length === 0}
        onclick={clearAll}
        data-reel-tool-clear
      >
        <Trash2 size={22} strokeWidth={2.25} />
      </Button>
    </div>
  </div>
</div>
