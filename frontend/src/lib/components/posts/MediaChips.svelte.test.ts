// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { mount, unmount } from 'svelte';
import MediaCaptionChip from './MediaCaptionChip.svelte';
import MediaTrimChip from './MediaTrimChip.svelte';

/**
 * The caption and trim chips share a composer thumbnail that is only ~110 px wide, so side by side
 * on the bottom edge they overlapped by ~70 px (read on dev, 2026-12-22). happy-dom has no layout, so
 * the contract is pinned on the classes: same left anchor, two different bottom offsets (the trim
 * chip sits ABOVE the caption chip), and neither on the right edge where the remove button lives.
 */
let mounted: Record<string, unknown>[] = [];
afterEach(() => {
  for (const c of mounted) void unmount(c);
  mounted = [];
  document.body.innerHTML = '';
});

const classes = (el: Element | null) => (el?.getAttribute('class') ?? '').split(/\s+/);

describe('composer thumbnail chips', () => {
  it('stacks the trim chip above the caption chip, never side by side', () => {
    mounted.push(
      mount(MediaCaptionChip, {
        target: document.body,
        props: { hasCaption: false, active: false, onclick: () => {} },
      }),
      mount(MediaTrimChip, {
        target: document.body,
        props: { trimmed: false, onclick: () => {} },
      })
    );
    const caption = classes(document.querySelector('button:not([data-trim-chip])'));
    const trim = classes(document.querySelector('[data-trim-chip]'));

    expect(caption).toContain('left-1');
    expect(trim).toContain('left-1');
    expect(caption).toContain('bottom-1');
    expect(trim).toContain('bottom-8');
    expect(trim).not.toContain('right-1');
    expect(caption).not.toContain('right-1');
  });
});
