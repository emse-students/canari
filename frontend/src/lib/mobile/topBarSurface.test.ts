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
  // happy-dom has no `prefers-reduced-transparency`, so the shared fallback block is read, not rendered.
  // The top bar owns no second rule: `.glass-surface` reads the same tokens that block turns solid.
  it('turns the shared glass tokens solid, and the glass bar reads exactly those tokens', () => {
    const css = readFileSync('src/app.css', 'utf8');
    const head = '@media (prefers-reduced-transparency: reduce) {\n  :root:root {';
    const block = css.slice(css.indexOf(head), css.indexOf('\n}\n', css.indexOf(head)));
    expect(block).toContain('--glass-chrome-bg: var(--cn-surface);');
    expect(block).toContain('--glass-chrome-blur: none;');
    const rule = css.match(/\.glass-surface \{([^}]*)\}/)![1];
    expect(rule).toContain('background: var(--glass-chrome-bg);');
    expect(rule).toContain('backdrop-filter: var(--glass-chrome-blur);');
  });
});
