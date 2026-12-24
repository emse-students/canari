/**
 * THE DARK-MODE CONTRAST PASS, HELD (owner, 2026-12-09, `docs/wiki/decisions/2026-12-09/dark-mode-pass-in-1-10-0.md`).
 *
 * The owner saw dashboard hub subtitles and Mail fields "almost invisible" in dark mode. The tokens
 * themselves are not the cause (this file proves it, recomputed from `app.css` so a token cannot
 * drift under the ratios the wiki quotes): the cause is a text element faded with an opacity
 * suffix, which `mutedTextOpacity.test.ts` refuses. What is held here, in BOTH themes:
 *
 *  - text (`text-main`, `text-muted`) is 4.5:1 on every surface a page draws text on;
 *  - a field's edge (`cn-border-field`) is 3:1 on the surface it sits on (WCAG 1.4.11);
 *  - the field's own placeholder, `--text-placeholder` (muted at one strength, read from `app.css`), is
 *    3:1 on every surface in BOTH themes. It was 50-60% of muted, 2.4:1 in light, until 2026-12-24
 *    (the lead took the owner's open "pick a strength" call: the reversible one, a single token), and
 *    no placeholder class or rule may fade muted by its own percentage again.
 */
import { describe, expect, it } from 'vitest';
import { readSource } from '../../test/sourceTree';
import { shippedSources } from './markupTree';
import { withoutAnyComments } from './markupSources';
import { over, ratio, themeRgba, themeToken } from './contrast';

/** The strength of `--text-placeholder` in `app.css`, as a 0-1 alpha. */
function placeholderStrength(): number {
  const m = readSource('src/app.css').match(
    /--text-placeholder:\s*color-mix\(in srgb,\s*var\(--text-muted\)\s*(\d+)%,\s*transparent\)/
  );
  if (!m) throw new Error('--text-placeholder is not a color-mix of --text-muted in app.css');
  return Number(m[1]) / 100;
}

const SURFACES = ['cn-bg', 'cn-surface', 'cn-surface-alt', 'surface-elevated', 'control-fill'];

describe.each([
  ['light', false],
  ['dark', true],
])('%s theme', (_theme, dark) => {
  it.each(['text-main', 'text-muted'])('%s is 4.5:1 on every surface', (name) => {
    for (const surface of SURFACES) {
      const got = ratio(themeToken(name, dark), themeToken(surface, dark));
      expect(got, `${name} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('a field edge is 3:1 on the surfaces a field sits on', () => {
    const edge = themeRgba('cn-border-field', dark);
    for (const surface of ['cn-bg', 'cn-surface', 'surface-elevated']) {
      const base = themeToken(surface, dark);
      const got = ratio(over(edge.hex, base, edge.alpha), base);
      expect(got, `field edge on ${surface}`).toBeGreaterThanOrEqual(3);
    }
  });

  it('a placeholder at the token strength is 3:1', () => {
    for (const surface of SURFACES) {
      const base = themeToken(surface, dark);
      const got = ratio(over(themeToken('text-muted', dark), base, placeholderStrength()), base);
      expect(got, `placeholder on ${surface}`).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('no placeholder fades muted by itself', () => {
  it('uses the token, never `placeholder:text-text-muted/NN` or a percentage `::placeholder` mix', () => {
    const bad: string[] = [];
    for (const { path, text } of shippedSources('src')) {
      if (/placeholder:text-text-muted\/\d+/.test(withoutAnyComments(text))) bad.push(path);
    }
    const css = readSource('src/app.css');
    for (const rule of css.matchAll(/([^{}]*::placeholder[^{}]*)\{([^}]*)\}/g)) {
      if (/var\(--text-muted\)\s*\d+%/.test(rule[2])) bad.push(`app.css ${rule[1].trim()}`);
    }
    expect(bad).toEqual([]);
  });
});

describe('the ratio helper', () => {
  it('reads black on white as 21:1 and a colour on itself as 1:1', () => {
    expect(ratio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(ratio('#65686c', '#65686c')).toBeCloseTo(1, 5);
  });
});
