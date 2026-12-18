// @vitest-environment happy-dom
/**
 * A DIRECTORY OF 200 ASSOCIATIONS ASKS FOR THE LOGOS NEAR THE SCREEN ONLY.
 *
 * `/api/media/public/<id>` has no extension, so the host's crawl protection counts every logo as a
 * distinct dynamic address: /lists asked for ~103 of them in one second, off-screen ones included,
 * and the people behind one address were blocked. The avatar keeps its placeholder (same box) until
 * its tile comes near the screen, and a logo already held shows at once.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const resolved: string[] = [];
const held = new Set<string>();
vi.mock('$lib/utils/associationLogoCache', () => ({
  resolveAssociationLogoDisplayUrl: (url: string) => {
    resolved.push(url);
    return Promise.resolve(url);
  },
  releaseAssociationLogoDisplayUrl: () => {},
  isAssociationLogoHeld: (url: string) => held.has(url),
}));
vi.mock('$lib/associations/api', () => ({ associationLogoSrc: (u?: string) => u ?? null }));

import AssociationAvatar from './AssociationAvatar.svelte';

/** An IntersectionObserver the test drives by hand: only the nodes it is told about are near. */
const observers: Array<{ node: Element; cb: (e: unknown[]) => void }> = [];
class FakeObserver {
  constructor(private cb: (e: unknown[]) => void) {}
  observe(node: Element) {
    observers.push({ node, cb: this.cb });
  }
  disconnect() {}
  unobserve() {}
  takeRecords() {
    return [];
  }
}

function near(predicate: (node: Element) => boolean) {
  for (const o of observers) if (predicate(o.node)) o.cb([{ isIntersecting: true }]);
}

afterEach(() => {
  resolved.length = 0;
  held.clear();
  observers.length = 0;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('AssociationAvatar - the logo is asked for when its tile is near the screen', () => {
  it('requests 0 of 200 logos at mount, then only the ones that come near', async () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    const handles = Array.from({ length: 200 }, (_, i) => {
      const target = document.createElement('div');
      target.dataset.i = String(i);
      document.body.appendChild(target);
      return mount(AssociationAvatar, {
        target,
        props: { id: `a${i}`, name: `Asso ${i}`, logoUrl: `/api/media/public/logo-${i}` },
      });
    });
    flushSync();
    await tick();
    expect(resolved).toHaveLength(0);
    // The placeholder holds the place: no tile is an empty hole.
    expect(document.querySelectorAll('.avatar-placeholder')).toHaveLength(200);

    near((n) => {
      const i = Number((n.closest('[data-i]') as HTMLElement).dataset.i);
      return i < 12;
    });
    flushSync();
    await tick();

    expect(resolved).toHaveLength(12);
    expect(new Set(resolved).size).toBe(12);
    handles.forEach((h) => unmount(h));
  });

  it('shows a logo it already holds at once, near or not', async () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    held.add('/api/media/public/logo-held');
    const target = document.createElement('div');
    document.body.appendChild(target);
    const h = mount(AssociationAvatar, {
      target,
      props: { id: 'a', name: 'Asso', logoUrl: '/api/media/public/logo-held' },
    });
    flushSync();
    await tick();
    expect(resolved).toEqual(['/api/media/public/logo-held']);
    unmount(h);
  });
});
