import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MOTIF_PATHS } from './backdropMotifs';

const css = readFileSync(join(__dirname, '../../app.css'), 'utf8');
const rule = (selector: string): string => {
  const at = css.indexOf(`${selector} {`);
  expect(at, `${selector} rule exists`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf('}', at));
};
const read = (rel: string): string => readFileSync(join(__dirname, rel), 'utf8');

describe('translucent line art is faded ONCE, as a group', () => {
  const motif = rule('.section-backdrop-motif');

  it('the motif svg carries the opacity on its root', () => {
    expect(motif).toMatch(/^\s*opacity: var\(--backdrop-pattern-pct\);/m);
  });

  it('the stroke colour is opaque: no color-mix, no alpha, no transparent', () => {
    const stroke = motif.match(/^\s*stroke: ([^;]+);/m)?.[1] ?? '';
    expect(stroke).toBe('var(--bd-ink)');
    expect(css).not.toContain('--bd-ink-color');
  });

  it('no motif path or svg carries its own stroke-opacity or opacity', () => {
    const svelte = read('../components/layout/SectionBackdrop.svelte');
    expect(svelte).not.toMatch(/stroke-opacity|\sopacity=|fill-opacity/);
    expect(motif).not.toMatch(/stroke-opacity/);
    expect(rule('.section-backdrop')).not.toMatch(/stroke/);
  });

  it('the learning-path scenery fades on its svg root only, never per shape', () => {
    const svelte = read('../components/games/PathScenery.svelte');
    expect(svelte.match(/<svg[^>]*opacity-25/g)).toHaveLength(3);
    expect(svelte).not.toMatch(/<(polygon|circle|path)[^>]*\sopacity=/);
  });
});

describe('every motif is a well-formed set of strokes on the 24 grid', () => {
  it.each(Object.entries(MOTIF_PATHS))('%s', (_name, paths) => {
    expect(paths.length).toBeGreaterThan(0);
    for (const d of paths) {
      expect(d).toMatch(/^M-?[\d.]+[ ,]-?[\d.]+/);
      const nums = [...d.matchAll(/-?\d*\.?\d+/g)].map((m) => Number(m[0]));
      expect(nums.every(Number.isFinite)).toBe(true);
    }
  });

  it('the users glyph is two heads and two bodies, not a clipped circle', () => {
    expect(MOTIF_PATHS.users).toHaveLength(4);
    expect(MOTIF_PATHS.users[0]).toBe('M9 3a4 4 0 1 0 .01 0z');
  });
});
