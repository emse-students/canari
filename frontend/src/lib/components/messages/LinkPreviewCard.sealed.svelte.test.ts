// @vitest-environment happy-dom
/**
 * A SEALED PREVIEW IS READ, NEVER FETCHED (owner, 2026-12-30: the server sees less).
 *
 * The sender's device made the card once and sealed it into the message. The reader's card must draw
 * it with no request at all - not the page, not the favicon chain, not a proxied picture - and a
 * sender that could not make one (`{ url }` alone) must draw the bare host, still with no request. The
 * contrasting case, a message with no sealed field, keeps asking: that is the old-message path.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const apiFetch = vi.fn(async (_url: string) => new Response('{}', { status: 200 }));
const ensureTicket = vi.fn(async () => {});

vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: (url: string) => apiFetch(url) }));
vi.mock('$lib/utils/apiUrl', () => ({ deliveryUrl: () => 'https://canari.emse.fr' }));
vi.mock('$lib/utils/previewTicket.svelte', () => ({
  ensurePreviewTicket: () => ensureTicket(),
  previewTicket: () => 'ticket',
}));
vi.mock('$lib/utils/canariLinkPreview', () => ({ fetchCanariLinkPreview: async () => null }));

import LinkPreviewCard from './LinkPreviewCard.svelte';
import type { LinkPreviewRef } from '$lib/linkPreview/linkPreviewRef';

class FakeObserver {
  static last: FakeObserver | null = null;
  constructor(readonly callback: IntersectionObserverCallback) {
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

async function mountNear(url: string, sealed?: LinkPreviewRef) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const component = mount(LinkPreviewCard, { target, props: { url, sealed } });
  mounted.push(() => void unmount(component));
  flushSync();
  FakeObserver.last!.enter();
  flushSync();
  await Promise.resolve();
  flushSync();
  return target;
}

beforeEach(() => {
  apiFetch.mockClear();
  ensureTicket.mockClear();
  FakeObserver.last = null;
  vi.stubGlobal('IntersectionObserver', FakeObserver);
});

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('LinkPreviewCard with a sealed preview', () => {
  it("draws the sender's title and description and asks for nothing", async () => {
    const target = await mountNear('https://example.com/a', {
      url: 'https://example.com/a',
      title: 'Sealed title',
      description: 'Sealed description',
    });
    expect(target.textContent).toContain('Sealed title');
    expect(target.textContent).toContain('Sealed description');
    expect(apiFetch).not.toHaveBeenCalled();
    expect(ensureTicket).not.toHaveBeenCalled();
  });

  it('draws the bare host for a sender that made no preview, and still asks for nothing', async () => {
    const target = await mountNear('https://example.com/a', { url: 'https://example.com/a' });
    expect(target.textContent).toContain('example.com');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps asking for an old message that carries no sealed field', async () => {
    await mountNear('https://example.com/a', undefined);
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });
});
