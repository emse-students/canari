import { beforeEach, describe, expect, it, vi } from 'vitest';
import { m } from '$lib/paraglide/messages';

const meta = vi.hoisted(() => ({ durationMs: null as number | null }));
vi.mock('$lib/reels/videoDuration', () => ({
  readVideoMetadata: () => Promise.resolve({ durationMs: meta.durationMs, width: 1, height: 1 }),
}));
vi.mock('$lib/media', () => ({
  looksLikeVideo: (f: File) => Promise.resolve(f.type.startsWith('video/')),
}));
const showToast = vi.hoisted(() => vi.fn());
vi.mock('$lib/stores/toast.svelte', () => ({ showToast }));

import { maxVideoMinutes, maxVideoSeconds, withoutOverLongVideos } from './videoDurationLimit';
import { budgetedVideoBitrate, AUDIO_BITRATE } from './videoEncodingPlan';

const MIB100 = 100 * 1024 * 1024;
const media = (max: number | null) => ({
  uploadLimits: () =>
    Promise.resolve(max === null ? null : { maxBytes: max, maxPlaintextBytes: max }),
});
const video = new File(['x'], 'v.mp4', { type: 'video/mp4' });

beforeEach(() => {
  showToast.mockClear();
  meta.durationMs = null;
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

describe('maxVideoSeconds', () => {
  it('is the exact point where the encoder plan starts refusing, about 23.8 minutes at 100 MiB', () => {
    const limit = maxVideoSeconds(MIB100);
    expect(maxVideoMinutes(MIB100)).toBe(23);
    expect(budgetedVideoBitrate(limit - 1, AUDIO_BITRATE, MIB100)).not.toBeNull();
    expect(budgetedVideoBitrate(limit + 1, AUDIO_BITRATE, MIB100)).toBeNull();
  });
  it('follows the live ceiling, never a constant', () => {
    expect(maxVideoMinutes(2 * MIB100)).toBe(47);
  });
});

describe('withoutOverLongVideos', () => {
  it('refuses a video longer than the ceiling allows, telling the limit computed from the ceiling', async () => {
    meta.durationMs = 25 * 60_000;
    expect(await withoutOverLongVideos([video], media(MIB100))).toEqual([]);
    expect(showToast).toHaveBeenCalledWith(m.video_pick_too_long({ minutes: 23 }));
  });
  it('lets a video within the limit through, whatever its weight', async () => {
    meta.durationMs = 20 * 60_000;
    const big = new File(['x'], 'big.mp4', { type: 'video/mp4' });
    Object.defineProperty(big, 'size', { value: 4 * 1024 ** 3 });
    expect(await withoutOverLongVideos([big], media(MIB100))).toEqual([big]);
    expect(showToast).not.toHaveBeenCalled();
  });
  it('lets through a video with no readable duration, a picture, and any file when no ceiling is known', async () => {
    const photo = new File(['i'], 'p.jpg', { type: 'image/jpeg' });
    expect(await withoutOverLongVideos([video, photo], media(MIB100))).toEqual([video, photo]);
    meta.durationMs = 99 * 60_000;
    expect(await withoutOverLongVideos([video], media(null))).toEqual([video]);
  });
  it('keeps the others when only one of several is too long', async () => {
    meta.durationMs = 30 * 60_000;
    const photo = new File(['i'], 'p.jpg', { type: 'image/jpeg' });
    expect(await withoutOverLongVideos([photo, video], media(MIB100))).toEqual([photo]);
  });
});
