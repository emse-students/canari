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
 * PINCH-TO-PEEK ON A PHOTO (owner, 2026-12-13; Instagram's gesture): two fingers on a photo
 * enlarge it under the fingers, it follows them, and on release it animates back. Nothing stays
 * zoomed and no viewer opens. ONE action, used by the feed card and the CanaReels pane through
 * `PostMedia` - the contract and the reasoning are in `docs/wiki/frontend/modules/posts.md`
 * ("Pinch to peek").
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
   * The picture that is enlarged. Default: the node itself when it is an image, else its first
   * image that is not decoration (`aria-hidden`), which skips a letterbox's blurred backdrop.
   */
  source?: () => HTMLImageElement | null;
}

/** What the enlarged copy is made of, kept so the release can animate and remove it. */
interface Peek {
  img: HTMLImageElement;
  scrim: HTMLElement;
  source: HTMLImageElement;
  sourceVisibility: string;
  start: PeekStart;
  /** The last transform applied, the release's starting keyframe. */
  css: string;
  scale: number;
}

const IDENTITY_CSS = 'translate(0px, 0px) scale(1)';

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

  function sourceImage(): HTMLImageElement | null {
    if (params.source) return params.source();
    if (node instanceof HTMLImageElement) return node;
    return node.querySelector<HTMLImageElement>('img:not([aria-hidden="true"])');
  }

  /** Two fingers are down: the enlarged copy goes up over everything. */
  function begin() {
    const [a, b] = [...pointers.values()];
    const source = sourceImage();
    if (!source || !source.currentSrc) {
      Log.d('pinchPeek', 'two fingers on a photo that is not drawn yet - no peek');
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
    const img = doc.createElement('img');
    img.setAttribute('data-pinch-peek', '');
    img.setAttribute('aria-hidden', 'true');
    img.alt = '';
    img.draggable = false;
    img.src = source.currentSrc;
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
      sourceVisibility: source.style.visibility,
      start: peekStart(a, b, rect),
      css: IDENTITY_CSS,
      scale: 1,
    };
    source.style.visibility = 'hidden';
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
    const { img, scrim, source, sourceVisibility } = peek;
    peek = null;
    img.getAnimations?.().forEach((a) => a.cancel());
    img.remove();
    scrim.remove();
    source.style.visibility = sourceVisibility;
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
