/**
 * THE CONTRAST OF EVERY TEXT OVER THE BACKDROPS, COMPUTED FROM THE TOKENS OF `app.css`.
 *
 * Worst case modelled, per section and theme: two blob peaks overlapping on the bare ground, and a
 * pattern stroke on top of them. Bare ground carries the muted text (a page's subtitle) and the main
 * text; a translucent card carries both over that same worst ground. Every ratio must be at least 4.5
 * (WCAG AA, normal text). A tint strength raised past the budget fails here, with the section named.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BACKDROP_SECTIONS } from './backdropSection';

type Rgb = [number, number, number];

const css = readFileSync(join(__dirname, '../../app.css'), 'utf8');

const hex = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as Rgb;
const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = (c: Rgb) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
const over = (under: Rgb, top: Rgb, alpha: number): Rgb =>
  under.map((v, i) => v * (1 - alpha) + top[i] * alpha) as Rgb;
const ratio = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** The nth hex value a custom property is given in the file (0: light block, 1: dark block). */
function token(name: string, nth: number): Rgb {
  const all = [...css.matchAll(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`, 'g'))];
  return hex(all[nth][1]);
}

const rules = css.slice(css.indexOf('DECORATED SECTION BACKDROPS'));
const blocks = {
  light: rules.slice(rules.indexOf(':root {'), rules.indexOf(":root[data-theme='dark'] {")),
  dark: rules.slice(
    rules.indexOf(":root[data-theme='dark'] {"),
    rules.indexOf('.section-backdrop {')
  ),
};

function themeTokens(theme: 'light' | 'dark') {
  const n = theme === 'light' ? 0 : 1;
  const pct = (name: string) =>
    Number(blocks[theme].match(new RegExp(`${name}: (\\d+)%`))![1]) / 100;
  return {
    bg: token('--cn-bg', n),
    // The light card is the surface itself (`--cn-surface-card: var(--cn-surface)`), the dark one its own step.
    surface: token('--cn-surface', n),
    card: theme === 'light' ? token('--cn-surface', 0) : token('--cn-surface-card', 0),
    main: token('--text-main', n),
    muted: token('--text-muted', n),
    surfacePct: pct('--backdrop-surface-pct'),
    patternPct: pct('--backdrop-pattern-pct'),
    pct,
  };
}

const measured: string[] = [];

describe.each(['light', 'dark'] as const)('contrast over the backdrops, %s', (theme) => {
  const t = themeTokens(theme);

  it('reads the tokens it thinks it reads', () => {
    expect(t.surfacePct).toBe(theme === 'light' ? 0.84 : 0.8);
    expect(lum(t.bg)).toBeLessThan(theme === 'light' ? 1 : 0.01);
  });

  it.each(BACKDROP_SECTIONS)('%s keeps every text at 4.5:1 or more', (section) => {
    const tint = hex(
      blocks[theme].match(new RegExp(`--backdrop-${section}-tint: (#[0-9a-f]{6})`))![1]
    );
    const ink = hex(
      blocks[theme].match(new RegExp(`--backdrop-${section}-ink: (#[0-9a-f]{6})`))![1]
    );
    const blob = t.pct(`--backdrop-${section}-blob`);
    // Two blob peaks on top of each other, then a pattern stroke on top of that.
    const ground = over(t.bg, tint, 1 - (1 - blob) ** 2);
    const groundWithStroke = over(ground, ink, t.patternPct);
    const cardOver = (surface: Rgb) => over(groundWithStroke, surface, t.surfacePct);

    const cases = {
      'muted on bare ground under two blobs': ratio(t.muted, ground),
      'main on bare ground under two blobs': ratio(t.main, ground),
      'muted on a translucent card over blobs and stroke': ratio(t.muted, cardOver(t.surface)),
      'main on a translucent card over blobs and stroke': ratio(t.main, cardOver(t.surface)),
      'muted on a translucent feed card over blobs and stroke': ratio(t.muted, cardOver(t.card)),
    };
    for (const [name, value] of Object.entries(cases)) {
      measured.push(`${theme} ${section} ${name}: ${value.toFixed(2)}`);
      expect(value, `${theme} ${section}: ${name}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

it('reports every ratio when CONTRAST_REPORT names a file', () => {
  // A way to READ the numbers (the wiki page quotes them), not an assertion: the checks are above.
  const out = process.env.CONTRAST_REPORT;
  if (out) writeFileSync(out, measured.join('\n'));
  expect(measured.length).toBe(2 * BACKDROP_SECTIONS.length * 5);
});
