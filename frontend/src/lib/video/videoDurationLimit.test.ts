import { beforeEach, describe, expect, it, vi } from 'vitest';
import { m } from '$lib/paraglide/messages';

const meta = vi.hoisted(() => ({
  durationMs: null as number | null,
  width: 1280 as number | null,
  height: 720 as number | null,
}));
vi.mock('$lib/reels/videoDuration', () => ({
  readVideoMetadata: () =>
    Promise.resolve({ durationMs: meta.durationMs, width: meta.width, height: meta.height }),
}));
vi.mock('$lib/media', () => ({
  looksLikeVideo: (f: File) => Promise.resolve(f.type.startsWith('video/')),
}));
const showToast = vi.hoisted(() => vi.fn());
vi.mock('$lib/stores/toast.svelte', () => ({ showToast }));

import {
  maxVideoMinutes,
  maxVideoSeconds,
  vetPickedFiles,
  warnLowerQuality,
  withoutOverLongVideos,
} from './videoDurationLimit';
import { rememberPreparedAtPick } from './preparedAtPick';
import { budgetedVideoBitrate, AUDIO_BITRATE } from './videoEncodingPlan';

const MIB100 = 100 * 1024 * 1024;
const media = (max: number | null) => ({
  uploadLimits: () =>
    Promise.resolve(max === null ? null : { maxBytes: max, maxPlaintextBytes: max }),
});
let warn: ReturnType<typeof vi.spyOn>;
const video = new File(['x'], 'v.mp4', { type: 'video/mp4' });

