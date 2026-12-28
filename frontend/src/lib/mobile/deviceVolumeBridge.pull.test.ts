// @vitest-environment happy-dom
/**
 * THE PAGE PULLS THE DEVICE VOLUME WHEN IT ATTACHES, so a cold start at volume 0 (or a reload) never
 * waits for a key press: the shell's first push may come before the page listens, and is then lost.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ android: true, ios: false }));
vi.mock('$lib/utils/appVersion', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/appVersion')>()),
  isAndroidTauriRuntime: () => platform.android,
  isIosTauriRuntime: () => platform.ios,
}));

function shell(post: () => void = () => {}) {
  const pullMediaVolume = vi.fn(post);
  Object.defineProperty(window, 'canariAudio', { configurable: true, value: { pullMediaVolume } });
  return pullMediaVolume;
}

describe('page attaches after native', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
    platform.android = true;
    platform.ios = false;
  });
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).canariAudio;
    vi.restoreAllMocks();
  });

  async function fresh() {
    const { videoSound } = await import('$lib/stores/videoSound.svelte');
    return { videoSound, ...(await import('./deviceVolumeBridge')) };
  }

  it('the attach posts the pull, and the shell answers with the event the page already listens for', async () => {
    // The Android shell answers `pullMediaVolume` with a `canari-device-volume` event, as iOS does.
    const ask = shell(() =>
      window.dispatchEvent(new CustomEvent('canari-device-volume', { detail: { volume: 0 } }))
    );
    const { videoSound, attachDeviceVolumeBridge } = await fresh();
    expect(videoSound.deviceVolume).toBeNull();
    const detach = attachDeviceVolumeBridge();
    expect(ask).toHaveBeenCalled();
    expect(videoSound.deviceVolume).toBe(0);
    expect(videoSound.effectiveMuted).toBe(true);
    detach();
  });

  it('a throwing post and a missing bridge return false and say so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { videoSound, pullDeviceVolume } = await fresh();
    shell(() => {
      throw new Error('boom');
    });
    expect(pullDeviceVolume()).toBe(false);
    delete (window as unknown as Record<string, unknown>).canariAudio;
    expect(pullDeviceVolume()).toBe(false);
    expect(videoSound.deviceVolume).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('off Android the shell is never asked', async () => {
    platform.android = false;
    const ask = shell();
    const { pullDeviceVolume } = await fresh();
    expect(pullDeviceVolume()).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('iOS pull is a message the shell answers with an event', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
    platform.android = false;
    platform.ios = true;
  });
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).webkit;
    vi.restoreAllMocks();
  });

  function iosShell(postMessage: (body: unknown) => void) {
    const spy = vi.fn(postMessage);
    Object.defineProperty(window, 'webkit', {
      configurable: true,
      value: { messageHandlers: { canariDeviceVolume: { postMessage: spy } } },
    });
    return spy;
  }

  it('attach posts one pull, and the shell answer (an event) is taken', async () => {
    iosShell(() => {
      window.dispatchEvent(new CustomEvent('canari-device-volume', { detail: { volume: 0 } }));
    });
    const { videoSound } = await import('$lib/stores/videoSound.svelte');
    const { attachDeviceVolumeBridge } = await import('./deviceVolumeBridge');
    const detach = attachDeviceVolumeBridge();
    expect(videoSound.deviceVolume).toBe(0);
    expect(videoSound.effectiveMuted).toBe(true);
    detach();
  });

  it('posts the pull message once per ask', async () => {
    const post = iosShell(() => {});
    const { pullDeviceVolume } = await import('./deviceVolumeBridge');
    expect(pullDeviceVolume()).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('pull');
  });

  it('a missing handler and a throwing one say so and leave null', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { videoSound } = await import('$lib/stores/videoSound.svelte');
    const { pullDeviceVolume } = await import('./deviceVolumeBridge');
    expect(pullDeviceVolume()).toBe(false);
    iosShell(() => {
      throw new Error('boom');
    });
    expect(pullDeviceVolume()).toBe(false);
    expect(videoSound.deviceVolume).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('re-pulls on a video play and on return to view, and says an absent handler once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { attachDeviceVolumeBridge } = await import('./deviceVolumeBridge');
    const detach = attachDeviceVolumeBridge();
    // The handler appears only after the first pull (a cold launch): the later pulls reach it.
    const post = iosShell(() => {});
    const video = document.createElement('video');
    document.body.appendChild(video);
    video.dispatchEvent(new Event('play'));
    expect(post).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(post).toHaveBeenCalledTimes(2);
    detach();
    video.dispatchEvent(new Event('play'));
    expect(post).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    video.remove();
  });
});
