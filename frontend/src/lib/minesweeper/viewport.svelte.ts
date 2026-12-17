import {
  DOUBLE_TAP_SCALE,
  MAX_SCALE,
  clampView,
  fitView,
  glideStep,
  minScaleFor,
  releaseVelocity,
  zoomAt,
  type Insets,
  type Sample,
  type View,
} from './view';

/** Pointer movement (px) past which a pending tap or long press is treated as a pan. */
export const PAN_THRESHOLD_PX = 10;

/** Two taps on the same target within this window zoom instead of acting twice. */
export const DOUBLE_TAP_MS = 280;

/** Base duration of the animated zoom a double-tap or a reset triggers; the owner scales it by the animation setting. */
export const VIEW_TRANSITION_BASE_MS = 220;

/** What a viewport needs from its owner. */
export interface ViewportOptions {
  /** Room kept free around the board for floating controls. */
  insets: Insets;
  /** Duration (ms) of an animated zoom; read at each use so a setting change applies at once. 0 lands the view. */
  transitionMs: () => number;
  /**
   * Called when a gesture takes the pointer for the VIEW (a pinch started, or a drag passed the pan threshold):
   * a game cancels its pending long press here, a spectator has nothing to cancel.
   */
  onViewGesture?: (kind: 'pinch' | 'pan') => void;
  /** Called when a pointer lifts, after the viewport has forgotten it. */
  onRelease?: () => void;
}

/**
 * THE ZOOM AND PAN OF A MINESWEEPER BOARD, ONE IMPLEMENTATION (owner, 2026-12-01: the replay must move like the game):
 * the pinch, the wheel, the drag with its flick, the double-tap zoom and the fit, over the pure geometry of `view.ts`.
 * The game and the replay viewer both drive it; it never plays a move, it only moves the picture, so a spectator who
 * binds it can look anywhere and change nothing. docs/wiki/frontend/modules/minesweeper.md, "The replay".
 *
 * Bind `viewportEl` (the clipping box that receives the gestures) and `layerEl` (the board layer at its natural size,
 * which the owner transforms), and put the handlers on the viewport.
 */
export class MinesweeperViewport {
  viewportEl = $state<HTMLDivElement | null>(null);
  layerEl = $state<HTMLDivElement | null>(null);
  scale = $state(1);
  panX = $state(0);
  panY = $state(0);
  /** Scale at which the whole board fits; the floor of the zoom range on a small screen. */
  fitScale = $state(1);
  /** True for the short moment an animated zoom is playing; every gesture cancels it. */
  viewTransition = $state(false);
  /** False while the view is the automatic fit, so a resize or rotation refits it; true once the viewer moved it. */
  viewAdjusted = false;
  /** True once a drag or pinch moved the view, so the trailing click is swallowed. */
  justPanned = false;
  /** The kind of the last pointer that went down (touch, mouse, pen). */
  lastPointerType = '';

  readonly #options: ViewportOptions;
  readonly #panMargin: number;
  #transitionTimer: ReturnType<typeof setTimeout> | null = null;
  #isPanning = false;
  #panPointerId: number | null = null;
  #panOrigin = { x: 0, y: 0, panX: 0, panY: 0 };
  #panSamples: Sample[] = [];
  #glideFrame: number | null = null;
  #isPinching = false;
  #pinch = { dist: 0, scale: 1, panX: 0, panY: 0, mid: { x: 0, y: 0 } };
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- imperative gesture state, read only in pointer handlers
  readonly #pointers = new Map<number, { x: number; y: number }>();
  #dragPointerId: number | null = null;
  #dragOrigin = { x: 0, y: 0, panX: 0, panY: 0 };
  #lastTap: { key: unknown; at: number } | null = null;

  constructor(options: ViewportOptions) {
    this.#options = options;
    const i = options.insets;
    // A board larger than the screen may be dragged past its edge by the largest reserved space, plus a little.
    this.#panMargin = Math.max(i.top, i.right, i.bottom, i.left) + 8;
  }

