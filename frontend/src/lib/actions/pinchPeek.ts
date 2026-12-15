import { Log } from '$lib/utils/Log';
import { GATE_Z_BASE } from '$lib/utils/overlayStack';
import {
  nextPeekPhase,
  peekScrimOpacity,
  peekStart,
  peekTransform,
  peekTransformCss,
  type PeekPhase,
  type PeekPointer,
  type PeekStart,
} from '$lib/utils/pinchPeek';

/**
 * PINCH-TO-PEEK ON A PHOTO OR A VIDEO (owner, 2026-12-13 photo, 2026-12-15 video; Instagram's
 * gesture): two fingers on a photo enlarge it under the fingers, it follows them, and on release it
 * animates back. Nothing stays zoomed and no viewer opens. ONE action, used by the feed card and the
 * CanaReels pane through `PostMedia` - the contract and the reasoning are in
 * `docs/wiki/frontend/modules/posts.md` ("Pinch to peek").
 *
 * A VIDEO PEEKS THROUGH A CANVAS COPY, drawn from the real `<video>` at every presented frame
 * (`requestVideoFrameCallback`, else `requestAnimationFrame`): the real element is only hidden
 * (`opacity: 0`, so it stays rendered and keeps presenting frames, which `visibility: hidden` may not;
 * a photo uses `visibility`), never moved or paused, so the clip keeps playing and its sound and progress go on.
 * The redraw is a render loop, not gesture logic: the gesture is still decided by the pointer count.
 *
 * THE GESTURE IS DECIDED BY THE POINTER COUNT AND THE RELEASE, NEVER BY A CLOCK (`nextPeekPhase`):
 * two touch pointers down on the photo start it, a finger lifting (or a third landing, or a cancel)
 * ends it. One finger is never the peek's - it scrolls, taps, double-taps and swipes as before, and
 * this action does not even `preventDefault` it.
 *
 * THE ENLARGED PHOTO IS A COPY IN A FIXED OVERLAY on `document.body`, one rung under the pinned
 * gates and over every overlay: the card's `overflow-hidden` and `.page-scroll-wrap`'s containing
 * block (`will-change: transform`) would cut or displace the real element, so the real one stays
 * where it is (hidden while the copy is out) and the copy is drawn at its rect.
 *
 * THE BROWSER MUST NOT PAGE-ZOOM INSTEAD: `touch-action: pan-y` on the node removes `pinch-zoom`
 * from what the engine may do for a gesture that starts on it (one finger still scrolls the page),
 * a non-passive `touchmove` refuses the engine's pan while two fingers are on the photo, and
 * WebKit's `gesturestart` is cancelled. `.page-scroll-wrap` keeps its own `pan-y pinch-zoom`
 * (`design-reference`: its double-tap trade-off is untouched).
 *
 * The way back uses the motion scale (`--motion-slow`, `--motion-ease-out`) and none at all under
 * `prefers-reduced-motion`. EVERY DECISION LOGS ONE DEBUG LINE (`[pinchPeek]`); moves log nothing.
 */
export interface PinchPeekParams {
  /** Off, the node is inert. Default on. */
  enabled?: boolean;
  /**
   * The picture or video that is enlarged. Default: the node itself when it is an image, else its
   * first video, else its first image, that is not decoration (`aria-hidden`), which skips a
   * letterbox's blurred backdrop.
   */
  source?: () => HTMLImageElement | HTMLVideoElement | null;
}

/** What the enlarged copy is made of, kept so the release can animate and remove it. */
interface Peek {
  /** The enlarged copy: an `<img>` for a photo, a `<canvas>` fed by the video for a clip. */
  img: HTMLImageElement | HTMLCanvasElement;
  scrim: HTMLElement;
  source: HTMLImageElement | HTMLVideoElement;
  /** Stops the canvas redraw of a video copy (a no-op for a photo). */
  stopDraw: () => void;
  /** Puts the real element back exactly as the peek found it. */
  restore: () => void;
  start: PeekStart;
  /** The last transform applied, the release's starting keyframe. */
  css: string;
  scale: number;
}

const IDENTITY_CSS = 'translate(0px, 0px) scale(1)';

/** True when the source has pixels to copy: a loaded picture, a clip with a decoded frame. */
function isDrawn(source: HTMLImageElement | HTMLVideoElement): boolean {
  if (source instanceof HTMLVideoElement) return source.videoWidth > 0 && source.readyState >= 2;
  return !!source.currentSrc;
}

/**
 * Hides the real element under its copy and returns the function that puts back EXACTLY what was
 * inline before. A clip goes `opacity: 0`, never `visibility: hidden`: an engine may stop
 * presenting frames of a hidden video, which would freeze the copy while the sound runs.
 */
