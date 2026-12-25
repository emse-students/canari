// @vitest-environment happy-dom
/**
 * THE BACK CARD OF A PHOTO FAN: its lane, its stability across a re-render, its release, its failure.
 */
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const h = vi.hoisted(() => ({
  calls: [] as Array<{ id: string; lane: unknown; distance: unknown }>,
  released: [] as string[],
  next: null as null | { resolve: (u: string) => void; reject: (e: unknown) => void },
  manual: false,
}));
vi.mock('$lib/media', async (orig) => ({
  ...(await orig<typeof import('$lib/media')>()),
  MediaService: class {
    downloadAndDecrypt(
      ref: { mediaId: string },
      _s?: AbortSignal,
      distance?: unknown,
      lane?: unknown
    ) {
      h.calls.push({ id: ref.mediaId, lane, distance });
      if (!h.manual) return Promise.resolve(`blob:test/${ref.mediaId}`);
      return new Promise<string>((resolve, reject) => {
        h.next = { resolve, reject };
      });
    }
  },
}));
vi.mock('$lib/utils/mediaBlobCache', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/mediaBlobCache')>()),
  releaseDecryptedMediaBlobUrl: (ref: { mediaId: string }) => h.released.push(ref.mediaId),
}));
import StackBackCard from './StackBackCard.svelte';
import type { MediaRef } from '$lib/media';

function ref(over: Partial<MediaRef> = {}): MediaRef {
  return {
    type: 'image',
    mediaId: 'media-1',
    key: '00'.repeat(32),
    iv: '00'.repeat(12),
    mimeType: 'image/jpeg',
    size: 10,
    ...over,
  };
}

const live: Array<() => void> = [];
function show(props: { media: MediaRef; enabled: boolean; distance?: () => number }) {
  const p = $state(props);
  const inst = mount(StackBackCard, { target: document.body, props: p });
  const off = () => unmount(inst);
  live.push(off);
  flushSync();
  return { p, off };
}
const tick = async () => {
  await Promise.resolve();
  await Promise.resolve();
  flushSync();
};

