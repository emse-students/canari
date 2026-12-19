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
 *  - in dark, the field's own placeholder, `text-muted` at the 60% the composer uses, is still 3:1.
 *    LIGHT FAILS IT (2.4:1 on the page ground): every placeholder in the app fades to 50-60%, a
 *    design call listed in the backlog entry, so it is not asserted for light yet.
 */
import { describe, expect, it } from 'vitest';
import { over, ratio, themeRgba, themeToken } from './contrast';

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

  it.runIf(dark)('a placeholder at 60% muted is still 3:1', () => {
    for (const surface of SURFACES) {
      const base = themeToken(surface, dark);
      const got = ratio(over(themeToken('text-muted', dark), base, 0.6), base);
      expect(got, `placeholder on ${surface}`).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('the ratio helper', () => {
  it('reads black on white as 21:1 and a colour on itself as 1:1', () => {
    expect(ratio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(ratio('#65686c', '#65686c')).toBeCloseTo(1, 5);
  });
});
