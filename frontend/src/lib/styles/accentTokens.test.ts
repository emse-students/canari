/**
 * ONE ACCENT, AND IT DOES ONE JOB PER TOKEN, OR THIS FAILS.
 *
 * Measured on 2026-11-09 (docs/wiki/frontend/design-reference.md, "One accent"): 637 `amber-*`
 * utilities lived next to 571 `cn-yellow` ones, and the two yellows drew the SAME jobs - the active
 * tab glyph was orange (`#e17100`), the feed pill amber, the follow chip brand yellow. The owner
 * took option B (one accent for the chrome) and rule C (a link or a counter uses the text token).
 * Nothing would have reported a new `text-amber-600`: it compiles, lints and renders. This is the
 * instrument aimed at it.
 *
 * THREE CLAIMS.
 * 1. The Tailwind amber SCALE (`amber-50` ... `amber-950`) appears nowhere in shipped code. Amber's
 *    only legitimate job is the WARNING colour, spelt `amber-warn` (a token that flips with the
 *    theme), which this pattern does not match. A justified exception goes in `ALLOWED_RAW_AMBER`,
 *    BY FILE AND BY COUNT, with its reason - and an entry whose usage has gone fails too, so the
 *    list cannot go stale.
 * 2. `cn-yellow` is no longer a UTILITY (`text-cn-yellow`, `border-cn-yellow`...): the fill is
 *    `accent`, the text is `accent-text`, the glyph is `accent-icon`. The CSS variable stays as an
 *    alias of `--accent`, so there is one value, not two.
 * 3. Every pairing keeps WCAG AA, RECOMPUTED from `app.css` so a token cannot drift under the
 *    ratios the wiki quotes: text 4.5:1, glyph and border 3:1, ink on the fill 4.5:1.
 */
import { describe, it, expect } from 'vitest';
import { withoutAnyComments } from './markupSources';
import { shippedSources } from './markupTree';
import { readSource, relativeTo } from '../../test/sourceTree';
import { over, ratio, themeToken } from './contrast';

const src = 'src';
const css = readSource(`${src}/app.css`);

/** Raw amber-scale usages that are justified, by file and exact count. None today. */
const ALLOWED_RAW_AMBER: Record<string, { count: number; why: string }> = {};

const RAW_AMBER = /(?<![\w-])amber-(?:50|100|200|300|400|500|600|700|800|900|950)(?![\w-])/g;
const CN_YELLOW_UTILITY =
  /(?<![\w-])(?:[a-z0-9-]+:)*(?:text|bg|border|ring|from|to|via|fill|stroke|outline|decoration|divide|shadow)(?:-[trblxyse])?-cn-yellow(?:-hover)?(?![\w-])/g;

/** Every shipped source, comment-free, taken from the run's snapshot and stripped ONCE for the sweeps below. */
let sources: { file: string; body: string }[] | null = null;
function commentFreeSources(): { file: string; body: string }[] {
  sources ??= shippedSources(src).map(({ path, text }) => ({
    file: relativeTo(path, src),
    body: withoutAnyComments(text),
  }));
  return sources;
}

function count(re: RegExp): Record<string, number> {
  const found: Record<string, number> = {};
  for (const { file, body } of commentFreeSources()) {
    const n = body.match(re)?.length ?? 0;
    if (n > 0) found[file] = n;
  }
  return found;
}

describe('the amber scale is not an accent', () => {
  it('reads the tree it thinks it does: the shipped code and the nav are in the scan', () => {
    const files = commentFreeSources().map(({ file }) => file);
    expect(files.length).toBeGreaterThan(1000);
    expect(files).toContain('lib/components/navigation/BottomNav.svelte');
    expect(files.some((f) => f.includes('/paraglide/') || f.endsWith('.test.ts'))).toBe(false);
  });

  it('appears only where ALLOWED_RAW_AMBER says, by count', () => {
    const found = count(RAW_AMBER);
    const expected = Object.fromEntries(
      Object.entries(ALLOWED_RAW_AMBER).map(([f, e]) => [f, e.count])
    );
    expect(found).toEqual(expected);
    for (const entry of Object.values(ALLOWED_RAW_AMBER))
      expect(entry.why.length).toBeGreaterThan(20);
  });

  it('cn-yellow is not a utility any more', () => {
    expect(count(CN_YELLOW_UTILITY)).toEqual({});
  });
});

