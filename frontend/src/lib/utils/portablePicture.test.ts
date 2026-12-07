/**
 * A saved photo leaves portable: a still WebP becomes a JPEG (a PNG with transparency), everything
 * else is untouched, and a failed conversion is a typed error rather than the WebP.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PORTABLE_JPEG_QUALITY,
  PortablePictureError,
  isPhotoRef,
  toPortablePicture,
  type PictureEngine,
} from './portablePicture';

/** A RIFF/WEBP header with the given first chunk; `flags` is the VP8X flag byte. */
function webp(chunk: 'VP8 ' | 'VP8X' | 'VP8L', flags = 0, vp8l = 0): Blob {
  const bytes = new Uint8Array(40);
  bytes.set(
    [...'RIFF'].map((c) => c.charCodeAt(0)),
    0
  );
  bytes.set(
    [...'WEBP'].map((c) => c.charCodeAt(0)),
    8
  );
  bytes.set(
    [...chunk].map((c) => c.charCodeAt(0)),
    12
  );
  if (chunk === 'VP8X') bytes[20] = flags;
  if (chunk === 'VP8L') bytes[24] = vp8l;
  return new Blob([bytes], { type: 'image/webp' });
}

function engine(produced?: (type: string) => Blob | null): PictureEngine & {
  encode: ReturnType<typeof vi.fn>;
} {
  return {
    decode: vi.fn(async () => ({ width: 2, height: 2, close: vi.fn() }) as unknown as ImageBitmap),
    encode: vi.fn((_b: ImageBitmap, type: string) =>
      produced ? produced(type) : new Blob([new Uint8Array([1, 2])], { type })
    ),
  };
}

afterEach(() => vi.restoreAllMocks());

describe('toPortablePicture', () => {
  it('turns a still lossy webp into a jpeg at 0.92 and rewrites the extension', async () => {
    const e = engine();
    const out = await toPortablePicture(webp('VP8 '), 'holiday.webp', e);
    expect(out.fileName).toBe('holiday.jpg');
    expect(out.blob.type).toBe('image/jpeg');
    expect(e.encode.mock.calls[0][1]).toBe('image/jpeg');
    expect(e.encode.mock.calls[0][2]).toBe(PORTABLE_JPEG_QUALITY);
    expect(PORTABLE_JPEG_QUALITY).toBe(0.92);
  });

  it('turns a webp whose VP8X header declares alpha into a png', async () => {
    const out = await toPortablePicture(webp('VP8X', 0x10), 'logo.webp', engine());
    expect(out.fileName).toBe('logo.png');
    expect(out.blob.type).toBe('image/png');
  });

  it('turns a lossless VP8L webp with its alpha bit into a png, and without it a jpeg', async () => {
    expect((await toPortablePicture(webp('VP8L', 0, 0x10), 'a.webp', engine())).fileName).toBe(
      'a.png'
    );
    expect((await toPortablePicture(webp('VP8L', 0, 0), 'a.webp', engine())).fileName).toBe(
      'a.jpg'
    );
  });

  it('keeps an animated webp byte-identical, without decoding it', async () => {
    const e = engine();
    const input = webp('VP8X', 0x02);
    const out = await toPortablePicture(input, 'loop.webp', e);
    expect(out.blob).toBe(input);
    expect(out.fileName).toBe('loop.webp');
    expect(e.decode).not.toHaveBeenCalled();
  });

  it.each([
    ['jpeg', [0xff, 0xd8, 0xff, 0xe0]],
    ['png', [0x89, 0x50, 0x4e, 0x47]],
    ['gif', [0x47, 0x49, 0x46, 0x38]],
    ['unknown', [1, 2, 3, 4]],
  ])('leaves a %s untouched', async (_name, magic) => {
    const e = engine();
    const input = new Blob([new Uint8Array([...magic, ...Array.from({ length: 40 }, () => 0)])]);
    const out = await toPortablePicture(input, 'p.bin', e);
    expect(out.blob).toBe(input);
    expect(out.fileName).toBe('p.bin');
    expect(e.decode).not.toHaveBeenCalled();
  });

  it('throws a typed error, logged, when the decode fails - never the webp', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const e = engine();
    e.decode = vi.fn(async () => {
      throw new Error('bad');
    });
    const failure = await toPortablePicture(webp('VP8 '), 'x.webp', e).catch((err) => err);
    expect(failure).toBeInstanceOf(PortablePictureError);
    expect(failure.reason).toBe('undecodable');
    expect(error).toHaveBeenCalled();
  });

  it('throws a typed error when the engine encodes nothing or another type', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      toPortablePicture(
        webp('VP8 '),
        'x.webp',
        engine(() => null)
      )
    ).rejects.toMatchObject({ reason: 'no-encoder' });
    await expect(
      toPortablePicture(
        webp('VP8 '),
        'x.webp',
        engine(() => new Blob([new Uint8Array([1])], { type: 'image/png' }))
      )
    ).rejects.toMatchObject({ reason: 'no-encoder' });
  });
});

describe('isPhotoRef', () => {
  it('is true for a photo and false for an attachment, by the ref declared type', () => {
    expect(isPhotoRef({ type: 'image' })).toBe(true);
    expect(isPhotoRef({ type: 'file' })).toBe(false);
    expect(isPhotoRef({ type: 'video' })).toBe(false);
    expect(isPhotoRef(null)).toBe(false);
  });
});
