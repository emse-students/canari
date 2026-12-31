import { describe, expect, it, vi } from 'vitest';
import {
  memoryAllows,
  nativeTranscriptionAvailable,
  nativeTranscriptionDeps,
  voiceTranscriptionAvailable,
} from './voiceTranscriptionDeps';

describe('memoryAllows', () => {
  it('refuses a reported amount under the floor and accepts the floor and above', () => {
    expect(memoryAllows(0.5)).toBe(false);
    expect(memoryAllows(0.25)).toBe(false);
    expect(memoryAllows(1)).toBe(true);
    expect(memoryAllows(4)).toBe(true);
    expect(memoryAllows(8)).toBe(true);
  });

  it('does not refuse on a browser that reports nothing', () => {
    expect(memoryAllows(null)).toBe(true);
  });
});

describe('voiceTranscriptionAvailable', () => {
  const engine = {
    compiled: true,
    native: false,
    hasWorker: true,
    hasWasm: true,
    hasCacheStorage: true,
  };
  it('needs the switch, the web path and every engine part', () => {
    expect(voiceTranscriptionAvailable(engine)).toBe(true);
    expect(voiceTranscriptionAvailable({ ...engine, compiled: false })).toBe(false);
    expect(voiceTranscriptionAvailable({ ...engine, native: true })).toBe(false);
    expect(voiceTranscriptionAvailable({ ...engine, hasWorker: false })).toBe(false);
    expect(voiceTranscriptionAvailable({ ...engine, hasWasm: false })).toBe(false);
    expect(voiceTranscriptionAvailable({ ...engine, hasCacheStorage: false })).toBe(false);
  });
});

describe('nativeTranscriptionAvailable', () => {
  it('does not even ask the platform unless the switch is on and this is a phone shell', async () => {
    const ask = vi.fn(async () => true);
    expect(await nativeTranscriptionAvailable({ compiled: false, mobile: true, ask })).toBe(false);
    expect(await nativeTranscriptionAvailable({ compiled: true, mobile: false, ask })).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });

  it('is exactly what the platform answers on a phone shell with the switch on', async () => {
    expect(
      await nativeTranscriptionAvailable({ compiled: true, mobile: true, ask: async () => true })
    ).toBe(true);
    expect(
      await nativeTranscriptionAvailable({ compiled: true, mobile: true, ask: async () => false })
    ).toBe(false);
  });
});

describe('nativeTranscriptionDeps', () => {
  const READY = { ready: true, missing: [], missingBytes: 0, storedBytes: 0 };

  function phone(hasKit: boolean) {
    return {
      hasKit: async () => hasKit,
      status: vi.fn(async () => ({
        ready: false,
        missing: [],
        missingBytes: 33_000_000,
        storedBytes: 0,
      })),
      download: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
      origin: () => 'https://canari-emse.fr',
    };
  }

  it('on the system recogniser: no model, no download, no removal, and none is asked of the plugin', async () => {
    const p = phone(false);
    const deps = nativeTranscriptionDeps(() => 'blob:x', p);
    expect(await deps.kitStatus('fr')).toEqual(READY);
    await deps.downloadKit({
      language: 'fr',
      onProgress: () => {},
      signal: new AbortController().signal,
    });
    await deps.removeKit();
    expect(p.status).not.toHaveBeenCalled();
    expect(p.download).not.toHaveBeenCalled();
    expect(p.remove).not.toHaveBeenCalled();
    expect(typeof deps.managesModel === 'function' && (await deps.managesModel())).toBe(false);
  });

  it('on TinyASR: the plugin answers the status, downloads from the estate origin, removes', async () => {
    const p = phone(true);
    const deps = nativeTranscriptionDeps(() => 'blob:x', p);
    expect((await deps.kitStatus('fr')).missingBytes).toBe(33_000_000);
    expect(p.status).toHaveBeenCalledWith('fr');
    const signal = new AbortController().signal;
    const onProgress = () => {};
    await deps.downloadKit({ language: 'en', onProgress, signal });
    expect(p.download).toHaveBeenCalledWith({
      language: 'en',
      origin: 'https://canari-emse.fr',
      onProgress,
      signal,
    });
    await deps.removeKit();
    expect(p.remove).toHaveBeenCalledTimes(1);
    expect(typeof deps.managesModel === 'function' && (await deps.managesModel())).toBe(true);
  });
});
