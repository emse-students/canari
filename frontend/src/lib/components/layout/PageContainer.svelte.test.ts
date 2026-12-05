// @vitest-environment happy-dom
/**
 * `fill` makes the page column as tall as the scroller (a flex column), so a page can dock a bar at its foot with
 * `mt-auto` even when its content is short (the minesweeper's lesson bar and path sheet, review of #4222). Without it the
 * column is content-sized, as every other page.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import PageContainer from './PageContainer.svelte';

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const body = createRawSnippet(() => ({ render: () => '<p data-testid="inside">x</p>' }));

function open(props: { fill?: boolean } = {}) {
  const target = document.createElement('div');
  document.body.append(target);
  const c = mount(PageContainer, { target, props: { ...props, children: body } });
  flushSync();
  mounted.push(() => unmount(c));
  const column = document.querySelector('[data-testid="inside"]')!.parentElement!;
  return { column, outer: column.parentElement!.parentElement! };
}

describe('PageContainer fill', () => {
  it('is off by default: a content-sized column', () => {
    const { column, outer } = open();
    expect(column.className).not.toContain('min-h-full');
    expect(column.className).not.toContain('flex-col');
    expect(outer.className).not.toContain('min-h-full');
  });

  it('turns the column into a full-height flex column, from the outside in', () => {
    const { column, outer } = open({ fill: true });
    expect(outer.className).toContain('min-h-full');
    expect(column.className).toContain('min-h-full');
    expect(column.className).toContain('flex');
    expect(column.className).toContain('flex-col');
    expect(column.contains(document.querySelector('[data-testid="inside"]'))).toBe(true);
  });
});
