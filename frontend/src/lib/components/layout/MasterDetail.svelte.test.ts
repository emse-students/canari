// @vitest-environment happy-dom
/**
 * The master-detail shell: ONE of the two shows on a phone (the route decides which), both from
 * `lg` up, and the detail takes the shared reading measure, never a width of its own.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import MasterDetail from './MasterDetail.svelte';
import { PAGE_WIDTHS } from './pageWidth';

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const master = createRawSnippet(() => ({ render: () => '<p data-testid="list">list</p>' }));
const detail = createRawSnippet(() => ({ render: () => '<p data-testid="open">open</p>' }));

function open(detailOpen: boolean) {
  const target = document.createElement('div');
  document.body.append(target);
  const c = mount(MasterDetail, {
    target,
    props: { master, detail, detailOpen, masterLabel: 'L' },
  });
  flushSync();
  mounted.push(() => unmount(c));
  return {
    masterPane: document.querySelector('[data-master]') as HTMLElement,
    detailPane: document.querySelector('[data-detail]') as HTMLElement,
  };
}

describe('MasterDetail', () => {
  it('shows the list alone on a phone while no detail is open, and both from lg', () => {
    const { masterPane, detailPane } = open(false);
    expect(masterPane.className).not.toContain('hidden');
    expect(detailPane.className).toContain('hidden lg:block');
  });

  it('shows the detail alone on a phone once one is open, the list stays from lg', () => {
    const { masterPane, detailPane } = open(true);
    expect(masterPane.className).toContain('hidden lg:block');
    expect(detailPane.className).not.toContain('hidden');
  });

  it('gives the detail the reading measure and names the list region', () => {
    const { masterPane, detailPane } = open(true);
    expect(detailPane.className).toContain(PAGE_WIDTHS.reading);
    expect(masterPane.getAttribute('aria-label')).toBe('L');
  });
});