beforeEach(() => {
  showToast.mockClear();
  meta.durationMs = null;
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('maxVideoSeconds', () => {
  it('is the exact point where even a SILENT video stops fitting, about 31 minutes at 100 MiB', () => {
    const limit = maxVideoSeconds(MIB100);
    expect(maxVideoMinutes(MIB100)).toBe(31);
    expect(budgetedVideoBitrate(limit - 1, 0, MIB100)).not.toBeNull();
    expect(budgetedVideoBitrate(limit + 1, 0, MIB100)).toBeNull();
  });
  it('never refuses what the encoder would accept: no output with any audio cost fits beyond it, none refused inside it for a silent source', () => {
    const limit = maxVideoSeconds(MIB100);
    for (const audio of [0, AUDIO_BITRATE]) {
      expect(budgetedVideoBitrate(limit + 1, audio, MIB100)).toBeNull();
    }
    expect(budgetedVideoBitrate(limit - 1, 0, MIB100)).not.toBeNull();
  });
  it('follows the live ceiling, never a constant', () => {
    expect(maxVideoMinutes(2 * MIB100)).toBe(62);
  });
});

describe('withoutOverLongVideos', () => {
  it('refuses a video longer than the ceiling allows, telling the limit computed from the ceiling', async () => {
    meta.durationMs = 33 * 60_000;
    expect(await withoutOverLongVideos([video], media(MIB100))).toEqual([]);
    expect(showToast).toHaveBeenCalledWith(m.video_pick_too_long({ minutes: 31 }), 'error');
  });
  it('lets a video within the limit through, whatever its weight', async () => {
    meta.durationMs = 30 * 60_000;
    const big = new File(['x'], 'big.mp4', { type: 'video/mp4' });
    Object.defineProperty(big, 'size', { value: 4 * 1024 ** 3 });
    expect(await withoutOverLongVideos([big], media(MIB100))).toEqual([big]);
    expect(showToast).not.toHaveBeenCalled();
  });
  it('lets through a video with no readable duration, a picture, and any file when no ceiling is known', async () => {
    const photo = new File(['i'], 'p.jpg', { type: 'image/jpeg' });
    expect(await withoutOverLongVideos([video, photo], media(MIB100))).toEqual([video, photo]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('duration unreadable'));
    meta.durationMs = 99 * 60_000;
    expect(await withoutOverLongVideos([video], media(null))).toEqual([video]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no upload ceiling'));
  });
  it('keeps the others when only one of several is too long', async () => {
    meta.durationMs = 40 * 60_000;
    const photo = new File(['i'], 'p.jpg', { type: 'image/jpeg' });
    expect(await withoutOverLongVideos([photo, video], media(MIB100))).toEqual([photo]);
  });
});

describe('the lower-quality warning', () => {
  const MIB50 = 50 * 1024 * 1024;
  it('warns with the expected resolution when the budget forces the rung below 720p', async () => {
    meta.durationMs = 582_000;
    expect(await withoutOverLongVideos([video], media(MIB50))).toEqual([video]);
    expect(showToast).toHaveBeenCalledWith(m.video_pick_lower_quality({ resolution: 360 }), 'info');
  });
  it('stays silent when 720p fits (the same clip at 200 MiB, a short clip)', async () => {
    meta.durationMs = 582_000;
    await withoutOverLongVideos([video], media(200 * 1024 * 1024));
    meta.durationMs = 60_000;
    await withoutOverLongVideos([video], media(MIB50));
    expect(showToast).not.toHaveBeenCalled();
  });
  it('stays silent for a source that is simply small, or whose size is unreadable', async () => {
    meta.durationMs = 582_000;
    meta.width = 640;
    meta.height = 360;
    await withoutOverLongVideos([video], media(MIB50));
    meta.width = null;
    await withoutOverLongVideos([video], media(MIB50));
    expect(showToast).not.toHaveBeenCalled();
    meta.width = 1280;
    meta.height = 720;
  });
});

describe('warnLowerQuality', () => {
  it('shows ONE toast naming the lowest reduced resolution', () => {
    warnLowerQuality([
      { shortSide: 540, reduced: true },
      { shortSide: 360, reduced: true },
      { shortSide: 720, reduced: false },
    ]);
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(m.video_pick_lower_quality({ resolution: 360 }), 'info');
  });
  it('is silent when nothing was reduced', () => {
    warnLowerQuality([{ shortSide: 720, reduced: false }]);
    expect(showToast).not.toHaveBeenCalled();
  });
  it('a pick of two long videos toasts once', async () => {
    meta.durationMs = 582_000;
    await withoutOverLongVideos([video, video], media(50 * 1024 * 1024));
    expect(showToast).toHaveBeenCalledTimes(1);
  });
});

describe('a video the native picker already encoded', () => {
  it('is not planned again, so the pick never warns a second time', async () => {
    meta.durationMs = 582_000;
    const encoded = new File(['x'], 'e.mp4', { type: 'video/mp4' });
    rememberPreparedAtPick(
      {
        file: encoded,
        dims: { width: 640, height: 360 },
        durationMs: 582_000,
      } as Parameters<typeof rememberPreparedAtPick>[0],
      50 * 1024 * 1024
    );
    expect(await withoutOverLongVideos([encoded], media(50 * 1024 * 1024))).toEqual([encoded]);
    expect(showToast).not.toHaveBeenCalled();
  });
});

describe('vetPickedFiles (the conversation composer pick)', () => {
  it('passes a photo through untouched, never reading the ceiling', async () => {
    const photo = new File(['x'], 'p.jpg', { type: 'image/jpeg' });
    const uploadLimits = vi.fn();
    expect(await vetPickedFiles([photo], { uploadLimits })).toEqual([photo]);
    expect(uploadLimits).not.toHaveBeenCalled();
  });
  it('refuses an over-long video and says why', async () => {
    meta.durationMs = 60 * 60 * 1000;
    expect(await vetPickedFiles([video], media(MIB100))).toEqual([]);
    expect(showToast).toHaveBeenCalledTimes(1);
  });
  it('warns ONCE for a long video that will be reduced', async () => {
    meta.durationMs = 582_000;
    expect(await vetPickedFiles([video], media(50 * 1024 * 1024))).toEqual([video]);
    expect(showToast).toHaveBeenCalledTimes(1);
  });
});
