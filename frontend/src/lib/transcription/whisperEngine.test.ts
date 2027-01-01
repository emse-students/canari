import { describe, expect, it, vi } from 'vitest';
import { assetPathOfUrl, TRANSCRIPTION_KIT_BASE } from './assets';
import { WHISPER_SAMPLE_RATE } from './chunking';
import {
  KIT_RUNTIME_WASM,
  maxNewTokensFor,
  runWhisper,
  type WhisperEngineDeps,
  type WhisperLib,
} from './whisperEngine';
import type { TranscribeEvent, TranscribeRequest } from './whisperProtocol';

function fakeLib(
  transcribe: (audio: Float32Array, options: Record<string, unknown>) => Promise<{ text: string }>
) {
  const calls: { model: string; options: Record<string, unknown> }[] = [];
  const lib: WhisperLib = {
    env: { backends: { onnx: { wasm: {} } } },
    pipeline: async (_task, model, options) => {
      calls.push({ model, options });
      return transcribe;
    },
  };
  return { lib, calls };
}

function deps(lib: WhisperLib, over: Partial<WhisperEngineDeps> = {}): WhisperEngineDeps {
  return {
    lib,
    kitReady: async () => true,
    readKitBytes: async () => new ArrayBuffer(8),
    readKitResponse: async () => new Response('x'),
    pathOfUrl: (url) => assetPathOfUrl(url, 'https://app.example'),
    runtimeLoaderUrl: 'https://app.example/_app/immutable/assets/ort.mjs',
    origin: 'https://app.example',
    ...over,
  };
}

const request = (seconds: number): TranscribeRequest => ({
  type: 'run',
  samples: new Float32Array(Math.floor(seconds * WHISPER_SAMPLE_RATE)).fill(
    0.1
  ) as Float32Array<ArrayBuffer>,
  language: 'fr',
});

async function run(d: WhisperEngineDeps, req: TranscribeRequest) {
  const events: TranscribeEvent[] = [];
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await runWhisper(d, req, (e) => events.push(e));
  vi.restoreAllMocks();
  return events;
}

describe('runWhisper', () => {
  it('points the library at the device cache and this origin only, then transcribes each chunk', async () => {
    const { lib, calls } = fakeLib(async (audio) => ({
      text: ` part${Math.round(audio.length)} `,
    }));
    const events = await run(deps(lib), request(40));
    const env = lib.env as Record<string, unknown>;
    expect(env.allowRemoteModels).toBe(true);
    expect(env.allowLocalModels).toBe(false);
    expect(env.remoteHost).toBe('https://app.example/');
    expect(`${env.remoteHost}${env.remotePathTemplate}`).toContain(TRANSCRIPTION_KIT_BASE);
    expect(env.useWasmCache).toBe(false);
    expect(env.useCustomCache).toBe(true);
    expect(env.useBrowserCache).toBe(false);
    const cache = env.customCache as { match: (k: string) => Promise<Response | undefined> };
    expect(
      await cache.match(`https://app.example${TRANSCRIPTION_KIT_BASE}whisper-small/config.json`)
    ).toBeDefined();
    expect(await cache.match('https://huggingface.co/x/config.json')).toBeUndefined();
    const wasm = lib.env.backends.onnx.wasm as Record<string, unknown>;
    expect(wasm.wasmBinary).toBeInstanceOf(ArrayBuffer);
    expect(wasm.wasmPaths).toEqual({ mjs: 'https://app.example/_app/immutable/assets/ort.mjs' });
    expect(calls[0].options).toMatchObject({ device: 'wasm' });
    const done = events.at(-1);
    expect(done?.type).toBe('done');
    // The text so far is offered after each chunk, whole, growing.
    const partials = events.flatMap((e) => (e.type === 'partial' ? [e.text] : []));
    expect(partials).toHaveLength(2);
    expect(partials[1].startsWith(partials[0])).toBe(true);
    expect(partials[1].length).toBeGreaterThan(partials[0].length);
    // 40 s is two chunks, each reported.
    expect(events.filter((e) => e.type === 'progress')).toHaveLength(3);
  });

  it('bounds a chunk by its length, so a looping model is cut by arithmetic', async () => {
    const seen: number[] = [];
    const { lib } = fakeLib(async (_audio, options) => {
      seen.push(options.max_new_tokens as number);
      return { text: 'ok' };
    });
    await run(deps(lib), request(10));
    expect(seen).toEqual([maxNewTokensFor(10)]);
    expect(maxNewTokensFor(10)).toBe(82);
  });

  it('reports kit-missing as a fact, before any runtime starts', async () => {
    const { lib, calls } = fakeLib(async () => ({ text: 'x' }));
    const events = await run(deps(lib, { kitReady: async () => false }), request(5));
    expect(events.at(-1)).toMatchObject({ type: 'error', fault: 'kit-missing' });
    expect(calls).toHaveLength(0);
    const vanished = await run(
      deps(lib, {
        readKitBytes: async (p) => (p === KIT_RUNTIME_WASM ? null : new ArrayBuffer(1)),
      }),
      request(5)
    );
    expect(vanished.at(-1)).toMatchObject({ type: 'error', fault: 'kit-missing' });
  });

  it('says empty when the model wrote nothing, memory on a RangeError, runtime on any other throw', async () => {
    const silent = fakeLib(async () => ({ text: '  ' }));
    expect((await run(deps(silent.lib), request(5))).at(-1)).toMatchObject({ fault: 'empty' });
    const broken = fakeLib(async () => {
      throw new RangeError('out of memory');
    });
    expect((await run(deps(broken.lib), request(5))).at(-1)).toMatchObject({ fault: 'memory' });
    const crashed = fakeLib(async () => {
      throw new TypeError('boom');
    });
    expect((await run(deps(crashed.lib), request(5))).at(-1)).toMatchObject({ fault: 'runtime' });
  });
});
