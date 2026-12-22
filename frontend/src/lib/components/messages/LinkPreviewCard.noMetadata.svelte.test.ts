// @vitest-environment happy-dom
/**
 * A PAGE THAT ANSWERS NO METADATA (a private one) IS DRAWN READABLY: its title read from the
 * path (host as the title when the path says nothing) and the path as the muted second line. The query string may carry a credential (`view_key`), so it is
 * never displayed - while the click target keeps it, since the page needs it to open.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const apiFetch = vi.fn(async (_url: string) => new Response('{}', { status: 200 }));
const fetchCanariLinkPreview = vi.fn(async (_url: string) => null);

vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: (url: string) => apiFetch(url) }));
vi.mock('$lib/utils/apiUrl', () => ({ deliveryUrl: () => 'https://canari.emse.fr' }));
vi.mock('$lib/utils/previewTicket.svelte', () => ({
  ensurePreviewTicket: async () => {},
  previewTicket: () => '',
}));
vi.mock('$lib/utils/canariLinkPreview', () => ({
  fetchCanariLinkPreview: (url: string) => fetchCanariLinkPreview(url),
}));

import LinkPreviewCard from './LinkPreviewCard.svelte';

/** Keeps the registered callback reachable, which is the only way to say "it came near" here. */
class FakeObserver {
  static last: FakeObserver | null = null;
  constructor(
    readonly callback: IntersectionObserverCallback,
    readonly options?: IntersectionObserverInit
  ) {
    FakeObserver.last = this;
  }
  observe() {}
  disconnect() {}
  enter() {
    this.callback(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver
    );
  }
}

const mounted: (() => void)[] = [];

function mountCard(url: string) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const component = mount(LinkPreviewCard, { target, props: { url } });
  mounted.push(() => void unmount(component));
  flushSync();
  return target;
}

beforeEach(() => {
  apiFetch.mockClear();
  fetchCanariLinkPreview.mockClear();
  FakeObserver.last = null;
  vi.stubGlobal('IntersectionObserver', FakeObserver);
});

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

const KEYED = 'https://adventofcode.com/2026/leaderboard/private/view/4561917?view_key=4126f580';

async function mountNear(url: string) {
  const target = mountCard(url);
  FakeObserver.last!.enter();
  flushSync();
  await new Promise((r) => setTimeout(r, 0));
  flushSync();
  return target;
}

describe('LinkPreviewCard without metadata', () => {
  it('titles from the path, shows the path as a second line, never the query', async () => {
    const target = await mountNear(KEYED);
    const text = target.textContent ?? '';
    // The host is the chip; the title is read from the path ("view" and the id are skipped).
    expect(text).toContain('adventofcode.com');
    expect(text).toContain('Private');
    expect(text).toContain('/2026/leaderboard/private/view/4561917');
    expect(target.querySelector('.text-text-muted')?.textContent?.trim()).toBe(
      '/2026/leaderboard/private/view/4561917'
    );
    // The path is said ONCE (as the muted line): the title is a word read from it, not the path.
    expect(text.split('/2026/leaderboard').length - 1).toBe(1);
    expect(text).not.toContain('view_key');
    expect(text).not.toContain('4126f580');
  });

  it('keeps the query on the click target and on the fetch', async () => {
    const target = await mountNear(KEYED);
    expect(target.querySelector('a')?.getAttribute('href')).toBe(KEYED);
    expect(apiFetch.mock.calls[0][0]).toContain(encodeURIComponent(KEYED));
  });

  it('titles an internal wiki page from its last segment', async () => {
    const target = await mountNear('https://mino.emse.fr/interne/patrimoine/associations/miprod');
    expect(target.textContent).toContain('Miprod');
  });

  it('shows no path line for a bare site', async () => {
    const target = await mountNear('https://adventofcode.com');
    expect(target.textContent).not.toContain('/2026');
  });
});
