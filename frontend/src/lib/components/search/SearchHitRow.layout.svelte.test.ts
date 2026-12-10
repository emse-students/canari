// @vitest-environment happy-dom
/**
 * A message hit's excerpt wraps onto several lines: the row must grow with it (never a fixed height,
 * which let the excerpt and the date spill over the next row) and the excerpt is clamped to ONE line (owner, 2026-12-10, like the plain conversation rows)
 * with the date on its own line under it, in the chat list's tile rows as in the compact ones.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { SearchHit } from '$lib/search/types';
import SearchHitRow from './SearchHitRow.svelte';
import IconStub from './IconStub.test-helper.svelte';

let cmp: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (cmp) unmount(cmp);
  cmp = null;
  document.body.innerHTML = '';
});

const hit: SearchHit = {
  key: 'm-1',
  title: 'Alice',
  snippet: { text: 'un long message '.repeat(20), ranges: [[3, 7]] },
  subtitle: '9 dec. 2026',
  open: () => {},
} as unknown as SearchHit;

describe('SearchHitRow layout', () => {
  for (const tile of [true, false]) {
    it(`grows with its content and clamps the excerpt (tile=${tile})`, () => {
      cmp = mount(SearchHitRow, {
        target: document.body,
        props: { hit, icon: IconStub as never, tile },
      });
      flushSync();
      const rowEl = document.querySelector('[data-search-hit]') as HTMLElement;
      expect(rowEl.className).not.toMatch(/(^|\s)h-\d/);
      const excerpt = document.querySelector('[data-search-snippet]') as HTMLElement;
      expect(excerpt.className).toContain('line-clamp-1');
      const date = excerpt.nextElementSibling as HTMLElement;
      expect(date.textContent).toBe('9 dec. 2026');
      expect(date.className).toContain('block');
      expect(date.className).toContain('mt-0.5');
    });
  }
});
