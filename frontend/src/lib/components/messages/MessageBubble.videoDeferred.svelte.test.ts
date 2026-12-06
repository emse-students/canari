// @vitest-environment happy-dom
/**
 * A BIG VIDEO WAITS FOR A TAP, AND A ROW THAT LEAVES ABANDONS ITS BYTES (review of #4525, owner
 * 2026-12-06: scrolling back up a conversation downloaded every clip it passed, whole).
 *
 * The wiring is what is under test: `shouldAutoLoadMedia` and the gate's order have their own tests,
 * but nothing else proves that the bubble consults the policy, that the frame offers the tap, that
 * the tap asks, and that the exit edge of the observer reaches the download's abort signal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  appendLog: () => {},
  getGlobalChat: () => null,
}));

const downloads: { id: string; signal: AbortSignal | undefined; distance: unknown }[] = [];
let held = false;
vi.mock('$lib/media', async (orig) => ({
  ...(await orig<typeof import('$lib/media')>()),
  MediaService: class {
    downloadAndDecrypt(ref: { mediaId: string }, signal?: AbortSignal, distance?: () => number) {
      downloads.push({ id: ref.mediaId, signal, distance });
      // Never settles: the bytes are "on the way" until the test says otherwise.
      return new Promise<string>(() => {});
    }
    isHeldLocally() {
      return Promise.resolve(held);
    }
  },
}));

import MessageBubble from './MessageBubble.svelte';
import { serializeEnvelope, mkMediaEnvelope } from '$lib/envelope';
import { AUTO_VIDEO_BYTES } from '$lib/utils/mediaLoadPolicy';
import { formatFileSize } from '$lib/utils/fileSize';
import { m } from '$lib/paraglide/messages';
import type { MediaRef } from '$lib/media';

const mounted: (() => void)[] = [];
/** The observers the bubble built, told apart by their margin (400 px enters, 1200 px leaves). */
const observers: { margin: string; cb: (e: { isIntersecting: boolean }[]) => void }[] = [];

beforeEach(() => {
  downloads.length = 0;
  observers.length = 0;
  held = false;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private margin: string;
      constructor(
        private cb: (entries: { isIntersecting: boolean }[]) => void,
        options?: { rootMargin?: string }
      ) {
        this.margin = options?.rootMargin ?? '0px';
        observers.push({ margin: this.margin, cb });
      }
      observe() {
        // The row is near from the start; the exit observer says nothing until the test moves it.
        if (this.margin === '400px') this.cb([{ isIntersecting: true }]);
      }
      disconnect() {}
    }
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  while (mounted.length) mounted.pop()?.();
  document.body.innerHTML = '';
});

function video(mediaId: string, size: number): MediaRef {
  return {
    type: 'video',
    mediaId,
    key: '00'.repeat(32),
    iv: '00'.repeat(12),
    mimeType: 'video/mp4',
    size,
    width: 640,
    height: 360,
  };
}

function render(ref: MediaRef) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MessageBubble, {
    target,
    props: {
      messageId: 'm1',
      senderId: 'u-other',
      currentUserId: 'u-me',
      authToken: 'tok',
      content: serializeEnvelope(mkMediaEnvelope(ref)),
      timestamp: new Date('2026-12-06T10:00:00Z'),
      isOwn: false,
    },
  });
  mounted.push(() => void unmount(app));
  flushSync();
}

const tapButton = (size: number) =>
  document.querySelector(
    `button[aria-label="${m.msg_video_load_label({ size: formatFileSize(size) })}"]`
  ) as HTMLButtonElement | null;

describe('MessageBubble - a video over the auto-load size', () => {
  const big = AUTO_VIDEO_BYTES + 1;

  it('shows the tap button and fetches nothing', async () => {
    render(video('big-1', big));
    await vi.waitFor(() => expect(tapButton(big)).not.toBeNull());
    await Promise.resolve();
    expect(downloads).toEqual([]);
  });

  it('loads it when the reader taps', async () => {
    render(video('big-2', big));
    await vi.waitFor(() => expect(tapButton(big)).not.toBeNull());
    tapButton(big)!.click();
    flushSync();
    await vi.waitFor(() => expect(downloads.map((d) => d.id)).toEqual(['big-2']));
  });

  it('loads it with no tap when the device already holds it', async () => {
    held = true;
    render(video('big-3', big));
    await vi.waitFor(() => expect(downloads.map((d) => d.id)).toEqual(['big-3']));
  });

  it('loads a small video by itself, with the row distance for the gate', async () => {
    render(video('small-1', AUTO_VIDEO_BYTES));
    await vi.waitFor(() => expect(downloads.map((d) => d.id)).toEqual(['small-1']));
    expect(tapButton(AUTO_VIDEO_BYTES)).toBeNull();
    const distance = downloads[0].distance as () => number;
    expect(Number.isFinite(distance())).toBe(true);
    // A row the page cannot find is not one the reader is looking at: far, never "visible".
    document.getElementById('msg-m1')?.removeAttribute('id');
    expect(distance()).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('MessageBubble - a row that leaves the viewport band', () => {
  it('abandons its download when it goes past the exit edge, and asks again on return', async () => {
    render(video('leave-1', 1024));
    await vi.waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0].signal?.aborted).toBe(false);

    const exit = observers.find((o) => o.margin === '1200px')!;
    exit.cb([{ isIntersecting: false }]);
    flushSync();
    await vi.waitFor(() => expect(downloads[0].signal?.aborted).toBe(true));

    // Back in the band: the entry observer fires again and the bytes are asked for again.
    observers.find((o) => o.margin === '400px')!.cb([{ isIntersecting: true }]);
    flushSync();
    await vi.waitFor(() => expect(downloads).toHaveLength(2));
    expect(downloads[1].signal?.aborted).toBe(false);
  });
});