  /** The layer's inline style: the view as a transform, animated only while a zoom animation plays. */
  get layerStyle(): string {
    const transition = this.viewTransition
      ? `transform ${this.#options.transitionMs()}ms ease-out`
      : 'none';
    return `transform: translate3d(${this.panX}px, ${this.panY}px, 0) scale(${this.scale}); transform-origin: 0 0; transition: ${transition};`;
  }

  /** Forgets the last tap: the next one starts a new pair. */
  resetTap() {
    this.#lastTap = null;
  }

  /**
   * THE ONE DOUBLE-TAP DETECTOR: records a tap on `key` (a cell, or any constant for a whole stage) and, when it follows
   * a tap on the same key within {@link DOUBLE_TAP_MS}, zooms at the point and returns true. The caller decides WHICH
   * taps count (touch only, a setting, the first tap having dug) and calls {@link resetTap} for the ones that do not.
   */
  doubleTap(key: unknown, clientX: number, clientY: number): boolean {
    const now = performance.now();
    const last = this.#lastTap;
    if (last && last.key === key && now - last.at < DOUBLE_TAP_MS) {
      this.#lastTap = null;
      this.toggleZoomAt(clientX, clientY);
      return true;
    }
    this.#lastTap = { key, at: now };
    return false;
  }

  /** How many pointers are down on the viewport right now. */
  get pointerCount(): number {
    return this.#pointers.size;
  }

  /** Whether the view is being panned right now (a key must not act under a drag). */
  get panning(): boolean {
    return this.#isPanning;
  }

