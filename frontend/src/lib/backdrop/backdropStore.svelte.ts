/**
 * The live answer to "are the decorated backdrops drawn right now?".
 *
 * Reads the "Fonds decores" setting and the two reduce-less media queries and keeps them current: a
 * reader who flips the platform's reduce-motion option while the app is open sees the layer go at
 * once. iOS WebKit exposes no `prefers-reduced-transparency`, so the iOS shell carries its Reduce
 * Transparency option itself (`canari:reduce-transparency`, below). The pure rule is
 * `backdropsActive` (tested); this file only wires it to the browser.
 */
import { settings } from '$lib/stores/settingsStore.svelte';
import { Log } from '$lib/utils/Log';
import { backdropFadeMs, backdropsActive } from './backdropPolicy';

const MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const TRANSPARENCY_QUERY = '(prefers-reduced-transparency: reduce)';
const DESKTOP_QUERY = '(min-width: 48rem)';

/** The `CustomEvent` the iOS shell dispatches on `window` (detail `{ enabled }`), on every change and at every page load. */
export const REDUCE_TRANSPARENCY_EVENT = 'canari:reduce-transparency';
/** The value the shell also leaves on `window`, for a page that attaches after the first event. */
export const REDUCE_TRANSPARENCY_GLOBAL = '__canariReduceTransparency';

let reducedMotion = $state(false);
let reducedTransparency = $state(false);
let nativeReducedTransparency = $state(false);
let desktop = $state(false);
let attached = false;

function watch(query: string, apply: (matches: boolean) => void): void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  const mql = window.matchMedia(query);
  apply(mql.matches);
  mql.addEventListener('change', (e) => {
    Log.d('BACKDROP', `${query} -> ${e.matches}`);
    apply(e.matches);
  });
}

/**
 * The flag a native shell carries, or null for anything else. The detail is untrusted input from a
 * native layer: only a real boolean is taken (never a string, never a guess).
 */
export function parseReduceTransparency(detail: unknown): boolean | null {
  if (typeof detail !== 'object' || detail === null) return null;
  const enabled = (detail as { enabled?: unknown }).enabled;
  return typeof enabled === 'boolean' ? enabled : null;
}

/**
 * Follows the iOS Reduce Transparency option (`UIAccessibility.isReduceTransparencyEnabled`), which
 * the shell pushes as `canari:reduce-transparency`. Reads the value the shell already left on the
 * window first (the order of shell and page never matters), then every event. Returns the detach.
 */
export function attachNativeReducedTransparency(win: Window = window): () => void {
  Log.d('BACKDROP', 'following the native reduce-transparency option');
  const known = (win as unknown as Record<string, unknown>)[REDUCE_TRANSPARENCY_GLOBAL];
  if (typeof known === 'boolean') {
    Log.d('BACKDROP', `native reduce-transparency already published: ${known}`);
    nativeReducedTransparency = known;
  }
  const listener = (event: Event) => {
    const enabled = parseReduceTransparency((event as CustomEvent).detail);
    if (enabled === null) {
      console.warn(`[BACKDROP] ${REDUCE_TRANSPARENCY_EVENT} carried no boolean - ignored`);
      return;
    }
    Log.d('BACKDROP', `native reduce-transparency -> ${enabled}`);
    nativeReducedTransparency = enabled;
  };
  win.addEventListener(REDUCE_TRANSPARENCY_EVENT, listener);
  return () => win.removeEventListener(REDUCE_TRANSPARENCY_EVENT, listener);
}

/** Starts following the media queries (once). Called by the layout when it mounts. */
export function attachBackdropQueries(): void {
  if (attached) return;
  attached = true;
  watch(MOTION_QUERY, (v) => (reducedMotion = v));
  watch(TRANSPARENCY_QUERY, (v) => (reducedTransparency = v));
  watch(DESKTOP_QUERY, (v) => (desktop = v));
  if (typeof window !== 'undefined') attachNativeReducedTransparency(window);
}

export const backdropState = {
  /** Whether the backdrop layer and the translucent surfaces are drawn. */
  get active(): boolean {
    return backdropsActive({
      enabled: settings.sectionBackdropsEnabled,
      reducedMotion,
      reducedTransparency: reducedTransparency || nativeReducedTransparency,
    });
  },
  /** A desktop-width window (from 48 rem): draws the decorative patterns and the keyed fade; a phone keeps the tint only. */
  get desktop(): boolean {
    return desktop;
  },
  /** The cross-fade duration to use now. */
  get fadeMs(): number {
    return backdropFadeMs({ desktop, reducedMotion });
  },
};