function hideSource(source: HTMLImageElement | HTMLVideoElement): () => void {
  const prop = source instanceof HTMLVideoElement ? 'opacity' : 'visibility';
  const previous = source.style[prop];
  source.style[prop] = prop === 'opacity' ? '0' : 'hidden';
  return () => {
    source.style[prop] = previous;
  };
}

/** Consecutive rAF ticks of a playing clip with no video-frame callback before rAF takes over. */
export const VFC_MISSES_BEFORE_RAF = 2;

/**
 * The copy of a source: an `<img>` of the same file for a photo, a `<canvas>` redrawn from the
 * video for a clip (the real element keeps playing underneath).
 *
 * THE REDRAW MODE IS DECIDED PER FRAME, NEVER BY A CLOCK: `rvfc` (a callback per presented frame)
 * when the engine has `requestVideoFrameCallback`, else `raf`. A rAF tick runs beside it; when a
 * PLAYING clip's `currentTime` moved since the last draw and no video-frame callback came for
 * `VFC_MISSES_BEFORE_RAF` ticks in a row, the callback is not coming, and this peek draws on every
 * rAF tick from then on.
 */
function makeCopy(
  doc: Document,
  source: HTMLImageElement | HTMLVideoElement
): { el: HTMLImageElement | HTMLCanvasElement; stopDraw: () => void } {
  if (!(source instanceof HTMLVideoElement)) {
    const img = doc.createElement('img');
    img.alt = '';
    img.draggable = false;
    img.src = source.currentSrc;
    return { el: img, stopDraw: () => {} };
  }
  // `source` narrows to a video above, but not inside the closures below: bind it once.
  const video: HTMLVideoElement = source;
  const canvas = doc.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) Log.w('pinchPeek', 'no 2d canvas context - the video copy stays blank');
  let mode: 'rvfc' | 'raf' = typeof video.requestVideoFrameCallback === 'function' ? 'rvfc' : 'raf';
  let stopped = false;
  let vfcHandle: number | null = null;
  let rafHandle = 0;
  let vfcSeen = false;
  let misses = 0;
  let lastDrawTime = video.currentTime;
  let drawFailureLogged = false;

  function paint() {
    try {
      ctx?.drawImage(video, 0, 0, canvas.width, canvas.height);
    } catch (error) {
      // A frame that cannot be drawn leaves the previous one: the copy is cosmetic, the clip plays.
      // Logged ONCE per peek, not per frame.
      if (!drawFailureLogged) {
        drawFailureLogged = true;
        Log.d('pinchPeek', `video frame not drawn (further failures not logged): ${String(error)}`);
      }
    }
    lastDrawTime = video.currentTime;
  }
  function cancelVfc() {
    if (vfcHandle !== null) video.cancelVideoFrameCallback(vfcHandle);
    vfcHandle = null;
  }
  function onVfc() {
    if (stopped || mode !== 'rvfc') return;
    vfcSeen = true;
    paint();
    vfcHandle = video.requestVideoFrameCallback(onVfc);
  }
  function onRaf() {
    if (stopped) return;
    if (mode === 'rvfc') {
      const playing = !video.paused && !video.ended;
      if (vfcSeen) misses = 0;
      else if (playing && video.currentTime !== lastDrawTime) misses += 1;
      vfcSeen = false;
      if (misses >= VFC_MISSES_BEFORE_RAF) {
        Log.d('pinchPeek', 'no video-frame callback while the clip plays - drawing on every frame');
        cancelVfc();
        mode = 'raf';
      }
    }
    if (mode === 'raf') paint();
    rafHandle = requestAnimationFrame(onRaf);
  }

  Log.d('pinchPeek', `video copy loop starts (${mode})`);
  paint();
  if (mode === 'rvfc') vfcHandle = video.requestVideoFrameCallback(onVfc);
  rafHandle = requestAnimationFrame(onRaf);
  return {
    el: canvas,
    stopDraw: () => {
      if (stopped) return;
      stopped = true;
      Log.d('pinchPeek', `video copy loop stops (${mode})`);
      cancelVfc();
      cancelAnimationFrame(rafHandle);
    },
  };
}

