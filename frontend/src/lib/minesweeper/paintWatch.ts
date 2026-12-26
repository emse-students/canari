/**
 * THE WATCH THAT NAMES A WHITE BOARD (owner, Android 1.12.3, 2026-12-25). A game went white and unplayable while the
 * JS thread was alive: no error, no long task, six silent minutes. Nothing in the page could say whether the renderer
 * had stopped presenting frames, or the board had left the screen (a layer at size 0, a scale gone to NaN, the grid
 * detached). This is that witness. It logs only when something is WRONG, once per distinct fault, at `error`: a
 * heartbeat would be noise, and the line an occurrence leaves is what the next report is read from.
 *
 * Frames: every {@link CHECK_MS} one `requestAnimationFrame` is asked; when the previous one has not run in
 * {@link STALL_MS} while the page is visible, the compositor is not producing frames, which is what a white
 * screen with a live JS thread is.
 */

/** Seconds between two checks, in ms. */
export const CHECK_MS = 2000;
/** A frame requested this long ago and never run, on a visible page, is a stall. */
export const STALL_MS = 4000;

/** What the board's layer looks like from the page, read at one instant. */
export interface BoardFacts {
  connected: boolean;
  layerWidth: number;
  layerHeight: number;
  scale: number;
  panX: number;
  panY: number;
  gridChildren: number;
  cells: number;
}

/** The first thing wrong with the board's geometry, or null when it is sound. */
export function boardPaintFault(f: BoardFacts): string | null {
  if (!f.connected) return 'the board is detached from the page';
  if (![f.scale, f.panX, f.panY].every(Number.isFinite) || f.scale <= 0)
    return `the view is not a number (scale ${f.scale}, pan ${f.panX},${f.panY})`;
  if (f.layerWidth <= 0 || f.layerHeight <= 0)
    return `the board layer has no size (${f.layerWidth}x${f.layerHeight})`;
  if (f.gridChildren !== f.cells)
    return `the grid holds ${f.gridChildren} elements for ${f.cells} cells`;
  return null;
}

/** What the watch needs from the page; the defaults are the real ones, a test passes its own. */
export interface PaintWatchDeps {
  now: () => number;
  visible: () => boolean;
  requestFrame: (cb: () => void) => void;
  setTimer: (cb: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearTimer: (h: ReturnType<typeof setInterval>) => void;
}

const realDeps = (): PaintWatchDeps => ({
  now: () => performance.now(),
  visible: () => document.visibilityState === 'visible',
  requestFrame: (cb) => requestAnimationFrame(() => cb()),
  setTimer: (cb, ms) => setInterval(cb, ms),
  clearTimer: (h) => clearInterval(h),
});

/**
 * Starts watching; returns the stop function. `facts` reads the board now (null when it is not mounted yet), `context`
 * adds the game's own state (moves, scale) to a line so it carries what a report needs.
 */
export function startPaintWatch(
  facts: () => BoardFacts | null,
  context: () => Record<string, unknown>,
  deps: PaintWatchDeps = realDeps()
): () => void {
  console.debug('[minesweeper] paint watch started');
  let requestedAt: number | null = null;
  let stalled = false;
  const said = new Set<string>();

  const check = () => {
    const now = deps.now();
    if (!deps.visible()) {
      // A hidden page gets no frames by design: nothing to judge until it is shown again.
      requestedAt = null;
      return;
    }
    if (requestedAt !== null && now - requestedAt >= STALL_MS && !stalled) {
      stalled = true;
      console.error(
        '[minesweeper] no animation frame while visible: the screen is not repainting',
        {
          stalledMs: Math.round(now - requestedAt),
          ...context(),
        }
      );
    }
    if (requestedAt === null) {
      requestedAt = now;
      deps.requestFrame(() => {
        if (stalled)
          console.warn('[minesweeper] frames resumed', {
            afterMs: Math.round(deps.now() - (requestedAt ?? deps.now())),
          });
        stalled = false;
        requestedAt = null;
      });
    }
    const f = facts();
    const fault = f ? boardPaintFault(f) : null;
    if (fault && !said.has(fault)) {
      said.add(fault);
      console.error(`[minesweeper] board fault: ${fault}`, { ...f, ...context() });
    }
  };

  const handle = deps.setTimer(check, CHECK_MS);
  return () => {
    deps.clearTimer(handle);
    console.debug('[minesweeper] paint watch stopped');
  };
}
