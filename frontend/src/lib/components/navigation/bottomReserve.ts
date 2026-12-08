import { Log } from '$lib/utils/Log';

/**
 * The CSS value of `--bottom-nav-reserve` for a native tab bar the plugin measured at `measuredPx`.
 *
 * WHY A FLOOR. The reserve is the ONE place every scroller takes its bottom room from, and the native
 * bar's measure is taken once, as the bar is configured: a read made before UIKit has applied the
 * home-indicator inset comes back short (49 instead of 83 on a notched iPhone) and nothing re-reads
 * it, so the last row of every scrolling page sat under the bar (owner's screenshots, 2026-12-08).
 * A bar that is on screen is never smaller than the web bar's own reserve (`--bottom-nav-height` +
 * its border + the safe area, which are the same numbers the classic bar measures), so the measure
 * may only RAISE it. A hidden bar measures 0 and covers nothing: it keeps 0, never the floor.
 *
 * @param measuredPx the plugin's `getTabBarInsets().bottom`, 0 when the bar is hidden.
 */
export function bottomReserveValue(measuredPx: number): string {
  if (!(measuredPx > 0)) {
    Log.d('bottomReserve', `bar covers nothing (${measuredPx}) - reserve 0px`);
    return '0px';
  }
  Log.d('bottomReserve', `bar covers ${measuredPx}px - floored at the web bar's reserve`);
  return `max(${measuredPx}px, ${WEB_BAR_RESERVE})`;
}

/** The web bar's reserve, spelt from the same tokens as `:root` in `app.css` (`--bottom-nav-reserve`). */
const WEB_BAR_RESERVE = 'var(--bottom-nav-height) + 1px + var(--safe-area-inset-bottom, 0px)';
