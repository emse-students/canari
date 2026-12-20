// @vitest-environment happy-dom
/**
 * THE REPLAY PAGE: one player per active page, the time left on it and nowhere else, and a screen for
 * every way it can fail. The segments, the seal and the media source are stand-ins; the shared
 * player is a stub that hands over a `<video>`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import ReplayPane from './ReplayPane.svelte';
import { LiveRefusalError } from '$lib/live/api';
import { sealLiveChatMessage } from '$lib/live/liveChatCrypto';
import type { PostEntity } from '$lib/posts/api';

vi.mock('$lib/components/shared/VideoPlayer.svelte', async () => ({
  default: (await import('./ReplayVideoStub.test-helper.svelte')).default,
}));
// The signed-in account, written out here: a mock factory runs before the file's consts.
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'a'.repeat(64) }));
vi.mock('$lib/paraglide/messages', () => ({
  m: new Proxy(
    {},
    { get: (_t, key) => (p?: unknown) => `${String(key)}${p ? JSON.stringify(p) : ''}` }
  ),
}));

const post = { id: 'p1', liveId: 'live-1', kind: 'replay' } as PostEntity;
const mounted: Record<string, unknown>[] = [];

class FakeBuffer extends EventTarget {
  updating = false;
  mode = '';
  timestampOffset = 0;
  buffered = { length: 0, start: () => 0, end: () => 0 };
  appendBuffer() {
    this.updating = true;
    queueMicrotask(() => {
      this.updating = false;
      this.dispatchEvent(new Event('updateend'));
    });
  }
  remove() {}
}
class FakeSource extends EventTarget {
  readyState = 'open';
  duration = 0;
  addSourceBuffer() {
    return new FakeBuffer();
  }
  endOfStream() {}
}

function page(over: Record<string, unknown> = {}) {
  return {
    liveId: 'live-1',
    postId: 'p1',
    key: 'k',
    durationMs: 60_000,
    expiresAt: '2026-11-12T10:00:00.000Z',
    serverNow: '2026-11-09T10:00:00.000Z',
    segments: [],
    nextFrom: null,
    ...over,
  };
}

async function settle() {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
}

function render(
  active: boolean,
  fetchReplay: () => Promise<unknown>,
  onReady = vi.fn(),
  mediaSource: () => unknown = () => ({
    name: 'MediaSource',
    create: () => new FakeSource(),
    isTypeSupported: () => true,
  }),
  extra: { post?: PostEntity; loadCover?: unknown; chatDeps?: unknown } = {}
) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  URL.createObjectURL = vi.fn(() => 'blob:replay');
  URL.revokeObjectURL = vi.fn();
  const instance = mount(ReplayPane, {
    target,
    props: {
      post: extra.post ?? post,
      loadCover: extra.loadCover as never,
      active,
      playerSafeBottom: true,
      onReady,
      chatDeps: extra.chatDeps as never,
      deps: {
        fetchReplay: fetchReplay as never,
        mediaSource: mediaSource as never,
        // A segment that never arrives: the player waits, the page stays mounted, no real request is made.
        fetchSegment: (() => new Promise(() => {})) as never,
      },
    },
  });
  mounted.push(instance);
  return { target, onReady };
}

beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('ReplayPane', () => {
  it('asks the moderation read exactly for a post served to a reader who may not act on it (2026-11-15)', async () => {
    const viewer = vi.fn(async () => page());
    render(true, viewer);
    await settle();
    expect(viewer).toHaveBeenCalledWith('live-1', undefined, { moderation: false });

    const moderator = vi.fn(async () => page());
    render(true, moderator, vi.fn(), undefined, {
      post: { ...post, canParticipate: false } as PostEntity,
    });
    await settle();
    expect(moderator).toHaveBeenCalledWith('live-1', undefined, { moderation: true });
  });

  it('S13: a re-keyed post (a new object, the same live) does not start the player again', async () => {
    const fetchReplay = vi.fn(async () => page());
    const target = document.createElement('div');
    document.body.appendChild(target);
    URL.createObjectURL = vi.fn(() => 'blob:replay');
    URL.revokeObjectURL = vi.fn();
    const props = $state({
      post,
      active: true,
      playerSafeBottom: true,
      onReady: vi.fn(),
      deps: {
        fetchReplay: fetchReplay as never,
        mediaSource: (() => ({
          name: 'MediaSource',
          create: () => new FakeSource(),
          isTypeSupported: () => true,
        })) as never,
      },
    });
    mounted.push(mount(ReplayPane, { target, props }));
    await settle();
    expect(fetchReplay).toHaveBeenCalledTimes(1);
    props.post = { ...post } as PostEntity; // the reel list answered again: the same replay, a new object
    await settle();
    expect(fetchReplay).toHaveBeenCalledTimes(1);
  });

  it('hands the player seekAnywhere: the replay refetches a seek, its buffer is only a window', async () => {
    const { target } = render(true, async () => page());
    await settle();
    expect(
      target
        .querySelector('[data-video-player-stub="blob:replay"]')
        ?.getAttribute('data-seek-anywhere')
    ).toBe('true');
  });

  it('mounts no player on a page that is not on screen, and still marks itself a replay', async () => {
    const fetchReplay = vi.fn(async () => page());
    const { target } = render(false, fetchReplay);
    await settle();
    expect(fetchReplay).not.toHaveBeenCalled();
    expect(target.querySelector('[data-video-player-stub]')).toBeNull();
    expect(target.querySelector('[data-replay-chip]')?.textContent).toContain('replay_badge');
  });

  it('plays the active page and draws the time left from the replay route own clocks', async () => {
    const { target } = render(true, async () => page());
    await settle();
    expect(target.querySelector('[data-video-player-stub="blob:replay"]')).not.toBeNull();
    expect(target.querySelector('[data-replay-time-left]')?.textContent).toContain(
      'replay_time_left_days{"count":3}'
    );
  });

  it('says the replay is gone on a 404, with no player', async () => {
    const { target, onReady } = render(true, async () => {
      throw new LiveRefusalError(404, 'LIVE_NOT_FOUND', 'x', 'not-found', null, null, null);
    });
    await settle();
    expect(target.querySelector('[data-replay-gone]')).not.toBeNull();
    expect(target.querySelector('[data-video-player-stub]')).toBeNull();
    // A decided failure settles the page: the viewer is not left waiting on it.
    expect(onReady).toHaveBeenCalled();
  });

  it('says an engine without MediaSource cannot play it, and offers a retry', async () => {
    const { target } = render(
      true,
      async () => page(),
      vi.fn(),
      () => null
    );
    await settle();
    expect(target.querySelector('[data-replay-unavailable="unsupported"]')).not.toBeNull();
    expect(target.querySelector('[data-replay-retry]')).not.toBeNull();
  });

  it('stands the live cover over the page until the picture plays, on a neighbour page too', async () => {
    const withCover = {
      ...post,
      poster: { name: 'poster-1', ageMs: 0 },
      posterKey: 'pk',
    } as PostEntity;
    const loadCover = vi.fn(async () => ({ kind: 'shown' as const, image: new Blob(['x']) }));
    const idle = render(
      false,
      vi.fn(async () => page()),
      vi.fn(),
      undefined,
      {
        post: withCover,
        loadCover,
      }
    );
    await settle();
    expect(idle.target.querySelector('[data-replay-cover]')).not.toBeNull();
    expect(loadCover).toHaveBeenCalledWith(
      { id: 'live-1', poster: { name: 'poster-1', ageMs: 0 }, posterKey: 'pk' },
      expect.anything()
    );
    // The active page while its replay is still being listed: the cover, under the spinner.
    const { target } = render(true, () => new Promise(() => {}), vi.fn(), undefined, {
      post: withCover,
      loadCover,
    });
    await settle();
    expect(target.querySelector('[data-replay-cover]')).not.toBeNull();
    target.querySelector('[data-replay-pane]')!.dispatchEvent(new Event('playing'));
    flushSync();
    expect(target.querySelector('[data-replay-cover]')).toBeNull();
  });

  it('draws no cover for a live that stored none', async () => {
    const { target } = render(
      false,
      vi.fn(async () => page())
    );
    await settle();
    expect(target.querySelector('[data-replay-cover]')).toBeNull();
  });

  describe('the chat kept with the replay', () => {
    const KEY = 'ab'.repeat(32);
    const LIVE_UUID = '0b6f3a2e-9c1d-4e5f-8a7b-1c2d3e4f5a6b';
    const ME = 'a'.repeat(64);
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const keptPost = { ...post, liveId: LIVE_UUID } as PostEntity;
    const segmentsPage = () =>
      page({
        liveId: LIVE_UUID,
        key: KEY,
        chatKept: true,
        segments: [{ index: 0, name: 's0', bytes: 10, atMs: 0 }],
      });
    const chatLine = async (n: number, text: string, author: string, atMs: number) => ({
      id: `m${n}`,
      clientId: uuid(n),
      authorId: author,
      sealed: await sealLiveChatMessage(KEY, LIVE_UUID, uuid(n), author, text),
      atMs,
    });
    const at = (target: HTMLElement, seconds: number, event: 'timeupdate' | 'seeked') => {
      const video = target.querySelector('video')!;
      Object.defineProperty(video, 'currentTime', { value: seconds, configurable: true });
      video.dispatchEvent(new Event(event));
      flushSync();
    };
    const shown = (target: HTMLElement) =>
      [...target.querySelectorAll('[data-replay-chat-line]')].map((e) =>
        e.getAttribute('data-replay-chat-line')
      );
    const rendered = async (fetchChat: unknown, deleteLine = vi.fn(async () => {})) => {
      vi.mocked(console.debug).mockClear();
      const lines = [
        await chatLine(1, 'un', 'b'.repeat(64), 1000),
        await chatLine(2, 'deux', 'b'.repeat(64), 5000),
        await chatLine(3, 'trois', ME, 9000),
      ];
      const fetcher =
        fetchChat ?? vi.fn(async () => ({ liveId: LIVE_UUID, lines, nextFrom: null }));
      const out = render(true, async () => segmentsPage(), vi.fn(), undefined, {
        post: keptPost,
        chatDeps: { fetchChat: fetcher, deleteLine },
      });
      await settle();
      // The lines are opened by real WebCrypto, which settles on its own time, not a microtask's.
      await vi.waitFor(() =>
        expect(console.debug).toHaveBeenCalledWith(expect.stringContaining('chat of'))
      );
      await vi.waitFor(() =>
        expect(console.debug).toHaveBeenCalledWith(expect.stringMatching(/3 line\(s\), 0 dropped/))
      );
      await settle();
      return { ...out, fetcher, deleteLine };
    };

    it('shows the lines at or before the playhead, and a seek back or forward redraws them', async () => {
      const { target } = await rendered(undefined);
      expect(shown(target)).toEqual([]);
      at(target, 6, 'timeupdate');
      expect(shown(target)).toEqual(['m1', 'm2']);
      at(target, 0.5, 'seeked');
      expect(shown(target)).toEqual([]);
      at(target, 10, 'seeked');
      expect(shown(target)).toEqual(['m1', 'm2', 'm3']);
    });

    it('asks for no chat at all when the replay page says it is not kept', async () => {
      const fetchChat = vi.fn();
      render(true, async () => ({ ...segmentsPage(), chatKept: false }), vi.fn(), undefined, {
        post: keptPost,
        chatDeps: { fetchChat },
      });
      await settle();
      expect(fetchChat).not.toHaveBeenCalled();
    });

    it('lets the author delete their own line: gone at once, the server asked, put back if it refuses', async () => {
      const deleteLine = vi.fn(async () => {});
      const { target } = await rendered(undefined, deleteLine);
      at(target, 10, 'timeupdate');
      target.querySelector<HTMLElement>('[data-replay-chat-delete]')!.click();
      await settle();
      expect(deleteLine).toHaveBeenCalledExactlyOnceWith(LIVE_UUID, 'm3');
      expect(shown(target)).toEqual(['m1', 'm2']);

      const refused = vi.fn(async () => {
        throw new Error('network');
      });
      document.body.innerHTML = '';
      const second = await rendered(undefined, refused);
      at(second.target, 10, 'timeupdate');
      second.target.querySelector<HTMLElement>('[data-replay-chat-delete]')!.click();
      await settle();
      expect(shown(second.target)).toEqual(['m1', 'm2', 'm3']);
    });
  });
});
