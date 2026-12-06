/**
 * A MEDIA SLOT IS HELD TO THE LAST BYTE OF THE BODY (owner, 2026-12-06: scrolling back up a
 * conversation, the media load badly and videos slow it all down).
 *
 * The gate used to release its slot at the response HEAD, so a body in transfer held none: a 40 MB
 * clip and ten photos all streamed at once on a narrow link and the photos finished with the clip.
 * The whole-blob read now happens INSIDE the slot, which is what makes "one large body at a time"
 * a bound on transfers and not on response heads.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';

vi.mock('$lib/stores/auth', () => ({ getToken: async () => 'token' }));
vi.mock('./mediaTouch', () => ({ noteMediaCacheHit: () => {} }));

import { acquireDecryptedMediaBlobUrl } from './mediaBlobCache';
import { mediaRequestGate } from './requestGate';
import { encryptMediaBuffer } from '$lib/mediaCrypto';
import type { MediaRef } from '$lib/media';

const BASE = 'https://media.test';
let n = 0;

async function sealed(
  type: 'image' | 'video'
): Promise<{ ref: MediaRef; ciphertext: ArrayBuffer }> {
  const { ciphertext, keyHex, ivHex } = await encryptMediaBuffer(new Uint8Array([1, 2, 3]).buffer);
  n += 1;
  return {
    ref: {
      type,
      mediaId: `slot${n}`,
      key: keyHex,
      iv: ivHex,
      mimeType: type === 'video' ? 'video/mp4' : 'image/jpeg',
      size: 3,
    },
    ciphertext,
  };
}

beforeEach(() => {
  vi.stubGlobal('caches', undefined);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the slot of a whole-blob download', () => {
  it('stays taken while the body is still arriving, and is freed when it has', async () => {
    const { ref, ciphertext } = await sealed('video');
    let finishBody!: () => void;
    const body = new Promise<ArrayBuffer>((resolve) => (finishBody = () => resolve(ciphertext)));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: () => body }) as unknown as Response)
    );

    const load = acquireDecryptedMediaBlobUrl(ref, BASE);
    await vi.waitFor(() => expect(mediaRequestGate.inFlight).toBe(1));
    // The response head is in, the body is not: the large lane is still occupied.
    await Promise.resolve();
    expect(mediaRequestGate.inFlightLarge).toBe(1);

    finishBody();
    await load;
    expect(mediaRequestGate.inFlight).toBe(0);
    expect(mediaRequestGate.inFlightLarge).toBe(0);
  });

  it('a second video waits for the first one s body, while a picture does not wait for either', async () => {
    const clipA = await sealed('video');
    const clipB = await sealed('video');
    const photo = await sealed('image');
    let finishA!: () => void;
    const bodies = new Map<string, Promise<ArrayBuffer>>([
      [
        clipA.ref.mediaId,
        new Promise<ArrayBuffer>((resolve) => (finishA = () => resolve(clipA.ciphertext))),
      ],
      [clipB.ref.mediaId, Promise.resolve(clipB.ciphertext)],
      [photo.ref.mediaId, Promise.resolve(photo.ciphertext)],
    ]);
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const id = url.split('/').pop()!;
        asked.push(id);
        return { ok: true, status: 200, arrayBuffer: () => bodies.get(id)! } as unknown as Response;
      })
    );

    const a = acquireDecryptedMediaBlobUrl(clipA.ref, BASE);
    await vi.waitFor(() => expect(asked).toContain(clipA.ref.mediaId));
    const b = acquireDecryptedMediaBlobUrl(clipB.ref, BASE);
    const p = acquireDecryptedMediaBlobUrl(photo.ref, BASE);
    await p;
    expect(asked, 'the photo went through; the second clip is still queued').toEqual([
      clipA.ref.mediaId,
      photo.ref.mediaId,
    ]);

    finishA();
    await Promise.all([a, b]);
    expect(asked).toEqual([clipA.ref.mediaId, photo.ref.mediaId, clipB.ref.mediaId]);
  });
});
