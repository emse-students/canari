// @vitest-environment happy-dom
/**
 * THE OPENINGS THAT MOUNT MANY PUBLIC IMAGES, counted the way the host in front of Canari counts: the
 * distinct non-static last path segments asked for. Each opening mounts far more tiles than a screen
 * holds; only the tiles near the screen may ask. The ceiling is {@link SCREEN_OF_IMAGES_CEILING} (three people may open the same
 * screen behind one address and stay under the ~100 the host tolerates).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { distinctDynamicSegments, SCREEN_OF_IMAGES_CEILING } from '$lib/utils/crawlBudget';

const logoAsks: string[] = [];
vi.mock('$lib/utils/associationLogoCache', () => ({
  resolveAssociationLogoDisplayUrl: (url: string) => {
    logoAsks.push(url);
    return Promise.resolve(url);
  },
  releaseAssociationLogoDisplayUrl: () => {},
  isAssociationLogoHeld: () => false,
}));
vi.mock('$lib/associations/api', () => ({ associationLogoSrc: (u?: string) => u ?? null }));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => 'me' }));

import AssociationAvatar from './AssociationAvatar.svelte';
import GroupAvatar from './GroupAvatar.svelte';
import { syncGroupImageRefs } from '$lib/utils/chat/groupImageRefs.svelte';
import OrganiserFaces from '../calendar/OrganiserFaces.svelte';

/** The tiles in the first screen (and 400 px beyond): the only ones a real observer reports near. */
const NEAR_TILES = 15;
const observed: Array<{ node: Element; cb: (e: unknown[]) => void }> = [];
class FakeObserver {
  constructor(private cb: (e: unknown[]) => void) {}
  observe(node: Element) {
    observed.push({ node, cb: this.cb });
  }
  disconnect() {}
  unobserve() {}
  takeRecords() {
    return [];
  }
}

const handles: Array<ReturnType<typeof mount>> = [];
function tiles(
  count: number,
  render: (target: HTMLElement, i: number) => ReturnType<typeof mount>
) {
  for (let i = 0; i < count; i++) {
    const target = document.createElement('div');
    target.dataset.tile = String(i);
    document.body.appendChild(target);
    handles.push(render(target, i));
  }
}
async function scrollFirstScreenIntoRange() {
  // Actions attach in the effect phase: let every tile mount before any is reported near.
  flushSync();
  await tick();
  expect(observed.length).toBeGreaterThan(0);
  for (const o of observed) {
    const tile = Number((o.node.closest('[data-tile]') as HTMLElement).dataset.tile);
    if (tile < NEAR_TILES) o.cb([{ isIntersecting: true }]);
  }
  flushSync();
  await tick();
  await tick();
}

beforeEach(() => {
  // The rows were read into the key registry: a picture without a key is a public one.
  syncGroupImageRefs([]);
});

afterEach(() => {
  while (handles.length) unmount(handles.pop()!);
  document.body.innerHTML = '';
  observed.length = 0;
  logoAsks.length = 0;
  vi.unstubAllGlobals();
});

describe('openings that mount many public images', () => {
  it('the directory (200 associations) asks only for the first screen of logos', async () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    tiles(200, (target, i) =>
      mount(AssociationAvatar, {
        target,
        props: { id: `a${i}`, name: `A${i}`, logoUrl: `/api/media/public/logo-${i}` },
      })
    );
    await scrollFirstScreenIntoRange();
    const asked = distinctDynamicSegments(logoAsks.map((url) => ({ url })));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.length).toBeLessThanOrEqual(SCREEN_OF_IMAGES_CEILING);
  });

  it('the conversation list (170 group images) asks only for the first screen', async () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    tiles(170, (target, i) =>
      mount(GroupAvatar, {
        target,
        props: { id: `g${i}`, name: `G${i}`, imageMediaId: `img-${i}` },
      })
    );
    await scrollFirstScreenIntoRange();
    const srcs = [...document.querySelectorAll('img')].map((img) => ({ url: img.src }));
    expect(srcs.length).toBeGreaterThan(0);
    expect(distinctDynamicSegments(srcs).length).toBeLessThanOrEqual(SCREEN_OF_IMAGES_CEILING);
  });

  it('the agenda (60 events, one organiser each - the common case) asks only for the first screen of faces', async () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    tiles(60, (target, i) =>
      mount(OrganiserFaces, {
        target,
        props: {
          owners: [0].map((k) => ({
            associationId: `a${i}-${k}`,
            name: `A${i}-${k}`,
            slug: `a${i}-${k}`,
            color: null,
            logoUrl: `/api/media/public/logo-${i}-${k}`,
          })) as never,
        },
      })
    );
    await scrollFirstScreenIntoRange();
    const asked = distinctDynamicSegments(logoAsks.map((url) => ({ url })));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.length).toBeLessThanOrEqual(SCREEN_OF_IMAGES_CEILING);
  });
});
