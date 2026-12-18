import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BACKDROP_SECTIONS } from './backdropSection';
import { motifsOf } from './backdropMotifs';

const css = readFileSync(join(__dirname, '../../app.css'), 'utf8');
const rules = css.slice(css.indexOf('DECORATED SECTION BACKDROPS'));
const light = rules.slice(rules.indexOf(':root {'), rules.indexOf(":root[data-theme='dark'] {"));
const dark = rules.slice(
  rules.indexOf(":root[data-theme='dark'] {"),
  rules.indexOf('.section-backdrop {')
);

describe('the per-section tints', () => {
  it.each(BACKDROP_SECTIONS)('%s has a tint, an ink and a strength in both themes', (section) => {
    for (const block of [light, dark]) {
      expect(block).toMatch(new RegExp(`--backdrop-${section}-tint: #[0-9a-f]{6};`));
      expect(block).toMatch(new RegExp(`--backdrop-${section}-ink: #[0-9a-f]{6};`));
      expect(block).toMatch(new RegExp(`--backdrop-${section}-blob: \\d+%;`));
    }
  });

  it.each(BACKDROP_SECTIONS)('%s reads its own tint through its data-section rule', (section) => {
    expect(rules).toContain(`.section-backdrop[data-section='${section}'] {`);
    const rule = rules.slice(rules.indexOf(`.section-backdrop[data-section='${section}'] {`));
    expect(rule.slice(0, rule.indexOf('}'))).toContain(
      `--bd-tint: var(--backdrop-${section}-tint);`
    );
  });

  it('gives every section five distinct patterns', () => {
    for (const section of BACKDROP_SECTIONS) {
      const names = motifsOf(section).map((m) => m.name);
      expect(names).toHaveLength(5);
      expect(new Set(names).size).toBe(5);
    }
  });

  it('has nine distinct tints in each theme', () => {
    for (const block of [light, dark]) {
      const tints = BACKDROP_SECTIONS.map(
        (s) => block.match(new RegExp(`--backdrop-${s}-tint: (#[0-9a-f]{6});`))![1]
      );
      expect(new Set(tints).size).toBe(9);
    }
  });

  it('retouches the dark Agenda away from the brown of the trial', () => {
    expect(dark).toContain('--backdrop-agenda-tint: #ff5f78;');
  });

  it('sets translucency to 84 % in light and 80 % in dark', () => {
    expect(light).toContain('--backdrop-surface-pct: 84%;');
    expect(dark).toContain('--backdrop-surface-pct: 80%;');
  });
});
