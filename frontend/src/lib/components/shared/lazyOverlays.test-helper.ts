/**
 * Waits for an overlay a tap opened to be drawn: its chunk (`lazyOverlays.ts`) and the render that
 * follows. Test-only; the spinner in between is covered by `LazyOverlay.svelte.test.ts`.
 */
import { flushSync } from 'svelte';

export async function overlayDrawn(load: () => Promise<unknown>): Promise<void> {
  await load();
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync();
}
