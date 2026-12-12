import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The quiet form (`Input quiet`, the mail composer's lines) has no box: its placeholder and the
 * hairline under it are all a field has. WCAG 1.4.3 asks 4.5:1 of text and 1.4.11 asks 3:1 of a
 * boundary that is the only affordance. The ratios are computed from the REAL tokens of `app.css`
 * in both themes, so a token change that breaks them fails here, not on a phone.
 */
const css = readFileSync(resolve(__dirname, '../../../app.css'), 'utf8');
const darkAt = css.indexOf(":root[data-theme='dark'] {");

type Rgb = [number, number, number];

/** The first value of `--name` at or after `from` (a hex or an `rgba()` over black or white). */
function token(name: string, from: number): { rgb: Rgb; alpha: number } {
  const re = new RegExp(String.raw`--${name}:\s*(#[0-9a-fA-F]{6}|rgba\([^)]*\))`);
  const hit = re.exec(css.slice(from));
  if (!hit) throw new Error(`token --${name} not found`);
  const v = hit[1];
  if (v.startsWith('#')) {
    const n = parseInt(v.slice(1), 16);
    return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], alpha: 1 };
  }
  const [r, g, b, a] = v.slice(5, -1).split(',').map(Number);
  return { rgb: [r, g, b], alpha: a };
}

const channel = (v: number) => {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: Rgb) =>
  0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const over = (fg: Rgb, alpha: number, bg: Rgb): Rgb =>
  fg.map((v, i) => Math.round(v * alpha + bg[i] * (1 - alpha))) as Rgb;
function ratio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe.each([
  ['light', 0],
  ['dark', darkAt],
])('the quiet mail field in %s', (_theme, from) => {
  const surface = token('cn-surface', from).rgb;

  it('the placeholder is 4.5:1 on the surface (the muted text colour, no alpha)', () => {
    expect(ratio(token('text-muted', from).rgb, surface)).toBeGreaterThanOrEqual(4.5);
  });

  it('the hairline of a field is 3:1 on the surface', () => {
    const edge = token('cn-border-field', from);
    expect(ratio(over(edge.rgb, edge.alpha, surface), surface)).toBeGreaterThanOrEqual(3);
  });

  it('the generic hairline stays a divider: the old value was below 3:1, which is why a field has its own', () => {
    const edge = token('cn-border', from);
    expect(ratio(over(edge.rgb, edge.alpha, surface), surface)).toBeLessThan(3);
  });
});

it('the quiet control draws its placeholder with the muted token alone (no alpha, which measured 2.5:1 light and 3.9:1 dark)', () => {
  const src = readFileSync(resolve(__dirname, 'controlClasses.ts'), 'utf8');
  expect(src).toMatch(/placeholder:text-text-muted w-full/);
  const quiet = src.slice(src.indexOf('const QUIET =')).split(';')[0];
  expect(quiet).not.toMatch(/placeholder:text-text-muted\//);
});
