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
vi.mock('$lib/reels/videoDuration', () => ({
  readVideoMetadata: () => Promise.resolve({ durationMs: null, width: null, height: null }),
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

async function pickAndPublish(file: File) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  mounted.push(
    mount(CreatePostForm, { target, props: { onPostCreated: vi.fn(), onGoLive: vi.fn() } })
  );
  flushSync();
  await tick();
  const input = target.querySelector<HTMLInputElement>('input[accept="image/*,video/*"]')!;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
  [...target.querySelectorAll<HTMLButtonElement>('button')]
    .find((b) => b.textContent?.trim() === m.post_create_publish_button_label())!
    .click();
  for (let i = 0; i < 12; i++) await tick();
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
});
