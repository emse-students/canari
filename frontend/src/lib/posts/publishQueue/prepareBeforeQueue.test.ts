import { describe, expect, it, vi } from 'vitest';
import {
  RAW_QUEUE_FALLBACK_BYTES,
  prepareOversizedVideos,
  preparedShapeOf,
  rawQueueCeiling,
} from './prepareBeforeQueue';
import { setVideoTrim } from '$lib/video/videoTrim';
import { rememberPreparedAtPick } from '$lib/video/preparedAtPick';

const file = (bytes: number, type = 'video/mp4') =>
  new File(['x'.repeat(bytes)], 'a.mp4', { type });

describe('rawQueueCeiling', () => {
  it('is the served plaintext ceiling, else the server default', () => {
    expect(rawQueueCeiling({ maxPlaintextBytes: 7 })).toBe(7);
    expect(rawQueueCeiling(null)).toBe(RAW_QUEUE_FALLBACK_BYTES);
  });
});

describe('preparedShapeOf', () => {
  it('records the prepared file and only the facts that were measured', () => {
    const out = new File(['abc'], 'v.mp4', { type: 'video/mp4' });
    expect(preparedShapeOf({ file: out })).toEqual({ name: 'v.mp4', type: 'video/mp4', size: 3 });
    expect(
      preparedShapeOf({
        file: out,
        dims: { width: 1280, height: 720 },
        durationMs: 5,
        placeholder: 'ph',
      })
    ).toEqual({
      name: 'v.mp4',
      type: 'video/mp4',
      size: 3,
      width: 1280,
      height: 720,
      durationMs: 5,
      placeholder: 'ph',
    });
  });
});

describe('prepareOversizedVideos', () => {
  const isVideo = (f: File) => Promise.resolve(f.type.startsWith('video/'));

  it('prepares only a video over the ceiling, in order, and leaves the others to the queue', async () => {
    const big = file(11);
    const prepare = vi.fn(() => Promise.resolve({ file: new File(['p'], 'p.mp4') }));
    const out = await prepareOversizedVideos([file(10), big, file(50, 'image/jpeg')], {
      ceiling: 10,
      isVideo,
      prepare,
    });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledWith(big, 1);
    expect(out.map((o) => o?.file.name ?? null)).toEqual([null, 'p.mp4', null]);
  });

  it('prepares a TRIMMED video even under the ceiling, so the range reaches the encoder', async () => {
    const small = file(5);
    setVideoTrim(small, { startSeconds: 2, endSeconds: 8 });
    const untouched = file(5);
    const prepare = vi.fn(() => Promise.resolve({ file: new File(['p'], 'p.mp4') }));
    const out = await prepareOversizedVideos([small, untouched], { ceiling: 10, isVideo, prepare });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledWith(small, 0);
    expect(out.map((o) => o?.file.name ?? null)).toEqual(['p.mp4', null]);
  });

  it('a video the native picker encoded and the member then trimmed is prepared with its range, never queued whole', async () => {
    const picked = file(5);
    rememberPreparedAtPick({ file: picked, durationMs: 9 }, 10);
    setVideoTrim(picked, { startSeconds: 1, endSeconds: 4 });
    const prepare = vi.fn(() => Promise.resolve({ file: new File(['p'], 'p.mp4') }));
    const out = await prepareOversizedVideos([picked], { ceiling: 10, isVideo, prepare });
    expect(prepare).toHaveBeenCalledWith(picked, 0);
    expect(out[0]?.file.name).toBe('p.mp4');
  });

  it('sniffs by the bytes: a video typed empty is still prepared', async () => {
    const prepare = vi.fn(() => Promise.resolve({ file: new File(['p'], 'p.mp4') }));
    const out = await prepareOversizedVideos([file(11, '')], {
      ceiling: 10,
      isVideo: () => Promise.resolve(true),
      prepare,
    });
    expect(out[0]).not.toBeNull();
  });

  it('lets a preparation failure through: nothing is queued from a half-prepared set', async () => {
    const prepare = vi.fn(() => Promise.reject(new Error('boom')));
    await expect(
      prepareOversizedVideos([file(11)], { ceiling: 10, isVideo, prepare })
    ).rejects.toThrow('boom');
  });
});

describe('prepareOversizedVideos - a video the native picker already encoded', () => {
  it('is handed over as prepared and never encoded a second time', async () => {
    const out = new File(['abc'], 'v.mp4', { type: 'video/mp4' });
    rememberPreparedAtPick(
      { file: out, dims: { width: 1280, height: 720 }, durationMs: 216_000 },
      1
    );
    const prepare = vi.fn();
    const result = await prepareOversizedVideos([out], {
      ceiling: 1,
      isVideo: async () => true,
      prepare,
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(result).toEqual([
      {
        file: out,
        prepared: {
          name: 'v.mp4',
          type: 'video/mp4',
          size: 3,
          width: 1280,
          height: 720,
          durationMs: 216_000,
        },
      },
    ]);
  });

  it('under the ceiling a video the picker encoded is still not left raw for the runner to redo', async () => {
    const out = new File(['abc'], 'v.mp4', { type: 'video/mp4' });
    rememberPreparedAtPick({ file: out }, 1_000_000);
    const result = await prepareOversizedVideos([out], {
      ceiling: 1_000_000,
      isVideo: async () => true,
      prepare: vi.fn(),
    });
    expect(result[0]?.file).toBe(out);
  });
});
