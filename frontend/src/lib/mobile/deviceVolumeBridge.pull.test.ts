// @vitest-environment happy-dom
/**
 * THE PAGE PULLS THE DEVICE VOLUME WHEN IT ATTACHES, so a cold start at volume 0 (or a reload) never
 * waits for a key press: the shell's first push may come before the page listens, and is then lost.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ android: true }));
vi.mock('$lib/utils/appVersion', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/appVersion')>()),
  isAndroidTauriRuntime: () => platform.android,
}));

function shell(answer: () => number) {
  const mediaVolume = vi.fn(answer);
  Object.defineProperty(window, 'canariAudio', { configurable: true, value: { mediaVolume } });
  return mediaVolume;
}

describe('page attaches after native', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
    platform.android = true;
  });
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).canariAudio;
    vi.restoreAllMocks();
  });

  async function fresh() {
    const { videoSound } = await import('$lib/stores/videoSound.svelte');
    return { videoSound, ...(await import('./deviceVolumeBridge')) };
  }

  it('a shell already at volume 0 is known at attach, with no event ever sent', async () => {
    shell(() => 0);
    const { videoSound, attachDeviceVolumeBridge } = await fresh();
    expect(videoSound.deviceVolume).toBeNull();
    const detach = attachDeviceVolumeBridge();
    expect(videoSound.deviceVolume).toBe(0);
    expect(videoSound.effectiveMuted).toBe(true);
    detach();
  });

  it('an unreadable answer, a throw and a missing bridge leave null and say so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { videoSound, pullDeviceVolume } = await fresh();
    shell(() => -1);
    expect(pullDeviceVolume()).toBe(false);
    shell(() => {
      throw new Error('boom');
    });
    expect(pullDeviceVolume()).toBe(false);
    delete (window as unknown as Record<string, unknown>).canariAudio;
    expect(pullDeviceVolume()).toBe(false);
    expect(videoSound.deviceVolume).toBeNull();
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('off Android the shell is never asked', async () => {
    platform.android = false;
    const ask = shell(() => 0);
    const { pullDeviceVolume } = await fresh();
    expect(pullDeviceVolume()).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });
});