beforeEach(() => {
  h.calls.length = 0;
  h.released.length = 0;
  h.manual = false;
});
afterEach(() => {
  while (live.length) live.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('StackBackCard', () => {
  it('loads in the foreground lane ranked by the front row distance, so a visible card never waits behind the background lane', async () => {
    const distance = () => 0;
    show({ media: ref(), enabled: true, distance });
    await tick();
    expect(h.calls).toEqual([{ id: 'media-1', lane: undefined, distance }]);
    expect(document.querySelector('[data-media-stack-thumb]')?.getAttribute('src')).toBe(
      'blob:test/media-1'
    );
  });

  it('keeps its url and asks nothing new when a fresh object with the same id arrives', async () => {
    const { p } = show({ media: ref(), enabled: true });
    await tick();
    p.media = ref({ size: 11 });
    flushSync();
    await tick();
    expect(h.calls).toHaveLength(1);
    expect(h.released).toEqual([]);
    expect(document.querySelector('[data-media-stack-thumb]')).not.toBeNull();
  });

  it('releases the blob on teardown, once', async () => {
    const { off } = show({ media: ref(), enabled: true });
    await tick();
    off();
    live.pop();
    expect(h.released).toEqual(['media-1']);
  });

  it('releases exactly once when torn down before the load resolves', async () => {
    h.manual = true;
    const { off } = show({ media: ref(), enabled: true });
    off();
    live.pop();
    h.next!.resolve('blob:test/late');
    await tick();
    expect(h.released).toEqual(['media-1']);
    expect(document.querySelector('[data-media-stack-thumb]')).toBeNull();
  });

  it('leaves the card plain and logs when the load fails', async () => {
    h.manual = true;
    const spies = [
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
      vi.spyOn(console, 'debug').mockImplementation(() => {}),
    ];
    show({ media: ref(), enabled: true });
    h.next!.reject(new Error('boom'));
    await tick();
    expect(document.querySelector('[data-media-stack-thumb]')).toBeNull();
    expect(spies.some((s) => s.mock.calls.length > 0)).toBe(true);
  });

  it('asks nothing for a video, an empty id, or while disabled', async () => {
    show({ media: ref({ type: 'video' }), enabled: true });
    show({ media: ref({ mediaId: '' }), enabled: true });
    show({ media: ref(), enabled: false });
    await tick();
    expect(h.calls).toEqual([]);
  });
});

describe('StackBackCard - a video back card (owner report, 2026-12-25: an empty outline)', () => {
  it('paints the sender ThumbHash and the video glyph, and downloads nothing', async () => {
    show({
      media: ref({ type: 'video', mimeType: 'video/mp4', placeholder: 'AAgKBAAAAAAAAAAAAAAA' }),
      enabled: true,
    });
    await tick();
    const card = document.querySelector<HTMLElement>('[data-media-stack-video-placeholder]');
    expect(card).not.toBeNull();
    expect(card!.getAttribute('style')).toContain('data:image/');
    expect(card!.querySelector('svg')).not.toBeNull();
    expect(h.calls).toEqual([]);
    expect(document.querySelector('[data-media-stack-thumb]')).toBeNull();
  });

  it('without a placeholder (an old ref) stays plain, says so once at info, and asks nothing', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { off } = show({ media: ref({ type: 'video', mimeType: 'video/mp4' }), enabled: true });
    await tick();
    expect(document.querySelector('[data-media-stack-video-placeholder]')).toBeNull();
    expect(h.calls).toEqual([]);
    const said = [...info.mock.calls, ...log.mock.calls].flat().join(' ');
    expect(said).toContain('no placeholder');
    off();
    live.pop();
  });
});

describe('StackBackCard - what a device reading can name (owner report, 2026-12-14)', () => {
  const lines = () =>
    (console.info as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) =>
      String(c[0])
    );
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('logs NOTHING on the happy path: a card that decoded and left is not worth a line', async () => {
    const view = show({ media: ref(), enabled: true });
    await tick();
    document.querySelector('[data-media-stack-thumb]')!.dispatchEvent(new Event('load'));
    view.off();
    expect(lines().filter((l) => l.includes('fan card'))).toEqual([]);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('logs ONE "left without painting" line per card that never painted', async () => {
    const view = show({ media: ref(), enabled: true });
    await tick();
    view.off();
    expect(lines().filter((l) => l.includes('left without painting'))).toHaveLength(1);
  });

  it('warns once when the blob is set but cannot be decoded', async () => {
    show({ media: ref(), enabled: true });
    await tick();
    document.querySelector('[data-media-stack-thumb]')!.dispatchEvent(new Event('error'));
    const warns = (console.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    expect(warns.filter((c) => String(c[0]).includes('not decodable'))).toHaveLength(1);
  });

  it('says "loaded" when the blob was set but the image never decoded (a paint defect)', async () => {
    const view = show({ media: ref(), enabled: true });
    await tick();
    view.off();
    expect(lines().some((l) => l.includes('left without painting, state loaded'))).toBe(true);
  });

  it('says "requested" for a card still waiting for its blob when it leaves', async () => {
    h.manual = true;
    const view = show({ media: ref(), enabled: true });
    await tick();
    view.off();
    expect(lines().some((l) => l.includes('left without painting, state requested'))).toBe(true);
  });

  it('says "failed" with the cause when the download was refused', async () => {
    h.manual = true;
    const view = show({ media: ref(), enabled: true });
    await tick();
    h.next!.reject(new Error('boom'));
    await tick();
    view.off();
    expect(lines().some((l) => l.includes('left without painting, state failed (other)'))).toBe(
      true
    );
  });

  it('says "never-enabled" for a card whose front photo never loaded', async () => {
    const view = show({ media: ref(), enabled: false });
    await tick();
    view.off();
    expect(lines().some((l) => l.includes('left without painting, state never-enabled'))).toBe(
      true
    );
    expect(h.calls).toEqual([]);
  });

  it('says "not-drawable" for a video member', async () => {
    const view = show({ media: ref({ type: 'video' }), enabled: true });
    await tick();
    view.off();
    expect(lines().some((l) => l.includes('left without painting, state not-drawable'))).toBe(true);
  });
});
