/**
 * THE TOP BAR'S SURFACE IS A TABLE BY PLATFORM, and the markup and stylesheet honour it. No rendering
 * test sees a backdrop, so the stylesheet half reads the rules (as `chatChromeBarsGlass.test.ts` does).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decideTopBarSurface, TOP_BAR_SURFACE } from './topBarSurface';

const css = readFileSync('src/app.css', 'utf8');
const header = readFileSync('src/lib/components/navigation/MobileHeader.svelte', 'utf8');

describe('decideTopBarSurface', () => {
  it('reads the table for the two native phone platforms', () => {
    expect(decideTopBarSurface('ios')).toBe(TOP_BAR_SURFACE.ios);
    expect(decideTopBarSurface('android')).toBe(TOP_BAR_SURFACE.android);
  });

  it('is solid anywhere that is not a native phone app', () => {
    for (const platform of ['web', 'windows', 'macos', 'linux', '']) {
      expect(decideTopBarSurface(platform)).toBe('solid');
    }
  });

  it('starts as glass on both phones (the bench readings may flip Android)', () => {
    expect(TOP_BAR_SURFACE).toEqual({ ios: 'glass', android: 'glass' });
  });
});

describe('the top bar is one surface', () => {
  it('lets the header own the inset and the shell give its padding back, on a phone and with no banner', () => {
    expect(css).toMatch(
      /@media \(width < 48rem\) \{\s*:root\[data-phone-header\]:not\(\[data-banner-up\]\) \.app-shell \{\s*padding-top: 0;/
    );
    expect(css).toMatch(
      /:root\[data-phone-header\]:not\(\[data-banner-up\]\) \.phone-header \{\s*height: calc\(3\.5rem \+ var\(--safe-area-inset-top, 0px\)\);\s*padding-top: var\(--safe-area-inset-top, 0px\);/
    );
  });

  it('wears the shared glass recipe, not a second one', () => {
    const rule = css.match(/\.glass-surface \{([^}]*)\}/)![1];
    expect(rule).toContain('var(--glass-chrome-bg)');
    expect(rule).toMatch(/-webkit-backdrop-filter:\s*var\(--glass-chrome-blur\)/);
    expect(rule).toMatch(/[^-]backdrop-filter:\s*var\(--glass-chrome-blur\)/);
    expect(header).toContain("'glass-surface'");
    expect(header).toContain('topBarSurface()');
  });

  it('falls back to the solid block under reduced transparency', () => {
    expect(css).toMatch(
      /prefers-reduced-transparency: reduce\) \{\s*\.phone-header\.glass-surface \{\s*background: var\(--surface-elevated\);/
    );
  });
});
