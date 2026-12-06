/**
 * A STALLED BODY FREES ITS SLOT, AND A JOINED HEAD'S REST HOLDS ONE (review of #4525).
 *
 * The body is read inside the gate's slot, so a socket that hangs mid-transfer would hold the only
 * large slot for ever. The progress deadline (`mediaBodyReader.ts`) frees it, and the failure
 * reaches the row as an `unreachable` media with its retry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/stores/auth', () => ({ getToken: async () => 'token' }));
vi.mock('./mediaTouch', () => ({ noteMediaCacheHit: () => {} }));

import { acquireDecryptedMediaBlobUrl, isMediaHeldLocally } from './mediaBlobCache';
import { holdMediaHead, MEDIA_HEAD_BYTES, setHeadFetchForTest } from './mediaHeadStore';
import { MEDIA_BODY_STALL_MS } from './mediaBodyReader';
import { mediaFailureCause, MediaUnreachableError } from './mediaErrors';
import { mediaRequestGate } from './requestGate';
import { BodyInterruptedError } from '$lib/mls-client/progressDeadline';
import { encryptMediaBuffer } from '$lib/mediaCrypto';
import { encryptSegmentedMedia } from '$lib/mediaSegmented';
import type { MediaRef } from '$lib/media';

const BASE = 'https://media.test';

beforeEach(() => {
  vi.stubGlobal('caches', undefined);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setHeadFetchForTest(null);
});

describe('a body that stalls after its first chunk', () => {
  it('is interrupted, frees the slot, and reaches the row as an unreachable media', async () => {
    vi.useFakeTimers();
    const { ciphertext, keyHex, ivHex } = await encryptMediaBuffer(new Uint8Array(64).buffer);
    const ref: MediaRef = {
      type: 'video',
      mediaId: 'stall-1',
      key: keyHex,
      iv: ivHex,
      mimeType: 'video/mp4',
      size: 64,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const stream = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new Uint8Array(ciphertext).subarray(0, 8)); // then nothing, for ever
          },
        });
        return new Response(stream);
      })
    );

    const outcome = acquireDecryptedMediaBlobUrl(ref, BASE).catch((e) => e);
    await vi.advanceTimersByTimeAsync(1);
    expect(mediaRequestGate.inFlightLarge, 'the body is in the large slot').toBe(1);

    await vi.advanceTimersByTimeAsync(MEDIA_BODY_STALL_MS + 1);
    const err = await outcome;
    expect(err).toBeInstanceOf(MediaUnreachableError);
    expect(err.cause).toBeInstanceOf(BodyInterruptedError);
    expect(mediaFailureCause(err)).toBe('unreachable');
    expect(mediaRequestGate.inFlight).toBe(0);
    expect(mediaRequestGate.inFlightLarge).toBe(0);
  });
});

describe('isMediaHeldLocally', () => {
  const ref = {
    type: 'video',
    mediaId: 'held-1',
    key: '',
    iv: '',
    mimeType: 'video/mp4',
    size: 1,
  } as MediaRef;
  const withCached = (body: Uint8Array<ArrayBuffer>, length: string | null) => {
    const headers: Record<string, string> = length === null ? {} : { 'Content-Length': length };
    vi.stubGlobal('caches', {
      open: async () => ({ match: async () => new Response(body, { headers }) }),
    });
  };

  it('does not count a zero-byte cached body as held, as fetchCiphertext does not', async () => {
    withCached(new Uint8Array(0), '0');
    expect(await isMediaHeldLocally(ref, BASE)).toBe(false);
    withCached(new Uint8Array(0), null);
    expect(await isMediaHeldLocally(ref, BASE)).toBe(false);
  });

  it('counts a cached body with bytes as held', async () => {
    withCached(new Uint8Array(4), '4');
    expect(await isMediaHeldLocally(ref, BASE)).toBe(true);
    withCached(new Uint8Array(4), null);
    expect(await isMediaHeldLocally(ref, BASE)).toBe(true);
  });
});

describe('the rest of a media whose head is held', () => {
  it('keeps its slot while the ranged body arrives, and joins it to the head', async () => {
    const plain = new Uint8Array(MEDIA_HEAD_BYTES + 50_000).map((_, i) => (i * 13) & 0xff);
    const { ciphertext, keyHex, ivHex } = await encryptSegmentedMedia(plain.buffer);
    const all = new Uint8Array(ciphertext);
    setHeadFetchForTest(async () => all.slice(0, MEDIA_HEAD_BYTES));
    const hold = holdMediaHead('head-1', BASE);
    const ref: MediaRef = {
      type: 'video',
      mediaId: 'head-1',
      key: keyHex,
      iv: ivHex,
      mimeType: 'video/mp4',
      size: plain.byteLength,
      encoding: 'segmented-v1',
    };
    const rest = all.slice(MEDIA_HEAD_BYTES);
    let finish!: () => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const range = (init.headers as Record<string, string>).Range;
        expect(range).toBe(`bytes=${MEDIA_HEAD_BYTES}-`);
        const stream = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(rest.subarray(0, 100));
            finish = () => {
              c.enqueue(rest.subarray(100));
              c.close();
            };
          },
        });
        return new Response(stream, {
          status: 206,
          headers: { 'Content-Range': `bytes ${MEDIA_HEAD_BYTES}-${all.length - 1}/${all.length}` },
        });
      })
    );

    const load = acquireDecryptedMediaBlobUrl(ref, BASE);
    await vi.waitFor(() => expect(finish).toBeDefined());
    await Promise.resolve();
    expect(mediaRequestGate.inFlightLarge, 'head is in, rest still arriving: slot held').toBe(1);

    finish();
    await load;
    expect(mediaRequestGate.inFlight).toBe(0);
    hold.release();
  });
});
