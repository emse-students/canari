// @vitest-environment happy-dom
/**
 * THE MONTH GRID FITS ANY COLUMN WIDTH (dev reading, 1.12.5-alpha.2, 1280px wide).
 *
 * It carried a `min-width` of seven cells and an `overflow-x-auto` wrapper, so a column narrower
 * than that cut the Sunday column off and drew a scrollbar. jsdom/happy-dom has no layout, so the
 * guard asserts the CSS contract: no pixel floor, no sideways scroll, seven `minmax(0, 1fr)` columns.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import MonthCalendarGridRich from './MonthCalendarGridRich.svelte';

const mounted: ReturnType<typeof mount>[] = [];

afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
});

function render(): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  mounted.push(
    mount(MonthCalendarGridRich, {
      target,
      props: { focusDate: new Date('2026-12-15T12:00:00.000Z'), events: [] },
    })
  );
  flushSync();
  return target;
}

describe('MonthCalendarGridRich - fits its column', () => {
  it('imposes no pixel floor and no sideways scroll', () => {
    const root = render();
    const outer = root.querySelector('[data-testid="month-grid-root"]') as HTMLElement;
    expect(outer).not.toBeNull();
    expect(outer.className).not.toContain('overflow-x-auto');
    expect(outer.innerHTML).not.toMatch(/min-width:\s*\d+px/);
  });

  it('draws seven shrinkable columns for the header and the days', () => {
    const root = render();
    const grids = [...root.querySelectorAll('.grid-cols-7')];
    expect(grids.length).toBe(2);
    // Tailwind's `grid-cols-7` is `repeat(7, minmax(0, 1fr))`: a bare `1fr` would not shrink.
    for (const g of grids) expect(g.className).not.toMatch(/grid-cols-\[[^\]]*\b1fr\)?\]/);
  });
});
