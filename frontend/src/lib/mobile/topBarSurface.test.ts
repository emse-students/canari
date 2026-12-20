/**
 * THE RULE OF THE TOP BAR'S SURFACE, not the value of today's table: whatever the table says for the
 * two native phone platforms is what the decision returns, and nothing else is ever glass. The rendered
 * layout is tested in `MobileHeader.topBar.svelte.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decideTopBarSurface, TOP_BAR_SURFACE } from './topBarSurface';

describe('decideTopBarSurface', () => {
  it('returns the table row for each native phone platform, whatever the row says', () => {
    expect(decideTopBarSurface('ios')).toBe(TOP_BAR_SURFACE.ios);
    expect(decideTopBarSurface('android')).toBe(TOP_BAR_SURFACE.android);
  });

  it('is solid anywhere that is not a native phone app: web, a phone browser, the desktop', () => {
    for (const platform of ['web', 'windows', 'macos', 'linux', '']) {
      expect(decideTopBarSurface(platform)).toBe('solid');
    }
  });

  it('knows only the two platforms the table names', () => {
    expect(Object.keys(TOP_BAR_SURFACE).sort()).toEqual(['android', 'ios']);
  });
});

describe('reduced transparency', () => {
  // happy-dom has no `prefers-reduced-transparency`, so the one media rule is read, not rendered.
  it('draws the glass bar as the solid block, without the blur', () => {
    const css = readFileSync('src/app.css', 'utf8');
    expect(css).toMatch(
      /prefers-reduced-transparency: reduce\) \{\s*\.phone-header\.glass-surface \{\s*background: var\(--surface-elevated\);\s*-webkit-backdrop-filter: none;\s*backdrop-filter: none;/
    );
  });
});
