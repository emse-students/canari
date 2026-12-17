// @vitest-environment happy-dom
/**
 * The master-detail shell: ONE of the two shows on a phone (the route decides which), both from
 * `lg` up, and the detail takes the shared reading measure, never a width of its own.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createRawSnippet, flushSync, mount, tick, unmount } from 'svelte';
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
    props: { master, detail, detailOpen, detailKey: 'k' },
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

  it('gives the detail the reading measure, and the master is not a second landmark', () => {
    const { masterPane, detailPane } = open(true);
    expect(detailPane.className).toContain(PAGE_WIDTHS.reading);
    expect(masterPane.getAttribute('aria-label')).toBeNull();
    expect(masterPane.tagName).toBe('DIV');
  });
});

describe('MasterDetail focus', () => {
  const withHeading = createRawSnippet(() => ({
    render: () => '<h1 data-testid="title">Open</h1>',
  }));

  it('moves focus to the detail heading when the open detail changes, never on the first render', async () => {
    const props = $state({ master, detail: withHeading, detailOpen: true, detailKey: 'a' });
    const target = document.createElement('div');
    document.body.append(target);
    const c = mount(MasterDetail, { target, props });
    mounted.push(() => unmount(c));
    flushSync();
    await tick();
    const heading = document.querySelector('[data-testid="title"]') as HTMLElement;
    expect(document.activeElement).not.toBe(heading);

    props.detailKey = 'b';
    flushSync();
    await tick();
    await tick();
    expect(document.activeElement).toBe(heading);
  });

  it('leaves focus alone when the change closes the detail', async () => {
    const props = $state({ master, detail: withHeading, detailOpen: true, detailKey: 'a' });
    const target = document.createElement('div');
    document.body.append(target);
    const c = mount(MasterDetail, { target, props });
    mounted.push(() => unmount(c));
    flushSync();
    props.detailOpen = false;
    props.detailKey = 'hub';
    flushSync();
    await tick();
    await tick();
    expect(document.activeElement).toBe(document.body);
  });
});
