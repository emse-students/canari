/**
 * THE WAIT FOR A MEDIA GET'S RESPONSE HEAD IS SAID WHEN IT WAS LONG (the CanaReel that never loads,
 * owner 2026-11-09). A fast head writes nothing; a slow one, or one given up on with no head, writes
 * one `info` line (the in-app log keeps `info` and above) naming the media and the seconds.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';

vi.mock('$lib/stores/auth', () => ({ getToken: async () => 'token' }));
vi.mock('./mediaTouch', () => ({ noteMediaCacheHit: () => {} }));

import { describeMediaHead, SLOW_MEDIA_HEAD_MS } from './mediaHeadLog';
import { acquireDecryptedMediaBlobUrl } from './mediaBlobCache';
import type { MediaRef } from '$lib/media';

describe('describeMediaHead', () => {
  it('says nothing for a head that came in time', () => {
    expect(describeMediaHead('m1', 'head', SLOW_MEDIA_HEAD_MS - 1, 200)).toBeNull();
    expect(describeMediaHead('m1', 'abandoned', 100)).toBeNull();
  });

  it('names a slow head with its status', () => {
    expect(describeMediaHead('m1', 'head', 7200, 206)).toBe(
      '[media] m1: slow response head, 7.2 s (status 206)'
    );
  });

  it('names a request given up on with no head', () => {
    expect(describeMediaHead('m1', 'abandoned', 12_000)).toBe(
      '[media] m1: given up on after 12.0 s with NO response head'
    );
  });
});

describe('the media GET reports its wait', () => {
  let clock = 0;
  let info: ReturnType<typeof vi.spyOn>;
  const ref = (id: string): MediaRef => ({
    type: 'image',
    mediaId: id,
    key: '00'.repeat(32),
    iv: '00'.repeat(12),
    mimeType: 'image/png',
    size: 4,
  });

  beforeEach(() => {
    clock = 0;
    vi.stubGlobal('caches', undefined);
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    info = vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('a request abandoned after seconds with no head says so', async () => {
    const ctl = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_u: string, init: RequestInit) =>
          new Promise((_r, reject) => {
            init.signal?.addEventListener('abort', () => {
              clock = 9000;
              reject(new DOMException('aborted', 'AbortError'));
            });
            queueMicrotask(() => ctl.abort());
          })
      )
    );
    await expect(
      acquireDecryptedMediaBlobUrl(ref('head-abandoned'), 'https://media.test', ctl.signal)
    ).rejects.toBeDefined();
    expect(info).toHaveBeenCalledWith(
      '[media] head-abandoned: given up on after 9.0 s with NO response head'
    );
  });

  it('a slow head is said, then the status is classified as before', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        clock = 5000;
        return new Response('', { status: 503 });
      })
    );
    await expect(
      acquireDecryptedMediaBlobUrl(ref('head-slow'), 'https://media.test')
    ).rejects.toBeDefined();
    expect(info).toHaveBeenCalledWith('[media] head-slow: slow response head, 5.0 s (status 503)');
  });

  it('a fast head writes no line', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 503 }))
    );
    await expect(
      acquireDecryptedMediaBlobUrl(ref('head-fast'), 'https://media.test')
    ).rejects.toBeDefined();
    expect(info).not.toHaveBeenCalledWith(expect.stringContaining('head-fast'));
  });
});
