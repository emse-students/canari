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

/**
 * Every declaration of the top-level rules whose selector is exactly `selector`, in file order (a later
 * one wins, as in the cascade). Read by SELECTOR, so a block added above or below changes nothing.
 */
function declarations(selector: string): Map<string, string> {
  const out = new Map<string, string>();
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const block of css.matchAll(new RegExp(`^${escaped} \\{\\n([\\s\\S]*?)\\n\\}`, 'gm'))) {
    for (const d of block[1].matchAll(/^\s{2}(--[\w-]+):\s*([^;]+);/gm)) out.set(d[1], d[2].trim());
  }
  return out;
}

const THEME_SELECTOR = { light: ':root', dark: ":root[data-theme='dark']" } as const;

/** A colour token of a theme: a hex, or a `var(--other)` followed through the same theme then the light one. */
function colour(theme: 'light' | 'dark', name: string): Rgb {
  const own = declarations(THEME_SELECTOR[theme]);
  const light = declarations(THEME_SELECTOR.light);
  let value = own.get(name) ?? light.get(name);
  for (let hops = 0; value && value.startsWith('var(') && hops < 4; hops++) {
    const next = value.slice(4, -1);
    value = own.get(next) ?? light.get(next);
  }
  if (!value || !/^#[0-9a-fA-F]{6}$/.test(value)) {
    throw new Error(`${name} is not a hex colour in the ${theme} theme: ${value}`);
  }
  return hex(value);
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
  const pct = (name: string) =>
    Number(blocks[theme].match(new RegExp(`${name}: (\\d+)%`))![1]) / 100;
  return {
    bg: colour(theme, '--cn-bg'),
    surface: colour(theme, '--cn-surface'),
    // The light card is the surface itself (`--cn-surface-card: var(--cn-surface)`), the dark one its own step.
    card: colour(theme, '--cn-surface-card'),
    main: colour(theme, '--text-main'),
    muted: colour(theme, '--text-muted'),
    // A link, a counter, a mention: the accent as TEXT.
    accent: colour(theme, '--accent-text'),
    surfacePct: pct('--backdrop-surface-pct'),
    patternPct: pct('--backdrop-pattern-pct'),
    pct,
  };
}

/** The glass fill's strength in a theme: `--glass-chrome-bg: color-mix(... NN% ...)`, the dark block overriding the light. */
function glassFillPct(theme: 'light' | 'dark'): number {
  const value =
    declarations(THEME_SELECTOR[theme]).get('--glass-chrome-bg') ??
    declarations(THEME_SELECTOR.light).get('--glass-chrome-bg');
  return Number(value!.match(/(\d+)%/)![1]) / 100;
}

/** The glass blur's `saturate(NNN%)` factor, from `--glass-chrome-blur` (one declaration for both themes). */
function glassSaturation(): number {
  const value = declarations(THEME_SELECTOR.light).get('--glass-chrome-blur');
  return Number(value!.match(/saturate\((\d+)%\)/)![1]) / 100;
}

/** CSS `saturate(s)` on a colour (the filter matrix of the spec), clamped: the backdrop the glass shows is boosted. */
function saturate([r, g, b]: Rgb, s: number): Rgb {
  const m: Rgb[] = [
    [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s],
    [0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s],
    [0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s],
  ];
  return m.map((row) => Math.min(1, Math.max(0, row[0] * r + row[1] * g + row[2] * b))) as Rgb;
}

/** The lowest glass-top-bar ratio the page quotes (wiki and PR); a drop below it fails here, not only below 4.5. */
const GLASS_BAR_FLOOR = 5.3;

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

    // The glass top bar (`.glass-surface` + `--glass-chrome-bg`, over the backdrop that now starts under
    // the status bar): the translucent fill over the worst PHONE ground (the backdrop boosted by the glass's own saturate), for what the header draws.
    const glassPct = glassFillPct(theme);
    // The header is phone-only and a phone draws the tint alone (no stroke), so: two blob peaks, no pattern.
    const glassOver = over(saturate(ground, glassSaturation()), t.surface, glassPct);

    const cases = {
      'main (icons, brand) on the glass top bar': ratio(t.main, glassOver),
      'muted (icons) on the glass top bar': ratio(t.muted, glassOver),
      'muted on bare ground under two blobs': ratio(t.muted, ground),
      'main on bare ground under two blobs': ratio(t.main, ground),
      'muted on a translucent card over blobs and stroke': ratio(t.muted, cardOver(t.surface)),
      'main on a translucent card over blobs and stroke': ratio(t.main, cardOver(t.surface)),
      'muted on a translucent feed card over blobs and stroke': ratio(t.muted, cardOver(t.card)),
      'accent text (a link) on bare ground under two blobs': ratio(t.accent, ground),
      'accent text (a link) on a translucent card over blobs and stroke': ratio(
        t.accent,
        cardOver(t.surface)
      ),
    };
    for (const name of [
      'main (icons, brand) on the glass top bar',
      'muted (icons) on the glass top bar',
    ]) {
      expect(
        cases[name as keyof typeof cases],
        `${theme} ${section}: ${name}`
      ).toBeGreaterThanOrEqual(GLASS_BAR_FLOOR);
    }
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
  expect(measured.length).toBe(2 * BACKDROP_SECTIONS.length * 9);
});
