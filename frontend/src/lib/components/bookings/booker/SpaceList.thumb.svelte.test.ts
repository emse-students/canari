// @vitest-environment happy-dom
/**
 * THE POSTER AS A THUMBNAIL IN THE LIST (D45, WP-R3). Pinned: a space with a poster shows it as a
 * thumbnail and one without keeps a glyph in the same box; and a thumbnail is decrypted ONLY once it
 * is near the viewport - a list of twenty spaces must not decrypt twenty posters on arrival.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { ListedSpace } from '$lib/bookings/api';
import { m } from '$lib/paraglide/messages';

const download = vi.hoisted(() => vi.fn());
vi.mock('$lib/media', () => ({
  MediaService: class {
    downloadAndDecrypt = download;
  },
}));
vi.mock('$lib/utils/mediaBlobCache', () => ({ releaseDecryptedMediaBlobUrl: vi.fn() }));

const listAssociations = vi.hoisted(() => vi.fn());
vi.mock('$lib/associations/api', () => ({
  listAssociations,
  associationLogoSrc: (u?: string) => u,
}));

import SpaceList from './SpaceList.svelte';

/** Keeps each observer so a test can scroll one list row into range on its own. */
class FakeObserver {
  static all: FakeObserver[] = [];
  constructor(readonly callback: IntersectionObserverCallback) {
    FakeObserver.all.push(this);
  }
  node: Element | null = null;
  observe(node: Element) {
    this.node = node;
  }
  disconnect() {}
  enter() {
    this.callback(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver
    );
  }
}

/**
 * The poster thumbnails' observers only: the association avatar beside each row waits for the
 * screen too (its placeholder observes), and is not what these cases ask about.
 */
const posterObservers = () =>
  FakeObserver.all.filter((o) => !o.node?.classList.contains('avatar-placeholder'));

const poster = (id: string) => ({ mediaId: id, key: 'k', iv: 'i', mimeType: 'image/png' });
const space = (id: string, withPoster: boolean) =>
  ({
    id,
    name: `Espace ${id}`,
    description: null,
    associationId: null,
    associationName: 'BDA',
    timeZone: 'Europe/Paris',
    resourceCount: 1,
    poster: withPoster ? poster(`media-${id}`) : null,
  }) as unknown as ListedSpace;

const mounted: (() => void)[] = [];

async function open(spaces: ListedSpace[]) {
  const app = mount(SpaceList, { target: document.body, props: { spaces, label: 'Espaces' } });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
  await tick();
}

beforeEach(() => {
  FakeObserver.all = [];
  download.mockReset();
  listAssociations.mockReset();
  listAssociations.mockResolvedValue([]);
  download.mockResolvedValue('blob:thumb');
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SpaceList - the poster as a thumbnail', () => {
  it('decrypts nothing until a thumbnail is near the viewport, then only that one', async () => {
    await open([space('a', true), space('b', true), space('c', true)]);
    expect(download).not.toHaveBeenCalled();
    posterObservers()[1].enter();
    flushSync();
    await tick();
    expect(download).toHaveBeenCalledTimes(1);
    expect(download.mock.calls[0][0]).toMatchObject({ mediaId: 'media-b' });
  });

  it('draws the decrypted picture in the row once it has arrived', async () => {
    await open([space('a', true)]);
    posterObservers()[0].enter();
    flushSync();
    await tick();
    await tick();
    expect(document.querySelector('a[data-hub-row="a"] img')?.getAttribute('src')).toBe(
      'blob:thumb'
    );
  });

  it('keeps a glyph in the same box for a space with no poster, and fetches nothing', async () => {
    await open([space('a', false)]);
    expect(posterObservers()).toHaveLength(0);
    expect(download).not.toHaveBeenCalled();
    expect(document.querySelector('a[data-hub-row="a"] img')).toBeNull();
    expect(document.querySelector('a[data-hub-row="a"] svg')).not.toBeNull();
  });

  it('says nothing of columns for a one-column space, and counts them from two', async () => {
    await open([space('a', false), { ...space('b', false), resourceCount: 3 }]);
    const line = (id: string) => document.querySelector(`a[data-hub-row="${id}"]`)!.textContent;
    expect(line('a')).not.toMatch(/ressource|resource/i);
    expect(line('b')).toContain(m.bookings_row_resources({ count: 3 }));
  });

  it('is a real link to the space, named by its name', async () => {
    await open([space('a', true)]);
    const link = document.querySelector<HTMLAnchorElement>('a[data-hub-row="a"]')!;
    expect(link.getAttribute('href')).toBe('/bookings/spaces/a');
    expect(link.textContent).toContain('Espace a');
  });

  it('shows a search from four spaces and narrows by name or association', async () => {
    await open([
      space('a', false),
      { ...space('b', false), name: 'Studio', associationName: 'Radio' },
      space('c', false),
      space('d', false),
    ]);
    const input = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(input).not.toBeNull();
    input.value = 'radio';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    await tick();
    expect(document.querySelectorAll('a[data-hub-row]')).toHaveLength(1);
    expect(document.querySelector('a[data-hub-row="b"]')).not.toBeNull();
  });

  it('draws no search for a short list, and the entity is the header, not the subline', async () => {
    await open([space('a', false)]);
    expect(document.querySelector('input[type="search"]')).toBeNull();
    expect(document.querySelector('a[data-hub-row="a"]')!.textContent).not.toContain('BDA');
    expect(document.querySelector('[data-space-group] h3')!.textContent).toContain('BDA');
  });

  it('looks each section up in the association directory for its logo', async () => {
    await open([{ ...space('a', false), associationId: 'asso-1' }]);
    expect(listAssociations).toHaveBeenCalledTimes(1);
  });
});
