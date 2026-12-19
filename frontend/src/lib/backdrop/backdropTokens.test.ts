import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BACKDROP_SECTIONS } from './backdropSection';
import { DESKTOP_MIN_Y, PHONE_MIN_Y, motifsOf } from './backdropMotifs';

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

  it('has ten distinct tints in each theme', () => {
    for (const block of [light, dark]) {
      const tints = BACKDROP_SECTIONS.map(
        (s) => block.match(new RegExp(`--backdrop-${s}-tint: (#[0-9a-f]{6});`))![1]
      );
      expect(new Set(tints).size).toBe(BACKDROP_SECTIONS.length);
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

describe('what stays opaque on a translucent page', () => {
  it('keeps navigation, sticky chrome, dialogs, menus and fields on the solid surface', () => {
    const start = rules.indexOf("[data-backdrop-surfaces='translucent']\n  :is(");
    const rule = rules.slice(start, rules.indexOf('}', start));
    for (const piece of [
      "[role='dialog']",
      "[role='menu']",
      "[role='listbox']",
      'input',
      'header',
      'nav',
      '.sticky',
      '.fixed',
      '.app-nav-rail',
    ]) {
      expect(rule, piece).toContain(piece);
    }
    expect(rule).toContain('--cn-surface: var(--cn-surface-solid);');
  });

  it('never paints TEXT with the translucent surface token', () => {
    const root = join(__dirname, '../../..');
    for (const file of [
      'src/lib/components/pricing/PriceCellsEditor.svelte',
      'src/lib/components/bookings/organiser/UpcomingBookings.svelte',
      'src/lib/components/games/MinesweeperMiniGrid.svelte',
      'src/lib/components/games/TutorialPath.svelte',
    ]) {
      const source = readFileSync(join(root, file), 'utf8');
      expect(source, file).not.toMatch(/text-cn-surface|color: var\(--cn-surface\)/);
      expect(source, file).toContain('--cn-surface-solid');
    }
    expect(css).not.toMatch(/^\s+color: var\(--cn-surface\);/m);
  });

  it('keeps the replay page on the solid surface', () => {
    const source = readFileSync(
      join(__dirname, '../components/games/MinesweeperReplay.svelte'),
      'utf8'
    );
    expect(source).toContain('bg-(--cn-surface-solid)');
  });
});

describe('the desktop motifs keep out of the header band', () => {
  it.each(BACKDROP_SECTIONS)(
    '%s draws none above the body (title, subtitle, toolbar)',
    (section) => {
      for (const motif of motifsOf(section)) {
        expect(motif.desktop.y).toBeGreaterThanOrEqual(DESKTOP_MIN_Y);
      }
    }
  );
});

describe('the phone motifs keep out of the title band', () => {
  it.each(BACKDROP_SECTIONS)('%s draws none behind the page heading', (section) => {
    // The first three motifs are the only ones drawn on a phone (the rest are hidden by `app.css`).
    for (const motif of motifsOf(section).slice(0, 3)) {
      expect(motif.phone.y).toBeGreaterThanOrEqual(PHONE_MIN_Y);
    }
  });

  it('hides the fourth and fifth motif on a phone', () => {
    expect(rules).toContain('.section-backdrop-motif:nth-of-type(n + 4) {\n    display: none;');
  });
});