  /** Viewport and board sizes in CSS px; the board's is its natural (untransformed) size. */
  #geometry() {
    if (!this.viewportEl || !this.layerEl) return null;
    return {
      viewport: { width: this.viewportEl.clientWidth, height: this.viewportEl.clientHeight },
      board: { width: this.layerEl.offsetWidth, height: this.layerEl.offsetHeight },
    };
  }

  /** Puts a view on screen, kept inside the bounds so the board can never be lost off-screen. Returns what was applied. */
  applyView(next: View): View {
    const g = this.#geometry();
    const v = g ? clampView(next, g.viewport, g.board, this.#panMargin) : next;
    this.scale = v.scale;
    this.panX = v.panX;
    this.panY = v.panY;
    this.viewAdjusted = true;
    return v;
  }

  /** Fits the whole board to the screen, as large as it goes, clear of the insets, and centres it. */
  centerView() {
    const g = this.#geometry();
    if (!g) return;
    const fit = fitView(g.viewport, g.board, this.#options.insets);
    this.fitScale = fit.scale;
    this.scale = fit.scale;
    this.panX = fit.panX;
    this.panY = fit.panY;
    this.viewAdjusted = false;
  }

  /** Keeps the fit current when the screen changes; refits only a view the viewer has not moved. */
  refit() {
    if (!this.viewAdjusted) {
      this.centerView();
      return;
    }
    const g = this.#geometry();
    if (!g) return;
    this.fitScale = fitView(g.viewport, g.board, this.#options.insets).scale;
    this.applyView({ scale: this.scale, panX: this.panX, panY: this.panY });
  }

  /** Runs a view change as a short animation; the next gesture cancels it. */
  animateView(change: () => void) {
    const ms = this.#options.transitionMs();
    if (ms === 0) {
      this.cancelViewTransition();
      change();
      return;
    }
    this.viewTransition = true;
    change();
    if (this.#transitionTimer) clearTimeout(this.#transitionTimer);
    this.#transitionTimer = setTimeout(() => {
      this.viewTransition = false;
      this.#transitionTimer = null;
    }, ms + 20);
  }

  cancelViewTransition() {
    if (this.#transitionTimer) clearTimeout(this.#transitionTimer);
    this.#transitionTimer = null;
    this.viewTransition = false;
  }

  stopGlide() {
    if (this.#glideFrame !== null) {
      cancelAnimationFrame(this.#glideFrame);
      this.#glideFrame = null;
    }
  }

  /** Stops every timer and frame this viewport owns: the owner calls it on teardown. */
  dispose() {
    this.stopGlide();
    this.cancelViewTransition();
  }

  /** Keeps the board travelling after a flick, slowing down, and stopping dead against an edge. */
  #startGlide(vx: number, vy: number) {
    this.stopGlide();
    if (vx === 0 && vy === 0) return;
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(now - last, 50);
      last = now;
      const g = glideStep(vx, vy, dt);
      const want = { scale: this.scale, panX: this.panX + g.dx, panY: this.panY + g.dy };
      const got = this.applyView(want);
      vx = got.panX !== want.panX ? 0 : g.vx;
      vy = got.panY !== want.panY ? 0 : g.vy;
      this.#glideFrame = vx !== 0 || vy !== 0 ? requestAnimationFrame(step) : null;
    };
    this.#glideFrame = requestAnimationFrame(step);
  }

  /** Rescales around a point (relative to the viewport's top-left) so that point stays fixed on screen. */
  zoomViewAt(sx: number, sy: number, newScale: number) {
    this.applyView(
      zoomAt(
        { scale: this.scale, panX: this.panX, panY: this.panY },
        sx,
        sy,
        newScale,
        minScaleFor(this.fitScale)
      )
    );
  }

  /** Double-tap: zoom in on the tapped point, or back out to the fit when already zoomed in. */
  toggleZoomAt(clientX: number, clientY: number) {
    if (!this.viewportEl) return;
    const rect = this.viewportEl.getBoundingClientRect();
    this.stopGlide();
    this.animateView(() => {
      if (this.scale > this.fitScale * 1.3) this.centerView();
      else
        this.zoomViewAt(
          clientX - rect.left,
          clientY - rect.top,
          Math.min(MAX_SCALE, this.fitScale * DOUBLE_TAP_SCALE)
        );
    });
  }

  handleWheel = (e: WheelEvent) => {
    if (!this.viewportEl) return;
    e.preventDefault();
    this.cancelViewTransition();
    this.stopGlide();
    const rect = this.viewportEl.getBoundingClientRect();
    // Proportional to the delta, so a trackpad pinch (ctrl+wheel, small deltas) is as smooth as a mouse notch.
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    this.zoomViewAt(e.clientX - rect.left, e.clientY - rect.top, this.scale * factor);
  };

  #beginPan(e: PointerEvent) {
    this.#isPanning = true;
    this.#isPinching = false;
    this.#panPointerId = e.pointerId;
    this.#panOrigin = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
    this.#panSamples = [{ t: performance.now(), x: e.clientX, y: e.clientY }];
    this.justPanned = true;
    this.viewportEl?.setPointerCapture(e.pointerId);
  }

  #beginPinch() {
    if (!this.viewportEl) return;
    const pts = [...this.#pointers.values()].slice(0, 2);
    if (pts.length < 2) return;
    this.#isPanning = false;
    this.#panPointerId = null;
    this.#isPinching = true;
    this.justPanned = true;
    const rect = this.viewportEl.getBoundingClientRect();
    this.#pinch = {
      dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
      scale: this.scale,
      panX: this.panX,
      panY: this.panY,
      mid: {
        x: (pts[0].x + pts[1].x) / 2 - rect.left,
        y: (pts[0].y + pts[1].y) / 2 - rect.top,
      },
    };
  }

  handlePointerDown = (e: PointerEvent) => {
    this.cancelViewTransition();
    this.stopGlide();
    this.lastPointerType = e.pointerType;
    this.#pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this.#pointers.size >= 2) {
      this.#options.onViewGesture?.('pinch');
      this.#dragPointerId = null;
      this.#beginPinch();
      return;
    }

    const isMiddleButton = e.button === 1;
    const isAltDrag = e.button === 0 && e.altKey;
    if (isMiddleButton || isAltDrag) {
      e.preventDefault();
      this.#beginPan(e);
      return;
    }

    // Any primary pointer may become a pan once it moves past the threshold - mouse included.
    if (e.button === 0) {
      this.#dragPointerId = e.pointerId;
      this.#dragOrigin = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
    }
  };

  handlePointerMove = (e: PointerEvent) => {
    if (this.#pointers.has(e.pointerId)) {
      this.#pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    if (this.#isPinching && this.#pointers.size >= 2 && this.viewportEl) {
      const pts = [...this.#pointers.values()].slice(0, 2);
      const start = this.#pinch;
      if (start.dist === 0) return;
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const rect = this.viewportEl.getBoundingClientRect();
      const mid = {
        x: (pts[0].x + pts[1].x) / 2 - rect.left,
        y: (pts[0].y + pts[1].y) / 2 - rect.top,
      };
      const newScale = Math.min(
        MAX_SCALE,
        Math.max(minScaleFor(this.fitScale), (start.scale * dist) / start.dist)
      );
      const contentX = (start.mid.x - start.panX) / start.scale;
      const contentY = (start.mid.y - start.panY) / start.scale;
      this.applyView({
        scale: newScale,
        panX: mid.x - contentX * newScale,
        panY: mid.y - contentY * newScale,
      });
      return;
    }

    if (this.#isPanning && e.pointerId === this.#panPointerId) {
      this.#panSamples.push({ t: performance.now(), x: e.clientX, y: e.clientY });
      if (this.#panSamples.length > 8) this.#panSamples.shift();
      this.applyView({
        scale: this.scale,
        panX: this.#panOrigin.panX + (e.clientX - this.#panOrigin.x),
        panY: this.#panOrigin.panY + (e.clientY - this.#panOrigin.y),
      });
      return;
    }

    if (this.#dragPointerId === e.pointerId) {
      const dx = e.clientX - this.#dragOrigin.x;
      const dy = e.clientY - this.#dragOrigin.y;
      if (Math.hypot(dx, dy) > PAN_THRESHOLD_PX) {
        this.#options.onViewGesture?.('pan');
        this.#lastTap = null;
        this.#dragPointerId = null;
        this.#isPanning = true;
        this.#isPinching = false;
        this.justPanned = true;
        this.#panPointerId = e.pointerId;
        this.#panOrigin = { ...this.#dragOrigin };
        this.#panSamples = [{ t: performance.now(), x: e.clientX, y: e.clientY }];
        this.viewportEl?.setPointerCapture(e.pointerId);
        this.applyView({
          scale: this.scale,
          panX: this.#panOrigin.panX + dx,
          panY: this.#panOrigin.panY + dy,
        });
      }
    }
  };

  handlePointerUp = (e: PointerEvent) => {
    this.#pointers.delete(e.pointerId);
    if (e.pointerId === this.#dragPointerId) this.#dragPointerId = null;
    this.#options.onRelease?.();
    if (e.pointerId === this.#panPointerId) {
      this.#isPanning = false;
      this.#panPointerId = null;
      // Inertia is a touch affordance: a mouse drag stops where the cursor does.
      if (e.type === 'pointerup' && e.pointerType === 'touch') {
        const { vx, vy } = releaseVelocity(this.#panSamples, performance.now());
        this.#startGlide(vx, vy);
      }
      this.#panSamples = [];
    }
    if (this.#isPinching && this.#pointers.size < 2) this.#isPinching = false;
    if (this.#pointers.size === 0) {
      // Deferred so a trailing click on the same tick is still swallowed; clearing it here (and not only when a
      // single-finger pan ends) is what stops a pinch leaving the NEXT tap swallowed.
      setTimeout(() => {
        this.justPanned = false;
      }, 0);
    }
  };
}
