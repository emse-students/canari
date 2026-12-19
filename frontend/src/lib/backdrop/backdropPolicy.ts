/**
 * WHEN THE DECORATED BACKDROPS ARE DRAWN AT ALL, AND HOW LONG THEY FADE.
 *
 * Three inputs and one answer: the "Fonds decores" setting (on by default) AND neither
 * `prefers-reduced-motion` nor `prefers-reduced-transparency` asking for less. `app.css` repeats the
 * two media queries as a second guard (a page whose script has not run yet still honours them), and
 * `backdropPolicy.test.ts` pins both halves to this table.
 */

export interface BackdropPreferences {
  /** The "Fonds decores" setting. */
  enabled: boolean;
  /** `prefers-reduced-motion: reduce` (the platform's reduce-motion option). */
  reducedMotion: boolean;
  /** `prefers-reduced-transparency: reduce` (the platform's reduce-transparency option). */
  reducedTransparency: boolean;
}

/** The cross-fade between two sections' backdrops, in milliseconds (owner, 2026-12-18: about 200). */
export const BACKDROP_FADE_MS = 200;

/**
 * Whether the backdrop layer and the translucent surfaces are drawn. PURE and called on every
 * evaluation of a `$derived`: it logs nothing, the layout logs the TRANSITION (`+layout.svelte`).
 */
export function backdropsActive(prefs: BackdropPreferences): boolean {
  if (!prefs.enabled) return false;
  if (prefs.reducedTransparency || prefs.reducedMotion) return false;
  return true;
}

/**
 * The cross-fade duration: 200 ms on a desktop-width window, none on a phone (the same rendering, but
 * no transition there) and none under reduced motion. Opacity only, never the SVG itself.
 */
export function backdropFadeMs(args: { desktop: boolean; reducedMotion: boolean }): number {
  return args.desktop && !args.reducedMotion ? BACKDROP_FADE_MS : 0;
}

/**
 * Whether the decorative drawings (the five outline patterns) are drawn, once the layer itself is.
 * Desktop-width only (owner, 2026-12-19, "Sur telephone seulement"): on a phone the tint stays and
 * NO drawing is rendered, so nothing is created or destroyed when the screen changes. "Desktop" is
 * the app's 48 rem query (`DESKTOP_QUERY`), so the native phone apps count as phone.
 */
export function backdropMotifsDrawn(args: { desktop: boolean }): boolean {
  return args.desktop;
}
