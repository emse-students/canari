/**
 * THE GROUND UNDER THE WEBVIEW FOLLOWS THE SURFACE AT THE BOTTOM EDGE (keyboard-and-send-motion.md).
 *
 * The Android shell paints `android.R.id.content` under the transparent WebView with the colour the
 * page posts (`canariTheme.setGround`, `MainActivity`). Wherever the WebView does not cover the
 * bottom inset, that ground IS the strip under the page. It was posted once per keyboard rise, with
 * the colour of the screen the keyboard rose over - a conversation's grey - and never again, so the
 * strip under the feed's white tab bar stayed grey until a cold restart (owner's Pixel 6a,
 * 2026-11-26). A ground posted for one surface outlives it; so it is re-read whenever the bottom
 * surface can change - a settled route, a theme apply, the tab bar mounted or unmounted, the boot
 * gate lifted, the splash gone, a keyboard rise - and posted only when it differs from the last one posted.
 *
 * Absent in the browser and on iOS (no `setGround`), where this is a no-op by design, not a fallback.
 */
import { Log } from '$lib/utils/Log';
import { cssColorToHex, groundOf } from './imeGround';

/** What made the page re-read its bottom edge, written into each post's log line. */
export type GroundSource =
  | 'keyboard-rise'
  | 'navigation'
  | 'theme'
  | 'bottom-bar'
  | 'boot-gate'
  | 'splash-done';

/** The Android shell's `setGround`, or null in the browser and on iOS (no such bridge). */
function groundBridge(): { setGround: (c: string) => void } | null {
  const bridge = (window as unknown as { canariTheme?: { setGround?: (c: string) => void } })
    .canariTheme;
  return bridge?.setGround ? (bridge as { setGround: (c: string) => void }) : null;
}

/** The last colour handed to the shell by this document, or null before the first post. */
let posted: string | null = null;

/** What the bottom row read: the element hit (null when nothing is hit-testable) and its ground. */
type BottomRead = { hit: boolean; ground: string | null };

/**
 * The opaque colour painted at the bottom edge of the window, as `#rrggbb`: the element the bottom
 * row hits (the tab bar, a composer, a full-bleed screen) and, through a translucent one, what shows
 * through it - so the ground always equals what is drawn there. `hit` is false when the document
 * has nothing hit-testable there (not laid out yet, or hidden), which is no evidence about the
 * ground; `ground` is null when something was hit and nothing under it is opaque.
 */
function readBottomGround(): BottomRead {
  const start = document.elementFromPoint(window.innerWidth / 2, window.innerHeight - 1);
  if (!start) return { hit: false, ground: null };
  return {
    hit: true,
    ground: groundOf(start, (el) => getComputedStyle(el).backgroundColor, cssColorToHex),
  };
}

/** Sources waiting for the next frame because the visible document has no layout yet. */
const frameWaiters = new Set<GroundSource>();

/** Sources waiting for the document to become visible, so a hidden cold start reads once it paints. */
const waitingForPaint = new Set<GroundSource>();

/** Re-reads every source that found nothing hit-testable, the moment the document is visible. */
function onVisible(): void {
  if (document.visibilityState !== 'visible') return;
  document.removeEventListener('visibilitychange', onVisible);
  const sources = [...waitingForPaint];
  waitingForPaint.clear();
  Log.d('nativeGround', `document visible - re-reading the bottom edge (${sources.join(', ')})`);
  for (const source of sources) syncNativeGround(source);
}

/**
 * Reads the bottom edge and posts its colour to the Android shell when it changed since the last
 * post. One function, called from every place the bottom surface can change; a repeat of the same
 * value is not sent. A read with nothing opaque keeps the native ground and says so.
 */
export function syncNativeGround(source: GroundSource): void {
  const bridge = groundBridge();
  if (!bridge) return;
  const { hit, ground } = readBottomGround();
  if (!hit) {
    // No evidence about the ground. Hidden document (a notification-launched cold start): read again
    // once it is visible. Visible but nothing laid out yet: read again on the next frame, until the
    // layout has put a child in the body; a hit never coming after that is a defect and says so.
    Log.d(
      'nativeGround',
      `nothing hit-testable at the bottom edge (${source}) - read again when painted`
    );
    if (document.visibilityState !== 'visible') {
      if (waitingForPaint.size === 0) document.addEventListener('visibilitychange', onVisible);
      waitingForPaint.add(source);
      return;
    }
    if (document.body.childElementCount === 0) {
      if (frameWaiters.has(source)) return;
      frameWaiters.add(source);
      requestAnimationFrame(() => {
        frameWaiters.delete(source);
        syncNativeGround(source);
      });
      return;
    }
    Log.w(
      'nativeGround',
      `nothing hit-testable at the bottom edge (${source}) although the layout is mounted - the native ground is kept`
    );
    return;
  }
  if (!ground) {
    Log.w(
      'nativeGround',
      `no opaque ground at the bottom edge (${source}) - the native one is kept`
    );
    return;
  }
  if (ground === posted) return;
  Log.d('nativeGround', `ground ${posted ?? 'none'} -> ${ground} (${source})`);
  posted = ground;
  bridge.setGround(ground);
}

/**
 * `syncNativeGround` once the theme's crossfade has landed. `nav`, `body` and `:root` carry a 180 ms
 * `background-color` transition (app.css, `@layer base`), so read right after a theme switch the
 * bottom edge still computes the OLD colour - the tab bar's white under a dark theme - which equals
 * the last post and would be dropped as a repeat. The read waits for the background transitions
 * running at that moment to end or be cancelled (`finished`, an event, not a timer), then reads
 * what they landed on. With none running (reduced motion, no theme change) it reads at once.
 */
export function syncNativeGroundAfterTransitions(source: GroundSource): void {
  if (!groundBridge()) return;
  // `getAnimations` flushes style first, so the transitions the switch just started are listed.
  const running =
    typeof document.getAnimations === 'function'
      ? document
          .getAnimations()
          .filter(
            (a) =>
              (a as Animation & { transitionProperty?: string }).transitionProperty ===
              'background-color'
          )
      : [];
  if (running.length === 0) {
    syncNativeGround(source);
    return;
  }
  Log.d(
    'nativeGround',
    `${running.length} background transition(s) running (${source}) - read when they land`
  );
  void Promise.allSettled(running.map((a) => a.finished)).then(() => syncNativeGround(source));
}

/** Forgets the last post, for a test that starts a fresh document. */
export function forgetPostedGroundForTest(): void {
  posted = null;
  waitingForPaint.clear();
  frameWaiters.clear();
  document.removeEventListener('visibilitychange', onVisible);
}
