// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import VideoTrimSheet from './VideoTrimSheet.svelte';
import { getVideoTrim, setVideoTrim } from '$lib/video/videoTrim';

const MIB50 = 50 * 1024 * 1024;
const media = {
  uploadLimits: () => Promise.resolve({ maxBytes: MIB50, maxPlaintextBytes: MIB50 }),
};

beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});
let mounted: Record<string, unknown> | null = null;
afterEach(() => {
  if (mounted) void unmount(mounted);
  mounted = null;
  document.body.innerHTML = '';
});

const keyDown = async (el: Element, init: KeyboardEventInit) => {
  el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  flushSync();
  await tick();
};
const click = async (el: Element) => {
  (el as HTMLElement).click();
  flushSync();
  await tick();
};

/** Opens the sheet on a clip and fires the metadata the engine would read. */
async function open(duration: number, file = new File(['x'], 'long.mp4', { type: 'video/mp4' })) {
  const onClose = vi.fn();
  const onApplied = vi.fn();
  mounted = mount(VideoTrimSheet, {
    target: document.body,
    props: { file, media, onClose, onApplied },
  });
  await tick();
  const video = document.querySelector('video') as HTMLVideoElement;
  Object.defineProperty(video, 'duration', { value: duration, configurable: true });
  Object.defineProperty(video, 'videoWidth', { value: 1280, configurable: true });
  Object.defineProperty(video, 'videoHeight', { value: 720, configurable: true });
  video.dispatchEvent(new Event('loadedmetadata'));
  flushSync();
  await tick();
  return { file, onClose, onApplied };
}
const handle = (which: 'start' | 'end') =>
  document.querySelector(`[data-trim-handle="${which}"]`) as HTMLElement;

describe('VideoTrimSheet', () => {
  it('keeps the preview transparent until its first frame (no engine play glyph)', async () => {
    await open(600);
    const video = document.querySelector('video')!;
    expect(video.classList.contains('opacity-0')).toBe(true);
    video.dispatchEvent(new Event('loadeddata'));
    flushSync();
    expect(video.classList.contains('opacity-0')).toBe(false);
  });

  it('shows the kept duration and exposes two keyboard handles as sliders', async () => {
    await open(600);
    expect(document.querySelector('[data-testid="video-trim-duration"]')?.textContent).toContain(
      m.video_trim_duration({ kept: '10:00', total: '10:00' })
    );
    expect(handle('start').getAttribute('role')).toBe('slider');
    expect(handle('end').getAttribute('role')).toBe('slider');
    expect(handle('start').getAttribute('tabindex')).toBe('0');
  });

  it('arrow keys move the handles and the duration follows', async () => {
    await open(600);
    await keyDown(handle('start'), { key: 'ArrowRight', shiftKey: true });
    expect(handle('start').getAttribute('aria-valuenow')).toBe('10');
    await keyDown(handle('end'), { key: 'End' });
    await keyDown(handle('end'), { key: 'PageDown' });
    expect(handle('end').getAttribute('aria-valuenow')).toBe('590');
    expect(document.querySelector('[data-testid="video-trim-duration"]')?.textContent).toContain(
      m.video_trim_duration({ kept: '9:40', total: '10:00' })
    );
  });

  it('warns the clip is reduced while long, and stops warning once it fits', async () => {
    await open(582);
    expect(document.querySelector('[data-testid="video-trim-reduced"]')).not.toBeNull();
    // keep the last 60 s: Home on start then End/PageDown walk is long, jump by Shift steps
    for (let i = 0; i < 53; i++) {
      await keyDown(handle('start'), { key: 'PageUp' });
    }
    expect(handle('start').getAttribute('aria-valuenow')).toBe('530');
    expect(document.querySelector('[data-testid="video-trim-reduced"]')).toBeNull();
    expect(document.querySelector('[data-testid="video-trim-full"]')).not.toBeNull();
  });

  it('keeping the clip remembers the range on the file and closes', async () => {
    const { file, onApplied, onClose } = await open(600);
    await keyDown(handle('start'), { key: 'ArrowRight', shiftKey: true });
    await click(
      [...document.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === m.video_trim_apply()
      ) as HTMLElement
    );
    expect(getVideoTrim(file)).toEqual({ startSeconds: 10, endSeconds: 600 });
    expect(onApplied).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('"keep the whole video" clears an earlier trim', async () => {
    const file = new File(['x'], 'long.mp4', { type: 'video/mp4' });
    setVideoTrim(file, { startSeconds: 5, endSeconds: 50 });
    await open(100, file);
    expect(handle('start').getAttribute('aria-valuenow')).toBe('5');
    await click(
      [...document.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === m.video_trim_reset()
      ) as HTMLElement
    );
    expect(getVideoTrim(file)).toBeUndefined();
  });
});
