// @vitest-environment happy-dom
/**
 * A video over the upload ceiling is prepared by the composer BEFORE the queue is handed anything
 * (report of a 1 GB, 15-minute teaser: "the post could not be saved on this device"). The queue
 * persists raw files whole; it must never be asked to hold one the server could not take.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import CreatePostForm from './CreatePostForm.svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';
import { m } from '$lib/paraglide/messages';
import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { holdPostComposerMedia } from '$lib/posts/postComposerDraft';
import { MediaService } from '$lib/media';
import { VideoPrepareError } from '$lib/video/prepareVideoForUpload';

vi.mock('$lib/moderation/muteCheck', () => ({ assertNotMuted: () => Promise.resolve() }));
vi.mock('$lib/forms/api', () => ({ getForms: () => Promise.resolve([]) }));
const enqueuePost = vi.hoisted(() => vi.fn((..._args: unknown[]) => Promise.resolve()));
vi.mock('$lib/posts/publishQueue/publishQueue.svelte', () => ({ enqueuePost }));
const prepareForQueue = vi.hoisted(() => vi.fn());
vi.mock('$lib/posts/publishQueue/prepareForQueue', () => ({ prepareForQueue }));
vi.mock('$lib/associations/api', async (orig) => ({
  ...(await orig<typeof import('$lib/associations/api')>()),
  listLinkableValidatedCalendarEvents: () => Promise.resolve([]),
}));
vi.mock('$lib/posts/postIdentity', async (orig) => ({
  ...(await orig<typeof import('$lib/posts/postIdentity')>()),
  listPostAsAssociations: () => Promise.resolve([]),
  listLiveAssociations: () => Promise.resolve([]),
}));
vi.mock('$lib/posts/api', async (orig) => ({
  ...(await orig<typeof import('$lib/posts/api')>()),
  createPost: vi.fn(),
  getReelLimits: () =>
    Promise.resolve({
      maxDurationMs: 90_000,
      chatMaxDurationMs: 60_000,
      maxAspectRatio: 0.8,
      retentionDays: 365,
      warningWindowDays: 7,
    }),
}));
const pickedDuration = vi.hoisted(() => ({ ms: null as number | null }));
vi.mock('$lib/reels/videoDuration', () => ({
  readVideoMetadata: () =>
    Promise.resolve({ durationMs: pickedDuration.ms, width: null, height: null }),
}));
vi.mock('$lib/components/reels/CameraOverlay.svelte', async () => ({
  default: (await import('../reels/CameraOverlayStub.test-helper.svelte')).default,
}));

afterAll(adoptTransitionAnimations());

const mounted: Record<string, unknown>[] = [];
const CEILING = 100;

beforeEach(() => {
  localStorage.setItem('canari_saved_user', 'user-a');
  setCurrentUserId('user-a');
  enqueuePost.mockClear();
  prepareForQueue.mockReset();
  pickedDuration.ms = null;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(MediaService.prototype, 'uploadLimits').mockResolvedValue({
    maxBytes: CEILING + 10,
    maxPlaintextBytes: CEILING,
  });
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => 'blob:pick', revokeObjectURL: () => {} })
  );
});

afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  holdPostComposerMedia([]);
  document.body.innerHTML = '';
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function pickAndPublish(file: File | File[], settle = true) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  mounted.push(
    mount(CreatePostForm, { target, props: { onPostCreated: vi.fn(), onGoLive: vi.fn() } })
  );
  flushSync();
  await tick();
  const input = target.querySelector<HTMLInputElement>('input[accept="image/*,video/*"]')!;
  Object.defineProperty(input, 'files', { value: [file].flat(), configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
  for (let i = 0; i < 6; i++) await tick();
  [...target.querySelectorAll<HTMLButtonElement>('button')]
    .find((b) => b.textContent?.trim() === m.post_create_publish_button_label())!
    .click();
  if (settle) for (let i = 0; i < 12; i++) await tick();
  else for (let i = 0; i < 4; i++) await tick();
  return target;
}

const video = (bytes: number) => new File(['x'.repeat(bytes)], 'teaser.mp4', { type: 'video/mp4' });

describe('CreatePostForm - a video over the upload ceiling', () => {
  it('is prepared before the queue, which is handed the PREPARED bytes and their shape, never the raw file', async () => {
    const prepared = new File(['p'], 'teaser.mp4', { type: 'video/mp4; codecs="avc1.64001f"' });
    prepareForQueue.mockResolvedValue({
      file: prepared,
      dims: { width: 1280, height: 720 },
      durationMs: 900_000,
    });
    await pickAndPublish(video(CEILING + 1));
    expect(prepareForQueue).toHaveBeenCalledTimes(1);
    expect(enqueuePost).toHaveBeenCalledTimes(1);
    const [, post, files] = enqueuePost.mock.calls[0] as [
      string,
      { media: { size: number; prepared?: Record<string, unknown> }[] },
      File[],
    ];
    expect(files).toEqual([prepared]);
    expect(files[0].size).toBeLessThan(CEILING);
    expect(post.media[0].size).toBe(CEILING + 1);
    expect(post.media[0].prepared).toMatchObject({
      type: prepared.type,
      width: 1280,
      height: 720,
      durationMs: 900_000,
    });
  });

  it('a video within the ceiling is still queued raw, and nothing is prepared early', async () => {
    const raw = video(CEILING);
    await pickAndPublish(raw);
    expect(prepareForQueue).not.toHaveBeenCalled();
    const [, post, files] = enqueuePost.mock.calls[0] as [
      string,
      { media: { prepared?: unknown }[] },
      File[],
    ];
    expect(files[0]).toBe(raw);
    expect(post.media[0].prepared).toBeUndefined();
  });

  it('a trim chosen on a small video reaches the ONE preparation as its range, and the prepared clip is queued', async () => {
    const prepared = new File(['p'], 'clip.mp4', { type: 'video/mp4' });
    prepareForQueue.mockResolvedValue({ file: prepared, durationMs: 20_000 });
    vi.spyOn(MediaService.prototype, 'uploadLimits').mockResolvedValue({
      maxBytes: 60 * 1024 * 1024,
      maxPlaintextBytes: 50 * 1024 * 1024,
    });
    const small = video(10);
    const target = document.createElement('div');
    document.body.appendChild(target);
    mounted.push(
      mount(CreatePostForm, { target, props: { onPostCreated: vi.fn(), onGoLive: vi.fn() } })
    );
    flushSync();
    await tick();
    const input = target.querySelector<HTMLInputElement>('input[accept="image/*,video/*"]')!;
    Object.defineProperty(input, 'files', { value: [small], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    for (let i = 0; i < 6; i++) await tick();
    // The chip on the thumbnail opens the sheet on that very file.
    target.querySelector<HTMLButtonElement>('[data-trim-chip]')!.click();
    flushSync();
    await tick();
    const preview = document.querySelector(
      '[data-testid="video-trim-sheet"] video'
    ) as HTMLVideoElement;
    Object.defineProperty(preview, 'duration', { value: 60, configurable: true });
    preview.dispatchEvent(new Event('loadedmetadata'));
    flushSync();
    await tick();
    document
      .querySelector('[data-trim-handle="start"]')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true })
      );
    flushSync();
    await tick();
    [...document.querySelectorAll('button')]
      .find((b) => b.textContent?.trim() === m.video_trim_apply())!
      .click();
    flushSync();
    await tick();
    [...target.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.trim() === m.post_create_publish_button_label())!
      .click();
    for (let i = 0; i < 12; i++) await tick();
    expect(prepareForQueue).toHaveBeenCalledTimes(1);
    expect(prepareForQueue.mock.calls[0][5]).toEqual({ startSeconds: 10, endSeconds: 60 });
    const [, , files] = enqueuePost.mock.calls[0] as [string, unknown, File[]];
    expect(files).toEqual([prepared]);
  });

  it('a video the device cannot prepare says why, queues nothing, and keeps the composer', async () => {
    prepareForQueue.mockRejectedValue(new VideoPrepareError('unsupported', 'no encoder'));
    const target = await pickAndPublish(video(CEILING + 1));
    expect(enqueuePost).not.toHaveBeenCalled();
    expect(target.textContent).toContain(m.video_prepare_unsupported());
  });

  it('a cancel by the member is no failure: nothing queued, no error line', async () => {
    prepareForQueue.mockRejectedValue(new VideoPrepareError('aborted', 'stopped'));
    const target = await pickAndPublish(video(CEILING + 1));
    expect(enqueuePost).not.toHaveBeenCalled();
    expect(target.querySelector('[role="alert"]')).toBeNull();
  });

  it('the media are SNAPSHOT before the preparation: a removal or a pick during it changes nothing, and the raw file is never queued', async () => {
    const prepared = new File(['p'], 'teaser.mp4', { type: 'video/mp4' });
    let release!: (v: unknown) => void;
    prepareForQueue.mockImplementation(
      () => new Promise((resolve) => (release = () => resolve({ file: prepared })))
    );
    const photo = new File(['i'], 'photo.jpg', { type: 'image/jpeg' });
    const target = await pickAndPublish([video(CEILING + 1), photo], false);
    expect(prepareForQueue).toHaveBeenCalledTimes(1);
    // While preparing: no remove button is offered, and a pick is ignored.
    expect(
      target.querySelectorAll(`button[aria-label="${m.post_create_remove_image_label()}"]`)
    ).toHaveLength(0);
    const input = target.querySelector<HTMLInputElement>('input[accept="image/*,video/*"]')!;
    Object.defineProperty(input, 'files', {
      value: [new File(['z'], 'late.jpg', { type: 'image/jpeg' })],
      configurable: true,
    });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    release(undefined);
    for (let i = 0; i < 12; i++) await tick();
    expect(enqueuePost).toHaveBeenCalledTimes(1);
    const [, post, files] = enqueuePost.mock.calls[0] as [
      string,
      { media: { name: string; prepared?: unknown }[] },
      File[],
    ];
    expect(post.media.map((x) => x.name)).toEqual(['teaser.mp4', 'photo.jpg']);
    expect(post.media[0].prepared).toBeDefined();
    expect(post.media[1].prepared).toBeUndefined();
    expect(files).toEqual([prepared, photo]);
    expect(files.some((f) => f.size > CEILING)).toBe(false);
  });

  it('the cancel on the progress line aborts the signal the encoder was handed', async () => {
    let signal!: AbortSignal;
    prepareForQueue.mockImplementation(
      (_media: unknown, _file: File, onProgress: (f: number) => void, sig: AbortSignal) => {
        signal = sig;
        onProgress(0.3);
        return new Promise((_, reject) =>
          sig.addEventListener('abort', () => reject(new VideoPrepareError('aborted', 'stopped')))
        );
      }
    );
    const target = await pickAndPublish(video(CEILING + 1), false);
    expect(signal.aborted).toBe(false);
    target
      .querySelector<HTMLButtonElement>(`button[aria-label="${m.video_prepare_cancel()}"]`)!
      .click();
    for (let i = 0; i < 12; i++) await tick();
    expect(signal.aborted).toBe(true);
    expect(enqueuePost).not.toHaveBeenCalled();
    expect(target.querySelector('[role="alert"]')).toBeNull();
  });
  it('an over-long video is refused at pick from its duration alone: no thumbnail, nothing queued; an in-limit one passes', async () => {
    vi.mocked(MediaService.prototype.uploadLimits).mockResolvedValue({
      maxBytes: 110 * 1024 * 1024,
      maxPlaintextBytes: 100 * 1024 * 1024,
    });
    pickedDuration.ms = 33 * 60_000;
    let target = await pickAndPublish(video(5), true);
    expect(target.querySelectorAll('[role="listitem"]')).toHaveLength(0);
    expect(enqueuePost).not.toHaveBeenCalled();
    while (mounted.length) unmount(mounted.pop()!);
    document.body.innerHTML = '';
    pickedDuration.ms = 30 * 60_000;
    target = await pickAndPublish(video(5), true);
    expect(target.querySelectorAll('[role="listitem"]')).toHaveLength(1);
  });
});
