import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  nativeSpeechAvailable,
  nativeTranscribe,
  NativeSpeechError,
  readSpeechAnswer,
  resetNativeSpeechAvailability,
} from './nativeSpeech';
import { TranscribeRunError } from './transcriber';

beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  resetNativeSpeechAvailability();
});
afterEach(() => vi.restoreAllMocks());

describe('readSpeechAnswer', () => {
  it('returns the text', () => {
    expect(readSpeechAnswer({ text: 'bonjour' })).toBe('bonjour');
  });

  it('throws each named refusal as its typed fault', () => {
    for (const refusal of [
      'language-pack-missing',
      'permission-denied',
      'os-too-old',
      'no-speech',
      'failed',
    ]) {
      try {
        readSpeechAnswer({ refusal });
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(NativeSpeechError);
        expect((err as NativeSpeechError).fault).toBe(refusal);
      }
    }
  });

  it('treats a shape or a refusal nobody named as a failure, never as text', () => {
    for (const raw of [null, {}, { refusal: 'network' }, { text: 3 }, 'x']) {
      expect(() => readSpeechAnswer(raw)).toThrow(NativeSpeechError);
    }
  });
});

describe('nativeSpeechAvailable', () => {
  it('is what the platform says, asked once', async () => {
    const call = vi.fn(async () => ({ available: true }));
    expect(await nativeSpeechAvailable(call)).toBe(true);
    expect(await nativeSpeechAvailable(call)).toBe(true);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith('plugin:speech|speech_availability');
  });

  it('is false, and logged, when the question fails, and asks again next time', async () => {
    expect(
      await nativeSpeechAvailable(async () => {
        throw new Error('boom');
      })
    ).toBe(false);
    expect(console.warn).toHaveBeenCalled();
    const retry = vi.fn(async () => ({ available: true }));
    expect(await nativeSpeechAvailable(retry)).toBe(true);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('keeps a definite no, and treats an answer that is not a clear yes as no', async () => {
    const call = vi.fn(async () => ({ available: 'yes' }));
    expect(await nativeSpeechAvailable(call)).toBe(false);
    expect(await nativeSpeechAvailable(call)).toBe(false);
    expect(call).toHaveBeenCalledTimes(1);
  });
});

describe('nativeTranscribe', () => {
  const samples = new Float32Array(160);

  it('sends the note as a raw WAV with the language header, to the plugin only', async () => {
    const call = vi.fn(async () => ({ text: 'salut' }));
    const text = await nativeTranscribe(samples, 'fr', new AbortController().signal, call);
    expect(text).toBe('salut');
    const [command, body, options] = call.mock.calls[0] as unknown as [
      string,
      Uint8Array,
      { headers: Record<string, string> },
    ];
    expect(command).toBe('plugin:speech|transcribe');
    expect(body).toBeInstanceOf(Uint8Array);
    expect(body.length).toBe(44 + 320);
    expect(options.headers).toEqual({ language: 'fr' });
  });

  it('surfaces a refusal as its typed fault', async () => {
    await expect(
      nativeTranscribe(samples, 'fr', new AbortController().signal, async () => ({
        refusal: 'language-pack-missing',
      }))
    ).rejects.toMatchObject({ fault: 'language-pack-missing' });
  });

  it('types a rejected platform call as a failure', async () => {
    await expect(
      nativeTranscribe(samples, 'fr', new AbortController().signal, async () => {
        throw new Error('plugin gone');
      })
    ).rejects.toMatchObject({ fault: 'failed' });
  });

  it('a cancel stops the wait and drops the late answer', async () => {
    const controller = new AbortController();
    let resolveLate: (v: unknown) => void = () => {};
    const call = () => new Promise((resolve) => (resolveLate = resolve));
    const run = nativeTranscribe(samples, 'fr', controller.signal, call);
    controller.abort();
    await expect(run).rejects.toMatchObject({ fault: 'aborted' });
    await expect(run).rejects.toBeInstanceOf(TranscribeRunError);
    resolveLate({ text: 'too late' });
  });

  it('does not call the platform when already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const call = vi.fn();
    await expect(nativeTranscribe(samples, 'fr', controller.signal, call)).rejects.toMatchObject({
      fault: 'aborted',
    });
    expect(call).not.toHaveBeenCalled();
  });
});
