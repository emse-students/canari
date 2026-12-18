import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * EVERY TEXT ON THE PLAYER'S FULL-WINDOW SURFACES PASSES WCAG AA (4.5:1), in both themes (reviewer,
 * 2026-12-17: white on the answer green was 2.4:1, on the answer red 3.2:1). The reveal screens use
 * their own darker surfaces (`--cq-win-surface`, `--cq-lose-surface`); the party gradient is light in
 * both themes so its text is the fixed dark ink. Ratios are computed from the REAL tokens of `app.css`.
 */
const css = readFileSync(resolve(import.meta.dirname, '../../app.css'), 'utf8');
type Rgb = [number, number, number];

function hexOf(name: string): Rgb {
  const hit = new RegExp(String.raw`--${name}:\s*(#[0-9a-fA-F]{6})`).exec(css);
  if (!hit) throw new Error(`token --${name} not found`);
  const n = parseInt(hit[1].slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const channel = (v: number) => {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: Rgb) =>
  0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const over = (fg: Rgb, alpha: number, bg: Rgb): Rgb =>
  fg.map((v, i) => Math.round(v * alpha + bg[i] * (1 - alpha))) as Rgb;
const ratio = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const WHITE: Rgb = [255, 255, 255]; // --cq-white: #fff
const INK = hexOf('cq-on-accent');

describe('the text on the player surfaces', () => {
  it.each(['cq-win-surface', 'cq-lose-surface'])(
    'white text, at full and at the hint opacity, passes AA on %s',
    (surface) => {
      const bg = hexOf(surface);
      expect(ratio(WHITE, bg)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(over(WHITE, 0.85, bg), bg)).toBeGreaterThanOrEqual(4.5);
      // The chip behind "Serie de 3" is a 24 % black wash over the surface.
      const chip = over([0, 0, 0], 0.24, bg);
      expect(ratio(WHITE, chip)).toBeGreaterThanOrEqual(4.5);
    }
  );

  it('the dark ink passes AA on both ends of the party gradient, whatever the theme', () => {
    for (const end of ['cq-party-1', 'cq-party-2']) {
      const bg = hexOf(end);
      expect(ratio(INK, bg)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(over(INK, 0.8, bg), bg)).toBeGreaterThanOrEqual(4.5);
    }
    // The party colours are not overridden for the dark theme: the ink must not follow the theme's.
    const dark = css.slice(css.indexOf(":root[data-theme='dark'] {\n  --cq-desk"));
    expect(dark).not.toMatch(/--cq-party-1/);
  });

  it('the stage uses those tokens', () => {
    const stage = readFileSync(
      resolve(import.meta.dirname, '../components/canaquiz/game/PlayStage.svelte'),
      'utf8'
    );
    expect(stage).toContain('var(--cq-win-surface)');
    expect(stage).toContain('var(--cq-lose-surface)');
    expect(stage).toContain('--stage-ink: var(--cq-on-accent)');
  });
});
