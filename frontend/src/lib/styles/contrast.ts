/**
 * WCAG contrast read from `app.css` itself, for the tests that hold the design tokens to AA
 * (`accentTokens.test.ts`, `darkContrast.test.ts`). Test-only: no runtime code reads its own CSS.
 */
import { readSource } from '../../test/sourceTree';

const css = readSource('src/app.css');

/** `#rrggbb` of `--name` in the light block (the first `:root` that holds the palette) or the dark one. */
export function themeToken(name: string, dark: boolean): string {
  const start = dark
    ? css.indexOf(":root[data-theme='dark'] {")
    : css.indexOf('--cn-dark: #050505;');
  const end = css.indexOf('\n}', start);
  const block = css.slice(start, end);
  const m = block.match(new RegExp(String.raw`(?<![\w-])--${name}:\s*(#[0-9a-fA-F]{6})`));
  if (!m) throw new Error(`--${name} not found in the ${dark ? 'dark' : 'light'} block`);
  return m[1];
}

/** The `rgba(r, g, b, a)` of `--name` as a colour and an alpha, from the same blocks. */
export function themeRgba(name: string, dark: boolean): { hex: string; alpha: number } {
  const start = dark
    ? css.indexOf(":root[data-theme='dark'] {")
    : css.indexOf('--cn-dark: #050505;');
  const block = css.slice(start, css.indexOf('\n}', start));
  const m = block.match(
    new RegExp(String.raw`(?<![\w-])--${name}:\s*rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)`)
  );
  if (!m) throw new Error(`--${name} is not an rgba() in the ${dark ? 'dark' : 'light'} block`);
  const hex = `#${[m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`;
  return { hex, alpha: Number(m[4]) };
}

/** Relative luminance of `#rrggbb`. */
export function luminance(hex: string): number {
  const c = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/** WCAG contrast ratio of two `#rrggbb` colours. */
export function ratio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** `fg` at `alpha` over `bg`, as `#rrggbb` (what `bg-accent/20` or `text-text-muted/60` paints). */
export function over(fg: string, bg: string, alpha: number): string {
  const ch = (i: number) =>
    Math.round(
      parseInt(fg.slice(i, i + 2), 16) * alpha + parseInt(bg.slice(i, i + 2), 16) * (1 - alpha)
    );
  return `#${[1, 3, 5].map((i) => ch(i).toString(16).padStart(2, '0')).join('')}`;
}
