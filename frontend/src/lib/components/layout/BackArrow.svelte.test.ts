// @vitest-environment happy-dom
/**
 * `BackArrow` is the one arrow both `PageHeader` and the search page place: an icon-only link
 * carrying `data-back-link`, named by its label, reachable through `host` for `backLinkTaken`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import BackArrow from './BackArrow.svelte';

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

describe('BackArrow', () => {
  it('is an icon-only link to the parent, named by its label', () => {
    const target = document.createElement('div');
    document.body.append(target);
    const c = mount(BackArrow, { target, props: { href: '/posts', label: 'Retour' } });
    flushSync();
    mounted.push(() => unmount(c));
    const a = target.querySelector('a[data-back-link]')!;
    expect(a.getAttribute('href')).toBe('/posts');
    expect(a.getAttribute('aria-label')).toBe('Retour');
    expect(a.textContent?.trim()).toBe('');
    expect(a.querySelector('svg')).not.toBeNull();
  });
});
