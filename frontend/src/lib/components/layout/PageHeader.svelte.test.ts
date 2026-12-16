// @vitest-environment happy-dom
/**
 * The ONE back pattern: a single arrow at the left of the title, no text, an accessible name, and a
 * link (`data-back-link`) so `backToOrigin.ts` can turn it into a history step. A top-level page has
 * none.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import PageHeader from './PageHeader.svelte';

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function open(props: Record<string, unknown>) {
  const target = document.createElement('div');
  document.body.append(target);
  const c = mount(PageHeader, { target, props: { title: 'Securite', ...props } });
  flushSync();
  mounted.push(() => unmount(c));
  return target;
}

describe('PageHeader back arrow', () => {
  it('draws no arrow on a top-level page', () => {
    const root = open({});
    expect(root.querySelector('[data-page-back]')).toBeNull();
    expect(root.querySelector('h1')?.textContent).toBe('Securite');
  });

  it('draws one icon-only arrow to the explicit parent, named for assistive technology', () => {
    const root = open({ backHref: '/settings', backLabel: 'Retour aux parametres' });
    const arrows = root.querySelectorAll('[data-page-back]');
    expect(arrows).toHaveLength(1);
    const arrow = arrows[0] as HTMLAnchorElement;
    expect(arrow.getAttribute('href')).toBe('/settings');
    expect(arrow.getAttribute('aria-label')).toBe('Retour aux parametres');
    expect(arrow.hasAttribute('data-back-link')).toBe(true);
    // No text: the label is for assistive technology only.
    expect(arrow.textContent?.trim()).toBe('');
    expect(arrow.querySelector('svg')).not.toBeNull();
  });

  it('puts the arrow before the title, on the same row', () => {
    const root = open({ backHref: '/settings' });
    const arrow = root.querySelector('[data-page-back]')!;
    const title = root.querySelector('h1')!;
    // The arrow sits in a `display: contents` wrapper, so its row is the wrapper's parent.
    expect(arrow.parentElement!.parentElement).toBe(title.parentElement!.parentElement);
    expect(arrow.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('uses the previous crumb of a path and draws no path text', () => {
    const root = open({
      crumbs: [
        { label: 'Parametres', href: '/settings' },
        { label: 'Securite', href: '/settings/security' },
      ],
    });
    expect(root.querySelector('[data-page-back]')?.getAttribute('href')).toBe('/settings');
    expect(root.querySelector('[data-breadcrumb]')).toBeNull();
  });
});
