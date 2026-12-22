// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEVICE_VOLUME_EVENT, parseDeviceVolume } from './deviceVolumeBridge';

describe('parseDeviceVolume', () => {
  it('takes a fraction in [0, 1] and nothing else', () => {
    expect(parseDeviceVolume({ volume: 0 })).toBe(0);
    expect(parseDeviceVolume({ volume: 0.4 })).toBe(0.4);
    expect(parseDeviceVolume({ volume: 1 })).toBe(1);
    expect(parseDeviceVolume({ volume: -0.1 })).toBeNull();
    expect(parseDeviceVolume({ volume: 1.5 })).toBeNull();
    expect(parseDeviceVolume({ volume: '0' })).toBeNull();
    expect(parseDeviceVolume({ volume: NaN })).toBeNull();
    expect(parseDeviceVolume({})).toBeNull();
    expect(parseDeviceVolume(null)).toBeNull();
    expect(parseDeviceVolume(0)).toBeNull();
  });
});

describe('the bridge and the store', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });
  afterEach(() => localStorage.clear());

  async function fresh() {
    const { videoSound } = await import('$lib/stores/videoSound.svelte');
    const bridge = await import('./deviceVolumeBridge');
    return { videoSound, ...bridge };
  }
  const send = (detail: unknown) =>
    window.dispatchEvent(new CustomEvent(DEVICE_VOLUME_EVENT, { detail }));

  it('a device at volume 0 reads as muted, and never writes the reader choice', async () => {
    const { videoSound, attachDeviceVolumeBridge: attach } = await fresh();
    videoSound.setMuted(false);
    const stored = localStorage.getItem('canari-video-sound');
    const detach = attach();
    expect(videoSound.deviceVolume).toBeNull();
    expect(videoSound.effectiveMuted).toBe(false);
    send({ volume: 0 });
    expect(videoSound.effectiveMuted).toBe(true);
    expect(videoSound.muted, "the reader's answer is untouched").toBe(false);
    expect(localStorage.getItem('canari-video-sound')).toBe(stored);
    send({ volume: 0.3 });
    expect(videoSound.effectiveMuted, 'the reader answer comes back').toBe(false);
    detach();
  });

  it('a reader mute stays muted at any device volume', async () => {
    const { videoSound, attachDeviceVolumeBridge: attach } = await fresh();
    const detach = attach();
    send({ volume: 0.8 });
    expect(videoSound.muted).toBe(true);
    expect(videoSound.effectiveMuted).toBe(true);
    detach();
  });

  it('an unusable event is ignored with a warning, and a detached bridge hears nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { videoSound, attachDeviceVolumeBridge: attach } = await fresh();
    const detach = attach();
    send({ volume: 'loud' });
    expect(videoSound.deviceVolume).toBeNull();
    expect(warn).toHaveBeenCalled();
    detach();
    send({ volume: 0 });
    expect(videoSound.deviceVolume).toBeNull();
    warn.mockRestore();
  });
});
