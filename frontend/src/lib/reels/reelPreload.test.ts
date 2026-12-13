/**
 * A preload never leaves a reel fetched twice: stopped early it aborts, finished it gives its hold
 * back, and a result arriving after the stop is returned at once. Driven by the order the test
 * resolves the cache's promise, never by a clock.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  REEL_PRELOAD_MAX_BYTES,
  ReelPreload,
  worthPreloading,
  type ReelPreloadCache,
} from './reelPreload';
import type { MediaRef } from '$lib/media';
import { flushMacrotask } from '../../test/flush';

const onScreen = vi.hoisted(() => ({ value: true }));
vi.mock('$lib/utils/appForeground', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/appForeground')>()),
  isAppOnScreen: () => onScreen.value,
}));
vi.mock('$lib/utils/apiUrl', () => ({ mediaUrl: () => 'https://media.test' }));

const ref = {
  type: 'video',
  mediaId: 'm-1',
  key: 'k',
  iv: 'i',
  mimeType: 'video/mp4',
  size: 1,
} as MediaRef;

function cache() {
  let resolve: (url: string) => void = () => {};
  let reject: (e: unknown) => void = () => {};
  let signal: AbortSignal | null = null;
  const c: ReelPreloadCache = {
    acquire: vi.fn((_r, _b, s: AbortSignal) => {
      signal = s;
      s.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      return new Promise<string>((res, rej) => {
        resolve = res;
        reject = rej;
      });
    }),
    release: vi.fn(),
  };
  return { c, resolve: (u: string) => resolve(u), signal: () => signal };
}

const flush = () => flushMacrotask();

describe('ReelPreload', () => {
  it('starts no fetch while the app is off screen', () => {
    onScreen.value = false;
    try {
      const { c } = cache();
      const p = new ReelPreload(ref, c);
      expect(c.acquire).not.toHaveBeenCalled();
      expect(p.state).toBe('skipped');
      p.stop();
      expect(c.release).not.toHaveBeenCalled();
    } finally {
      onScreen.value = true;
    }
  });

  it('fetches through the cache at once', () => {
    const { c } = cache();
    new ReelPreload(ref, c);
    expect(c.acquire).toHaveBeenCalledWith(ref, 'https://media.test', expect.any(AbortSignal));
  });

  it('a stop before the video is in aborts the fetch and holds nothing', async () => {
    const { c, signal } = cache();
    const p = new ReelPreload(ref, c);
    p.stop();
    await flush();
    expect(signal()?.aborted).toBe(true);
    expect(c.release).not.toHaveBeenCalled();
    expect(p.ready).toBe(false);
    // The abort a stop causes is not a failure: the state is frozen where the stop found it.
    expect(p.state).toBe('in-flight');
  });

  it('a stop after the video is in gives the hold back, once', async () => {
    const { c, resolve } = cache();
    const p = new ReelPreload(ref, c);
    resolve('blob:x');
    await flush();
    expect(p.ready).toBe(true);
    p.stop();
    p.stop();
    expect(c.release).toHaveBeenCalledTimes(1);
    // Still `ready` after the stop: the outcome line reads it once the reel is current.
    expect(p.state).toBe('ready');
  });

  it('hands the decrypted URL over once the video is in, for its first frame', async () => {
    const { c, resolve } = cache();
    const onReady = vi.fn();
    new ReelPreload(ref, c, onReady);
    expect(onReady).not.toHaveBeenCalled();
    resolve('blob:x');
    await flush();
    expect(onReady).toHaveBeenCalledWith('blob:x');
  });

  it('a preload stopped before it was in hands nothing over', async () => {
    const { c, resolve } = cache();
    const onReady = vi.fn();
    const p = new ReelPreload(ref, c, onReady);
    resolve('blob:x');
    p.stop();
    await flush();
    expect(onReady).not.toHaveBeenCalled();
  });
});

describe('worthPreloading', () => {
  it('fetches a streamed video or a reel-sized one ahead, never a long unsegmented feed video', () => {
    expect(worthPreloading({ encoding: 'segmented-v1', size: 900 * 1024 * 1024 })).toBe(true);
    expect(worthPreloading({ size: REEL_PRELOAD_MAX_BYTES })).toBe(true);
    expect(worthPreloading({ size: REEL_PRELOAD_MAX_BYTES + 1 })).toBe(false);
    expect(worthPreloading({ encoding: undefined, size: 300 * 1024 * 1024 })).toBe(false);
  });
});