/** Svelte action: wires pinch-to-peek on `node`. */
export function pinchPeek(node: HTMLElement, initial: PinchPeekParams = {}) {
  let params = initial;
  const enabled = () => params.enabled !== false;

  const pointers = new Map<number, PeekPointer>();
  let phase: PeekPhase = 'idle';
  let peek: Peek | null = null;
  /**
   * The click a finished peek might still make is not a tap (armed at the release). The window
   * listeners that swallow it exist ONLY while it is armed (`armClickGuard`), not for the life of
   * every photo of the feed.
   */
  let swallowClick = false;

  const previousTouchAction = node.style.touchAction;
  /** Only an enabled node gives up the engine's pinch-zoom: a disabled one is untouched. */
  const applyTouchAction = () => {
    node.style.touchAction = enabled() ? 'pan-y' : previousTouchAction;
  };
  applyTouchAction();

  function sourceMedia(): HTMLImageElement | HTMLVideoElement | null {
    if (params.source) return params.source();
    if (node instanceof HTMLImageElement) return node;
    return (
      node.querySelector<HTMLVideoElement>('video:not([aria-hidden="true"])') ??
      node.querySelector<HTMLImageElement>('img:not([aria-hidden="true"])')
    );
  }

  /** Two fingers are down: the enlarged copy goes up over everything. */
  function begin() {
    const [a, b] = [...pointers.values()];
    const source = sourceMedia();
    if (!source || !isDrawn(source)) {
      Log.d('pinchPeek', 'two fingers on a picture or clip that is not drawn yet - no peek');
      phase = 'releasing';
      return;
    }
    // A new peek while another copy is still landing: two copies at once is accepted (the old one
    // is removed here, its way back cancelled), a deliberate trade for not queueing gestures.
    removePeek('a new peek starts');
    const rect = source.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) {
      Log.d('pinchPeek', 'two fingers on a photo with no area - no peek');
      phase = 'releasing';
      return;
    }
    const doc = node.ownerDocument;
    const scrim = doc.createElement('div');
    scrim.setAttribute('data-pinch-peek-scrim', '');
    scrim.setAttribute('aria-hidden', 'true');
    Object.assign(scrim.style, {
      position: 'fixed',
      inset: '0',
      zIndex: String(GATE_Z_BASE - 1),
      pointerEvents: 'none',
      background: 'var(--color-cn-scrim)',
      opacity: '0',
    });
    const { el: img, stopDraw } = makeCopy(doc, source);
    img.setAttribute('data-pinch-peek', '');
    img.setAttribute('aria-hidden', 'true');
    Object.assign(img.style, {
      position: 'fixed',
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      objectFit: getComputedStyle(source).objectFit || 'contain',
      zIndex: String(GATE_Z_BASE - 1),
      pointerEvents: 'none',
      transformOrigin: 'center',
      willChange: 'transform',
    });
    doc.body.append(scrim, img);
    peek = {
      img,
      scrim,
      source,
      stopDraw,
      restore: hideSource(source),
      start: peekStart(a, b, rect),
      css: IDENTITY_CSS,
      scale: 1,
    };
    disarmClickGuard('a new peek starts');
    Log.d('pinchPeek', 'two fingers on a photo - peeking');
  }

  /** The fingers moved: the copy follows. */
  function follow() {
    if (!peek) return;
    const [a, b] = [...pointers.values()];
    if (!a || !b) return;
    const t = peekTransform(peek.start, a, b);
    peek.css = peekTransformCss(t);
    peek.scale = t.scale;
    peek.img.style.transform = peek.css;
    peek.scrim.style.opacity = String(peekScrimOpacity(t.scale));
  }

  /** Drops the copy now and shows the real photo again. */
  function removePeek(why: string) {
    if (!peek) return;
    Log.d('pinchPeek', `the copy is removed (${why})`);
    const { img, scrim, restore, stopDraw } = peek;
    peek = null;
    stopDraw();
    img.getAnimations?.().forEach((a) => a.cancel());
    img.remove();
    scrim.remove();
    restore();
  }

  /** A duration of the motion scale, in ms, read from the document (0 when it is not set). */
  function motionMs(): number {
    const raw = getComputedStyle(node.ownerDocument.documentElement)
      .getPropertyValue('--motion-slow')
      .trim();
    const ms = raw.endsWith('ms')
      ? parseFloat(raw)
      : raw.endsWith('s')
        ? parseFloat(raw) * 1000
        : 0;
    return Number.isFinite(ms) ? ms : 0;
  }

  /** A finger lifted: the photo animates back into place and the copy is removed when it lands. */
  function release(why: string) {
    const current = peek;
    if (!current) return;
    armClickGuard();
    const reduced =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const duration = motionMs();
    if (reduced || duration <= 0 || typeof current.img.animate !== 'function') {
      Log.d('pinchPeek', `released (${why}) - back at once (reduced motion or no animation)`);
      removePeek('released without animation');
      return;
    }
    Log.d('pinchPeek', `released (${why}) - animating back`);
    const easing = getComputedStyle(node.ownerDocument.documentElement)
      .getPropertyValue('--motion-ease-out')
      .trim();
    const options: KeyframeAnimationOptions = {
      duration,
      easing: easing || 'ease-out',
      fill: 'forwards',
    };
    const fromOpacity = String(peekScrimOpacity(current.scale));
    current.scrim.animate?.([{ opacity: fromOpacity }, { opacity: '0' }], options);
    const back = current.img.animate(
      [{ transform: current.css }, { transform: IDENTITY_CSS }],
      options
    );
    // `finished` rejects when the animation is cancelled (a new peek removed it): not a failure.
    back.finished.then(
      () => {
        if (peek === current) removePeek('it landed');
      },
      () => Log.d('pinchPeek', 'the way back was cancelled')
    );
  }

  function step(pointerCount: number) {
    const before = phase;
    phase = nextPeekPhase(phase, pointerCount);
    if (before === 'idle' && phase === 'peeking') begin();
    else if (before === 'peeking' && phase === 'releasing') {
      release(pointerCount > 2 ? 'a third finger landed' : 'a finger lifted');
    }
  }

  function onDown(e: PointerEvent) {
    // The click guard needs no reset here: its window listener sees EVERY pointerdown first, the
    // mouse's and a disabled node's included, so a mouse click after a touch peek is a click.
    if (!enabled() || e.pointerType === 'mouse') return;
    if (e.isPrimary && (pointers.size > 0 || phase !== 'idle')) {
      // A primary touch is the FIRST contact of a gesture: every entry still held is a stale one
      // (a pointerup that never came), and it must not turn this single finger into a peek.
      Log.d('pinchPeek', `primary pointer with ${pointers.size} stale entries - map rebuilt`);
      pointers.clear();
      phase = 'idle';
      removePeek('stale pointers dropped');
    }
    pointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
    step(pointers.size);
  }

  function onMove(e: PointerEvent) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
    if (phase === 'peeking') follow();
  }

  function onUp(e: PointerEvent) {
    if (!pointers.delete(e.pointerId)) return;
    step(pointers.size);
  }

  function onCancel(e: PointerEvent) {
    if (!pointers.delete(e.pointerId)) return;
    if (phase === 'peeking') Log.d('pinchPeek', 'the engine cancelled a pointer mid-peek');
    step(pointers.size);
  }

  /** While two fingers are on the photo the engine's pan is refused (the peek owns them). */
  function onTouchMove(e: TouchEvent) {
    if (phase !== 'peeking' || !e.cancelable) return;
    e.preventDefault();
  }

  /** WebKit's own pinch (page zoom) is cancelled on a photo. */
  function onGestureStart(e: Event) {
    if (!enabled()) return;
    Log.d('pinchPeek', 'WebKit gesturestart cancelled on a photo');
    e.preventDefault();
  }

  function armClickGuard() {
    if (swallowClick) return;
    swallowClick = true;
    window.addEventListener('click', onClickCapture, { capture: true });
    window.addEventListener('pointerdown', onAnyPointerDown, { capture: true });
  }

  function disarmClickGuard(why: string) {
    if (!swallowClick) return;
    Log.d('pinchPeek', `click guard off (${why})`);
    swallowClick = false;
    window.removeEventListener('click', onClickCapture, { capture: true });
    window.removeEventListener('pointerdown', onAnyPointerDown, { capture: true });
  }

  /** Any new contact anywhere starts a new interaction: the peek's click can no longer come. */
  function onAnyPointerDown() {
    disarmClickGuard('another pointer went down');
  }

  function onClickCapture(e: MouseEvent) {
    if (!swallowClick) return;
    if (e.detail === 0) {
      // A keyboard activation (Enter or Space) has no pointer behind it: it is not the peek's.
      disarmClickGuard('a keyboard click');
      return;
    }
    if (!(e.target instanceof Node) || !node.contains(e.target)) return;
    disarmClickGuard('it fired');
    Log.d('pinchPeek', 'the click ending a peek is not a tap - swallowed');
    e.preventDefault();
    e.stopPropagation();
  }

  node.addEventListener('pointerdown', onDown);
  node.addEventListener('pointermove', onMove);
  node.addEventListener('pointerup', onUp);
  node.addEventListener('pointercancel', onCancel);
  node.addEventListener('touchmove', onTouchMove, { passive: false });
  node.addEventListener('gesturestart', onGestureStart);

  return {
    update(next: PinchPeekParams) {
      params = next;
      applyTouchAction();
      if (!enabled() && peek) {
        pointers.clear();
        phase = 'idle';
        removePeek('the action was disabled');
      }
    },
    destroy() {
      node.removeEventListener('pointerdown', onDown);
      node.removeEventListener('pointermove', onMove);
      node.removeEventListener('pointerup', onUp);
      node.removeEventListener('pointercancel', onCancel);
      node.removeEventListener('touchmove', onTouchMove);
      node.removeEventListener('gesturestart', onGestureStart);
      disarmClickGuard('the photo left the page');
      node.style.touchAction = previousTouchAction;
      removePeek('the photo left the page');
    },
  };
}