const token = themeToken;

describe('the active place is an ink glyph on the accent pill', () => {
  it('the bottom nav paints the active icon box with accent and on-accent', () => {
    const nav = readSource(`${src}/lib/components/navigation/BottomNav.svelte`);
    expect(nav).toMatch(/rounded-full[^"]*\{isActive\s*\?\s*'bg-accent text-on-accent'/);
    expect(nav).toContain('motion-safe:transition-');
  });
});

describe('every accent pairing keeps WCAG AA', () => {
  for (const dark of [false, true]) {
    const theme = dark ? 'dark' : 'light';
    const surfaces = dark
      ? ['#000000', '#121212', '#242424']
      : ['#ffffff', token('cn-bg', false), token('cn-surface-alt', false)];
    const accent = token('accent', dark);
    const onAccent = token('on-accent', dark);
    const text = token('accent-text', dark);
    const icon = token('accent-icon', dark);

    it(`${theme}: ink on the fill is 4.5:1`, () => {
      expect(ratio(onAccent, accent)).toBeGreaterThanOrEqual(4.5);
    });
    it(`${theme}: accent-text is 4.5:1 on every surface and on its own 20% tint`, () => {
      for (const s of surfaces) {
        expect(ratio(text, s)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(text, over(accent, s, 0.2))).toBeGreaterThanOrEqual(4.5);
      }
    });
    it(`${theme}: accent-icon is 3:1 on every surface`, () => {
      for (const s of surfaces) expect(ratio(icon, s)).toBeGreaterThanOrEqual(3);
    });
  }

  for (const dark of [false, true]) {
    const theme = dark ? 'dark' : 'light';
    const surfaces = dark
      ? ['#000000', '#121212', '#242424']
      : ['#ffffff', token('cn-bg', false), token('cn-surface-alt', false)];
    const warn = token('amber-warn', dark);
    const warnText = token('amber-warn-text', dark);

    it(`${theme}: the warning is 3:1 as a glyph or border on every surface, its text token 4.5:1`, () => {
      for (const s of surfaces) {
        expect(ratio(warn, s)).toBeGreaterThanOrEqual(3);
        expect(ratio(warnText, s)).toBeGreaterThanOrEqual(4.5);
      }
    });
    it(`${theme}: amber-warn-text is 4.5:1 on its own 10/15/20% tints (the status pills and notes)`, () => {
      for (const s of surfaces)
        for (const alpha of [0.1, 0.15, 0.2])
          expect(ratio(warnText, over(warn, s, alpha)), `${s} at ${alpha}`).toBeGreaterThanOrEqual(
            4.5
          );
    });
  }

  it('cn-yellow is an alias of the accent, never a second value', () => {
    expect(css).toMatch(/--cn-yellow:\s*var\(--accent\)/);
    expect(css).not.toMatch(/--cn-yellow:\s*#/);
  });
});

describe('a solid accent fill carries the ink token', () => {
  /** A solid `bg-accent` (no opacity, no variant) and a fixed or theme-flipping text colour in ONE class string. */
  const SOLID = /(?<![\w:/-])bg-accent(?![\w/-])/;
  const WRONG_INK =
    /(?<![\w:-])text-(?:cn-ink|cn-dark|black|white|text-main|text-muted|accent-text|amber-warn(?:-text)?)(?![\w-])/;

  it('uses text-on-accent, never cn-dark / black / white / a theme text colour', () => {
    const offenders: string[] = [];
    for (const { file, body } of commentFreeSources()) {
      for (const piece of body.split(/["'`\n]/))
        if (SOLID.test(piece) && WRONG_INK.test(piece)) offenders.push(`${file}: ${piece.trim()}`);
    }
    expect(
      offenders,
      'a yellow fill carries `text-on-accent` (cn-dark flips with the theme)'
    ).toEqual([]);
  });
});
