import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TranscriptionKitError } from './assetStore';
import {
  nativeKitDownload,
  nativeKitRemove,
  nativeKitStatus,
  readKitAnswer,
  readKitStatus,
  type KitIpc,
} from './nativeKit';

beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

/** An ipc whose channel the test can speak on, and whose calls are recorded. */
function fakeIpc(answers: Record<string, unknown | (() => Promise<unknown>)> = {}) {
  let send: (message: unknown) => void = () => {};
  const calls: Array<{ command: string; args: unknown }> = [];
  const ipc: KitIpc = {
    call: async (command, args) => {
      calls.push({ command, args });
      const answer = answers[command];
      return typeof answer === 'function' ? (answer as () => Promise<unknown>)() : answer;
    },
    progressChannel: (onMessage) => {
      send = onMessage;
      return 'the-channel';
    },
  };
  return { ipc, calls, speak: (m: unknown) => send(m) };
}

describe('readKitAnswer', () => {
  it('is quiet on success and throws each named fault as the web kit error', () => {
    expect(() => readKitAnswer({ fault: null })).not.toThrow();
    expect(() => readKitAnswer({})).not.toThrow();
    for (const fault of [
      'aborted',
      'unsupported',
      'unreachable',
      'not-found',
      'integrity',
      'storage',
    ]) {
      try {
        readKitAnswer({ fault });
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(TranscriptionKitError);
        expect((err as TranscriptionKitError).fault).toBe(fault);
      }
    }
  });

  it('types a fault or a shape nobody named as unsupported, never as success', () => {
    for (const raw of [{ fault: 'timeout' }, null, 'ok', 7]) {
      expect(() => readKitAnswer(raw)).toThrowError(TranscriptionKitError);
    }
    expect(console.error).toHaveBeenCalled();
  });
});

describe('readKitStatus', () => {
  it('reads the three numbers, with no asset list', () => {
    expect(readKitStatus({ ready: false, missingBytes: 33_000_000, storedBytes: 0 })).toEqual({
      ready: false,
      missing: [],
      missingBytes: 33_000_000,
      storedBytes: 0,
    });
  });

  it('refuses a status that is not one', () => {
    for (const raw of [null, {}, { ready: 'yes', missingBytes: 1, storedBytes: 1 }]) {
      expect(() => readKitStatus(raw)).toThrowError(TranscriptionKitError);
    }
  });
});

describe('nativeKitStatus', () => {
  it('asks the plugin for the language and returns its status', async () => {
    const { ipc, calls } = fakeIpc({
      'plugin:speech|speech_kit_status': { ready: true, missingBytes: 0, storedBytes: 40 },
    });
    const status = await nativeKitStatus('fr', ipc);
    expect(status.ready).toBe(true);
    expect(calls).toEqual([
      { command: 'plugin:speech|speech_kit_status', args: { language: 'fr' } },
    ]);
  });
});

describe('nativeKitDownload', () => {
  const base = { language: 'fr', origin: 'https://canari-emse.fr' };

  it('sends the language, the origin and the channel, and forwards progress', async () => {
    const f = fakeIpc({ 'plugin:speech|speech_kit_download': { fault: null } });
    const seen: unknown[] = [];
    const run = nativeKitDownload(
      { ...base, onProgress: (p) => seen.push(p), signal: new AbortController().signal },
      f.ipc
    );
    f.speak({ loadedBytes: 5, totalBytes: 10 });
    f.speak({ nonsense: true });
    await run;
    expect(seen).toEqual([{ loadedBytes: 5, totalBytes: 10 }]);
    expect(console.warn).toHaveBeenCalled();
    expect(f.calls[0]).toEqual({
      command: 'plugin:speech|speech_kit_download',
      args: { ...base, onProgress: 'the-channel' },
    });
  });

  it('turns the plugin fault into the typed web error', async () => {
    const f = fakeIpc({ 'plugin:speech|speech_kit_download': { fault: 'integrity' } });
    await expect(
      nativeKitDownload(
        { ...base, onProgress: () => {}, signal: new AbortController().signal },
        f.ipc
      )
    ).rejects.toMatchObject({ fault: 'integrity' });
  });

  it('a cancel asks the plugin to stop, and the aborted answer ends it as a cancel', async () => {
    const controller = new AbortController();
    let finish: (v: unknown) => void = () => {};
    const f = fakeIpc({
      'plugin:speech|speech_kit_download': () => new Promise((r) => (finish = r)),
      'plugin:speech|speech_kit_cancel': null,
    });
    const run = nativeKitDownload(
      { ...base, onProgress: () => {}, signal: controller.signal },
      f.ipc
    );
    controller.abort();
    finish({ fault: 'aborted' });
    await expect(run).rejects.toMatchObject({ fault: 'aborted' });
    expect(f.calls.map((c) => c.command)).toContain('plugin:speech|speech_kit_cancel');
  });

  it('does not call the plugin when already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const f = fakeIpc();
    await expect(
      nativeKitDownload({ ...base, onProgress: () => {}, signal: controller.signal }, f.ipc)
    ).rejects.toMatchObject({ fault: 'aborted' });
    expect(f.calls).toEqual([]);
  });

  it('logs a cancel that could not be delivered instead of dropping it', async () => {
    const controller = new AbortController();
    let finish: (v: unknown) => void = () => {};
    const f = fakeIpc({
      'plugin:speech|speech_kit_download': () => new Promise((r) => (finish = r)),
      'plugin:speech|speech_kit_cancel': async () => {
        throw new Error('ipc gone');
      },
    });
    const run = nativeKitDownload(
      { ...base, onProgress: () => {}, signal: controller.signal },
      f.ipc
    );
    controller.abort();
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
    finish({ fault: 'aborted' });
    await expect(run).rejects.toMatchObject({ fault: 'aborted' });
  });
});

describe('nativeKitRemove', () => {
  it('asks the plugin and throws its fault', async () => {
    const ok = fakeIpc({ 'plugin:speech|speech_kit_remove': { fault: null } });
    await nativeKitRemove(ok.ipc);
    const bad = fakeIpc({ 'plugin:speech|speech_kit_remove': { fault: 'storage' } });
    await expect(nativeKitRemove(bad.ipc)).rejects.toMatchObject({ fault: 'storage' });
  });
});
