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

  it('is a button, not a link, for a step back inside one surface (no href)', () => {
    const target = document.createElement('div');
    document.body.append(target);
    let steps = 0;
    const c = mount(BackArrow, {
      target,
      props: { label: 'Retour', onclick: () => (steps += 1) },
    });
    flushSync();
    mounted.push(() => unmount(c));
    expect(target.querySelector('a')).toBeNull();
    const b = target.querySelector<HTMLButtonElement>('button[data-step-back]')!;
    expect(b.getAttribute('aria-label')).toBe('Retour');
    expect(b.querySelector('svg')).not.toBeNull();
    b.click();
    expect(steps).toBe(1);
  });

  it('honours variant="bare" on a link too: no ghost classes, title and stroke pass through', () => {
    const target = document.createElement('div');
    document.body.append(target);
    const c = mount(BackArrow, {
      target,
      props: { href: '/games', label: 'Jeux', variant: 'bare', title: 'Jeux', strokeWidth: 2.5 },
    });
    flushSync();
    mounted.push(() => unmount(c));
    const a = target.querySelector('a[data-back-link]')!;
    expect(a.className).not.toContain('ui-control');
    expect(a.className).not.toContain('bg-transparent');
    expect(a.getAttribute('title')).toBe('Jeux');
    expect(a.querySelector('svg')?.getAttribute('stroke-width')).toBe('2.5');
  });
});
