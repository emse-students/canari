/**
 * Saving a reel: the decrypted video goes to the phone's gallery on a phone build and to the
 * download elsewhere, the cache hold is always given back, and the outcome is typed.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  canSaveVideo,
  pictureFileName,
  reelFileName,
  saveReel,
  savedVideoType,
  type SaveReelDeps,
} from './saveReel';
import type { SaveableReel } from '$lib/reels/saveReel';

vi.mock('$lib/utils/apiUrl', () => ({ mediaUrl: () => 'https://media.test' }));

const video = {
  type: 'video' as const,
  mediaId: 'm-1',
  key: 'k',
  iv: 'i',
  mimeType: 'video/mp4',
  size: 3,
};
const reel: SaveableReel = {
  id: '0123456789abcdef',
  createdAt: '2026-10-01T09:00:00Z',
  media: [video],
};

function deps(native: boolean): SaveReelDeps {
  return {
    acquire: vi.fn(async () => 'blob:reel'),
    release: vi.fn(),
    readBlob: vi.fn(async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'video/mp4' })),
    hasNativeGallery: () => native,
    saveToGallery: vi.fn(async () => 'saved' as const),
    saveBlobAs: vi.fn(async () => true),
    portablePicture: vi.fn(async (blob: Blob, name: string) => ({
      blob,
      fileName: name.replace(/\.webp$/, '.jpg'),
    })),
  };
}

describe('saveReel', () => {
  it('gives a phone build the video for its gallery, under the reel name', async () => {
    const d = deps(true);
    expect(await saveReel(reel, d)).toBe('saved');
    expect(d.acquire).toHaveBeenCalledWith(video, 'https://media.test');
    const [given, name, mime] = vi.mocked(d.saveToGallery).mock.calls[0];
    expect(mime).toBe('video/mp4');
    expect(new Uint8Array(await given.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(name).toBe('canari-reel-2026-10-01-01234567.mp4');
    expect(d.release).toHaveBeenCalledWith(video);
  });

  it('reads the video from `images` when the row carries no `media` (an older server)', async () => {
    const d = deps(true);
    const legacy: SaveableReel = { id: reel.id, createdAt: reel.createdAt, images: [video] };
    expect(await saveReel(legacy, d)).toBe('saved');
    expect(d.acquire).toHaveBeenCalledWith(video, 'https://media.test');
  });

  it('refuses a row with no video at all, as a GalleryError and not a TypeError', async () => {
    const none: SaveableReel = { id: reel.id, createdAt: reel.createdAt };
    await expect(saveReel(none, deps(true))).rejects.toThrow(/carries no video/);
  });

  it('downloads it everywhere else', async () => {
    const d = deps(false);
    expect(await saveReel(reel, d)).toBe('downloaded');
    expect(d.saveToGallery).not.toHaveBeenCalled();
  });

  it('passes on a refusal, and gives the hold back when the save throws', async () => {
    const refused = deps(true);
    vi.mocked(refused.saveToGallery).mockResolvedValueOnce('denied');
    expect(await saveReel(reel, refused)).toBe('denied');

    const failing = deps(true);
    vi.mocked(failing.saveToGallery).mockRejectedValueOnce(new Error('disk'));
    await expect(saveReel(reel, failing)).rejects.toThrow('disk');
    expect(failing.release).toHaveBeenCalledTimes(1);
  });
});

describe('reelFileName', () => {
  it('names the day and a short id', () => {
    expect(reelFileName(reel)).toBe('canari-reel-2026-10-01-01234567.mp4');
  });
});

describe('a feed video saved from the viewer keeps its own type', () => {
  const mov = { ...video, mimeType: 'video/quicktime' };
  const feedVideo: SaveableReel = { ...reel, kind: 'post', media: [mov] };

  it('is not called a reel, and takes its extension from its mime type', () => {
    expect(reelFileName(feedVideo)).toBe('canari-video-2026-10-01-01234567.mov');
    expect(reelFileName({ ...feedVideo, media: [{ ...video, mimeType: 'video/webm' }] })).toBe(
      'canari-video-2026-10-01-01234567.webm'
    );
    expect(reelFileName({ ...feedVideo, media: [{ ...video, mimeType: 'video/mp4' }] })).toBe(
      'canari-video-2026-10-01-01234567.mp4'
    );
  });

  it('defaults to mp4 for a type it does not know', () => {
    expect(savedVideoType('application/octet-stream')).toEqual({ ext: 'mp4', mime: 'video/mp4' });
    expect(savedVideoType(undefined).ext).toBe('mp4');
    expect(savedVideoType('video/webm; codecs=vp9').ext).toBe('webm');
  });

  it('hands the native gallery the real mime type', async () => {
    const d = deps(true);
    await saveReel(feedVideo, d);
    expect(vi.mocked(d.saveToGallery).mock.calls[0].slice(1)).toEqual([
      'canari-video-2026-10-01-01234567.mov',
      'video/quicktime',
    ]);
  });

  it('is not offered on iOS when it is a WebM, and offered everywhere else', () => {
    const webm: SaveableReel = { ...feedVideo, media: [{ ...video, mimeType: 'video/webm' }] };
    expect(canSaveVideo(webm, true)).toBe(false);
    expect(canSaveVideo(webm, false)).toBe(true);
    expect(canSaveVideo(feedVideo, true)).toBe(true);
    expect(canSaveVideo(reel, true)).toBe(true);
  });
});

describe('a video of a carousel saved from the viewer (owner, 2026-11-06)', () => {
  const picture = { ...video, type: 'image' as const, mediaId: 'p-1', mimeType: 'image/webp' };
  const second = { ...video, mediaId: 'm-2', mimeType: 'video/quicktime' };
  const carousel: SaveableReel = { ...reel, kind: 'post', media: [picture, second] };

  it('saves the VISIBLE media, never the first', async () => {
    const d = deps(true);
    await saveReel({ ...carousel, mediaIndex: 1 }, d);
    expect(d.acquire).toHaveBeenCalledWith(second, 'https://media.test');
    expect(vi.mocked(d.saveToGallery).mock.calls[0].slice(1)).toEqual([
      'canari-video-2026-10-01-01234567-2.mov',
      'video/quicktime',
    ]);
    expect(d.release).toHaveBeenCalledWith(second);
  });

  it('names each video by its place, so two of one post differ', () => {
    expect(reelFileName({ ...carousel, mediaIndex: 1 })).toBe(
      'canari-video-2026-10-01-01234567-2.mov'
    );
    expect(reelFileName(reel)).toBe('canari-reel-2026-10-01-01234567.mp4');
  });

  it('reads the iOS WebM rule off the visible media', () => {
    const webm = { ...video, mimeType: 'video/webm' };
    expect(canSaveVideo({ ...carousel, media: [second, webm], mediaIndex: 1 }, true)).toBe(false);
    expect(canSaveVideo({ ...carousel, media: [second, webm], mediaIndex: 0 }, true)).toBe(true);
  });
});

describe('a picture saved from the viewer (owner, 2026-11-26)', () => {
  const picture = {
    type: 'image' as const,
    mediaId: 'p-1',
    key: 'k',
    iv: 'i',
    mimeType: 'image/webp',
    size: 3,
  };

  it('is downloaded through saveBlobAs even on a phone build: only a video has the gallery path', async () => {
    const d = deps(true);
    const out = await saveReel({ ...reel, media: [picture] }, d);
    expect(out).toBe('downloaded');
    expect(d.saveToGallery).not.toHaveBeenCalled();
    expect(vi.mocked(d.saveBlobAs).mock.calls[0][1]).toBe('canari-photo-2026-10-01-01234567.jpg');
    expect(d.portablePicture).toHaveBeenCalledTimes(1);
    expect(d.release).toHaveBeenCalledWith(picture);
  });

  it('keeps the name it was posted under, as the lightbox Download did', () => {
    expect(pictureFileName({ ...reel, media: [{ ...picture, fileName: 'holiday.png' }] })).toBe(
      'holiday.png'
    );
  });

  it('takes the visible picture of a carousel, numbered by its place', async () => {
    const d = deps(false);
    await saveReel({ ...reel, media: [video, picture], mediaIndex: 1 }, d);
    expect(vi.mocked(d.saveBlobAs).mock.calls[0][1]).toBe('canari-photo-2026-10-01-01234567-2.jpg');
  });

  it('hands the portable file, not the stored one, to the save', async () => {
    const d = deps(false);
    const portable = new Blob([new Uint8Array([9])], { type: 'image/jpeg' });
    vi.mocked(d.portablePicture).mockResolvedValue({ blob: portable, fileName: 'x.jpg' });
    await saveReel({ ...reel, media: [picture] }, d);
    expect(vi.mocked(d.saveBlobAs).mock.calls[0]).toEqual([portable, 'x.jpg']);
  });

  it('saves NOTHING when the conversion fails, and still gives the cache hold back', async () => {
    const d = deps(false);
    vi.mocked(d.portablePicture).mockRejectedValue(new Error('undecodable'));
    await expect(saveReel({ ...reel, media: [picture] }, d)).rejects.toThrow('undecodable');
    expect(d.saveBlobAs).not.toHaveBeenCalled();
    expect(d.release).toHaveBeenCalledWith(picture);
  });

  it('never converts a video', async () => {
    const d = deps(false);
    await saveReel(reel, d);
    expect(d.portablePicture).not.toHaveBeenCalled();
  });
});
