/**
 * A MINIMISED CALL'S BAR IS ABOVE EVERY LAYER THAT COVERS THE SCREEN (CALL-BAR-COVERED, 2026-10-19).
 *
 * Read on the Mi 9T and the iPhone: with the new-post composer or its camera open, the call bar was
 * under that layer - `elementFromPoint` at its hang-up returned the camera's video - so the call
 * could not be ended until the layer closed. The bar is a row of the banner column (`--z-banner`,
 * 120) and those layers sit on the overlay stack (200-309), under the call.
 *
 * The rule (calls-screen-and-sounds.md, "The bar is never under a layer"): while a call bar is up, the column takes
 * `--z-call`, and every covering surface pushes its top inset below the column. This file holds the
 * three halves that a later edit could undo without any other test noticing: the ORDER (no rung a
 * covering surface uses may reach `--z-call`), the CSS that applies it, and the inset every top
 * control reads.
 */
import { describe, it, expect } from 'vitest';
import { withoutComments } from './markupSources';
import { svelteSources } from './markupTree';
import { OVERLAY_Z_LIMIT } from '$lib/utils/overlayStack';
import { readSource, relativeTo } from '../../test/sourceTree';

const src = 'src';
// A Windows checkout reads CRLF, and every pattern below is written in LF.
const css = readSource(`${src}/app.css`).replace(/\r\n/g, '\n');
// The markup comes from the run's source snapshot (no disk walk), comment-stripped once here.
const markup = svelteSources(src).map(({ path, text }) => ({
  path,
  text: withoutComments(text),
}));

const rung = (name: string): number => {
  const match = css.match(new RegExp(`--z-${name}:\\s*(\\d+);`));
  expect(match, `--z-${name} is a rung of the ladder`).not.toBeNull();
  return Number(match![1]);
};

/** The rungs a covering surface can take: every rung named in a file that uses `coversScreen`. */
function coveringRungs(): { file: string; name: string }[] {
  const out: { file: string; name: string }[] = [];
  for (const { path, text } of markup) {
    if (!/fromAction\(\s*coversScreen\b/.test(text)) continue;
    for (const match of text.matchAll(/--z-([a-z-]+)/g)) {
      out.push({ file: relativeTo(path, src), name: match[1] });
    }
  }
  return out;
}

describe('the call bar and the layers that cover the screen', () => {
  it('reads the tree it thinks it does: the root layout is in the scan', () => {
    expect(markup.length).toBeGreaterThan(200);
    expect(markup.map(({ path }) => path)).toContain('src/routes/+layout.svelte');
  });

  it('every rung a covering surface uses is below --z-call, and the overlay stack ends below it', () => {
    const call = rung('call');
    const found = coveringRungs();
    const above = found.filter((f) => f.name !== 'call' && rung(f.name) >= call);
    expect(above, 'a covering surface at or above the call bar would hide its hang-up').toEqual([]);
    // Modals, sheets, viewers, drawers and confirmations take no rung: they sit on the overlay
    // stack (`utils/overlayStack.ts`), whose whole range must end below the call.
    expect(OVERLAY_Z_LIMIT).toBeLessThanOrEqual(call);
    expect(OVERLAY_Z_LIMIT).toBeGreaterThan(rung('banner'));
  });

  it('lifts the banner column to --z-call while a call bar is up', () => {
    expect(css).toMatch(
      /:root\[data-call-bar\] \.app-banner-column \{\s*z-index: var\(--z-call\);\s*\}/
    );
    const layout = readSource(`${src}/routes/+layout.svelte`);
    expect(layout).toMatch(/bind:this=\{bannerColumn\}\s+class="app-banner-column /);
  });

  it('pushes every covering surface top inset below the column, resolved on the root', () => {
    expect(css).toMatch(
      /:root \{\s*--app-cover-top: calc\(var\(--safe-area-inset-top, 0px\) \+ var\(--app-banner-height, 0px\)\);\s*\}/
    );
    expect(css).toMatch(
      /:root\[data-call-bar\] \[data-covers-screen\] \{\s*--safe-area-inset-top: var\(--app-cover-top\);\s*\}/
    );
  });

  it('gives the camera tab its status-bar padding back while a call bar is up, and only once', () => {
    // The padding reads the ROOT's inset, and the subtree's inset is zeroed: the camera's controls,
    // already below the padded bar, would otherwise add the status bar a second time.
    expect(css).toMatch(/:root \{[^}]*--app-status-top: var\(--safe-area-inset-top, 0px\);[^}]*\}/);
    expect(css).toMatch(
      /:root\.fullscreen-place-open\[data-call-bar\] \.app-shell \{\s*padding-top: var\(--app-status-top\);\s*--safe-area-inset-top: 0px;\s*\}/
    );
  });

  it('a full-screen place pads none of its sides in the shell - its controls do', () => {
    expect(css).toMatch(
      /\.fullscreen-place-open \.app-shell \{\s*padding-top: 0;\s*padding-left: 0;\s*padding-right: 0;\s*\}/
    );
  });

  it('no component reads the top inset from env() - that one would not move below the bar', () => {
    const readers = markup
      .filter(({ text }) => /env\(safe-area-inset-top/.test(text))
      .map(({ path }) => relativeTo(path, src));
    expect(readers).toEqual([]);
  });
});
