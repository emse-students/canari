/**
 * The live answer to "are the decorated backdrops drawn right now?".
 *
 * Reads the "Fonds decores" setting and the two reduce-less media queries and keeps them current: a
 * reader who flips the platform's reduce-motion option while the app is open sees the layer go at
 * once. The pure rule is `backdropsActive` (tested); this file only wires it to the browser.
 */
import { settings } from '$lib/stores/settingsStore.svelte';
import { Log } from '$lib/utils/Log';
import { backdropFadeMs, backdropMotifsDrawn, backdropsActive } from './backdropPolicy';

const MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const TRANSPARENCY_QUERY = '(prefers-reduced-transparency: reduce)';
const DESKTOP_QUERY = '(min-width: 48rem)';

let reducedMotion = $state(false);
let reducedTransparency = $state(false);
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

/** Starts following the media queries (once). Called by the layout when it mounts. */
export function attachBackdropQueries(): void {
  if (attached) return;
  attached = true;
  watch(MOTION_QUERY, (v) => (reducedMotion = v));
  watch(TRANSPARENCY_QUERY, (v) => (reducedTransparency = v));
  watch(DESKTOP_QUERY, (v) => (desktop = v));
}

export const backdropState = {
  /** Whether the backdrop layer and the translucent surfaces are drawn. */
  get active(): boolean {
    return backdropsActive({
      enabled: settings.sectionBackdropsEnabled,
      reducedMotion,
      reducedTransparency,
    });
  },
  /** Whether the decorative drawings are rendered (desktop width only; a phone keeps the tint). */
  get motifs(): boolean {
    return backdropMotifsDrawn({ desktop });
  },
  /** The cross-fade duration to use now. */
  get fadeMs(): number {
    return backdropFadeMs({ desktop, reducedMotion });
  },
};
