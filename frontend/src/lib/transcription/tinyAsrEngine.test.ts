import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assetOfPath, TRANSCRIPTION_PACKS, TRANSCRIPTION_WASM } from './assets';
import {
  isOutOfMemory,
  joinWords,
  runTinyAsr,
  TINYASR_PUSH_SAMPLES,
  type TinyAsrEngineDeps,
  type TinyAsrExports,
} from './tinyAsrEngine';
import type { TranscribeEvent, TranscribeRequest } from './whisperProtocol';

/** A fake of the C API: a flat heap, a script of word batches to hand back per push. */
function fakeExports(
  script: { load?: number; file?: number; words?: string[][]; paraError?: string } = {}
) {
  const memory = new WebAssembly.Memory({ initial: 256 });
  let next = 1024;
  const calls: string[] = [];
  const pushes: number[] = [];
  const batches = [...(script.words ?? [])];
  let pending: string[] = [];
  const ex: TinyAsrExports = {
    memory,
    tinyasr_alloc: (n) => {
      const ptr = next;
      next += Math.ceil((n + 8) / 8) * 8;
      return ptr;
    },
    tinyasr_dealloc: () => undefined,
    tinyasr_load: () => {
      calls.push('load');
      return script.load ?? 7;
    },
    tinyasr_set_para: (_m, _p, _l, err) => {
      calls.push('para');
      if (script.paraError) {
        new Uint8Array(memory.buffer).set(new TextEncoder().encode(`${script.paraError}\0`), err);
      }
      return 1;
    },
    tinyasr_file_new: (_m, languagePtr) => {
      const heap = new Uint8Array(memory.buffer);
      let end = languagePtr;
      while (heap[end]) end++;
      calls.push(`file_new:${new TextDecoder().decode(heap.slice(languagePtr, end))}`);
      return script.file ?? 9;
    },
    tinyasr_file_push: (_f, _ptr, n) => {
      pushes.push(n);
      pending = batches.shift() ?? [];
    },
    tinyasr_file_next: () => {
      const json = pending.shift();
      if (json === undefined) return 0;
      const bytes = new TextEncoder().encode(`${json}\0`);
      const ptr = ex.tinyasr_alloc(bytes.length);
      new Uint8Array(memory.buffer).set(bytes, ptr);
      return ptr;
    },
    tinyasr_file_finish: () => {
      calls.push('finish');
      pending = batches.shift() ?? [];
    },
    tinyasr_file_free: () => calls.push('free'),
  };
  return { ex, calls, pushes };
}

function deps(ex: TinyAsrExports, over: Partial<TinyAsrEngineDeps> = {}) {
  const read: string[] = [];
  const d: TinyAsrEngineDeps = {
    kitReady: async () => true,
    readKitBytes: async (path) => {
      read.push(path);
      return new ArrayBuffer(16);
    },
    gunzip: async (bytes) => new Uint8Array(bytes.byteLength),
    wasmValid: () => true,
    instantiate: async () => ex,
    ...over,
  };
  return { d, read };
}

const request = (samples: number, language = 'fr'): TranscribeRequest => ({
  type: 'run',
  samples: new Float32Array(samples).fill(0.1) as Float32Array<ArrayBuffer>,
  language,
});

async function run(d: TinyAsrEngineDeps, req: TranscribeRequest) {
  const events: TranscribeEvent[] = [];
  await runTinyAsr(d, req, (e) => events.push(e));
  return events;
}

beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('isOutOfMemory', () => {
  it('knows the typed signal, the one untyped trap wording, and nothing else', () => {
    expect(isOutOfMemory(new RangeError('x'))).toBe(true);
    expect(isOutOfMemory(new WebAssembly.RuntimeError('Out of memory: Cannot allocate'))).toBe(
      true
    );
    expect(isOutOfMemory(new WebAssembly.RuntimeError('unreachable'))).toBe(false);
    expect(isOutOfMemory(new Error('out of memory'))).toBe(false);
  });
});

describe('joinWords', () => {
  it('puts a space between words except where the engine says the word is attached', () => {
    expect(
      joinWords([{ text: 'Bonjour' }, { text: ',', join: true }, { text: 'ca' }, { text: 'va' }])
    ).toBe('Bonjour, ca va');
  });
});

describe('runTinyAsr', () => {
  it('reads the pack of the language from the kit, feeds the note 5 s at a time and writes the words', async () => {
    const { ex, calls, pushes } = fakeExports({
      words: [
        ['[{"text":"Bonjour"}]'],
        [
          '[{"text":"tout"},{"text":"le"}]',
          '[{"text":"monde","join":false},{"text":".","join":true}]',
        ],
      ],
    });
    const { d, read } = deps(ex);
    const events = await run(d, request(TINYASR_PUSH_SAMPLES + 100));
    expect(read).toContain(TRANSCRIPTION_PACKS.fr);
    expect(read).not.toContain(TRANSCRIPTION_PACKS.en);
    expect(calls).toEqual(['load', 'para', 'file_new:fr', 'finish', 'free']);
    expect(pushes).toEqual([TINYASR_PUSH_SAMPLES, 100]);
    expect(events.map((e) => e.type)).toEqual([
      'stage',
      'stage',
      'progress',
      'partial',
      'progress',
      'partial',
      'progress',
      'done',
    ]);
    expect(events.at(-1)).toEqual({ type: 'done', text: 'Bonjour tout le monde.' });
    expect(events.filter((e) => e.type === 'progress')).toEqual([
      { type: 'progress', chunksDone: 0, chunksTotal: 2 },
      { type: 'progress', chunksDone: 1, chunksTotal: 2 },
      { type: 'progress', chunksDone: 2, chunksTotal: 2 },
    ]);
  });

  it('picks the English pack for English, and refuses a language the kit has no pack for', async () => {
    const { ex, calls } = fakeExports({ words: [['[{"text":"Hello"}]']] });
    const { d, read } = deps(ex);
    const events = await run(d, request(1000, 'en'));
    expect(read).toContain(TRANSCRIPTION_PACKS.en);
    expect(calls).toContain('file_new:en');
    expect(events.at(-1)).toEqual({ type: 'done', text: 'Hello' });

    const second = fakeExports();
    const refused = await run(deps(second.ex).d, request(1000, 'de'));
    expect(refused.at(-1)).toMatchObject({
      type: 'error',
      fault: 'runtime',
      detail: 'language de',
    });
    expect(second.calls).toEqual([]);
  });

  it('chooses the relaxed-SIMD build only when the platform validates it', async () => {
    const relaxed = fakeExports({ words: [['[{"text":"a"}]']] });
    const a = deps(relaxed.ex, { wasmValid: () => true });
    await run(a.d, request(100));
    expect(a.read).toContain(TRANSCRIPTION_WASM.relaxed);
    expect(a.read).not.toContain(TRANSCRIPTION_WASM.simd);

    const plain = fakeExports({ words: [['[{"text":"a"}]']] });
    const b = deps(plain.ex, { wasmValid: () => false });
    await run(b.d, request(100));
    expect(b.read).toContain(TRANSCRIPTION_WASM.simd);
  });

  it('types a kit not stored, a file vanished from the cache and a model that will not load', async () => {
    const { ex } = fakeExports();
    expect(
      (await run(deps(ex, { kitReady: async () => false }).d, request(100))).at(-1)
    ).toMatchObject({ type: 'error', fault: 'kit-missing' });
    const vanished = deps(ex, {
      readKitBytes: async (path) => (path === TRANSCRIPTION_PACKS.fr ? null : new ArrayBuffer(4)),
    });
    expect((await run(vanished.d, request(100))).at(-1)).toMatchObject({
      type: 'error',
      fault: 'kit-missing',
    });
    const broken = fakeExports({ load: 0 });
    expect((await run(deps(broken.ex).d, request(100))).at(-1)).toMatchObject({
      type: 'error',
      fault: 'runtime',
      detail: 'load failed',
    });
  });

  it('says "empty" when nothing was heard, and "memory" on a WebAssembly allocation failure', async () => {
    const silent = fakeExports({ words: [[], []] });
    expect((await run(deps(silent.ex).d, request(100))).at(-1)).toMatchObject({
      type: 'error',
      fault: 'empty',
    });
    const { ex } = fakeExports();
    const oom = deps(ex, {
      gunzip: async () => {
        throw new RangeError('Out of memory');
      },
    });
    expect((await run(oom.d, request(100))).at(-1)).toMatchObject({
      type: 'error',
      fault: 'memory',
    });
  });

  it('warns and still transcribes when the punctuation model is refused', async () => {
    const { ex } = fakeExports({ paraError: 'bad para', words: [['[{"text":"a"}]']] });
    const events = await run(deps(ex).d, request(100));
    expect(events.at(-1)).toEqual({ type: 'done', text: 'a' });
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('punctuation model was refused'),
      'bad para'
    );
  });

  it('bounds each inflation by the size of its compressed file', async () => {
    const { ex } = fakeExports({ words: [['[{"text":"a"}]']] });
    const limits: number[] = [];
    const { d } = deps(ex, {
      gunzip: async (bytes, max) => {
        limits.push(max);
        return new Uint8Array(bytes.byteLength);
      },
    });
    await run(d, request(100));
    expect(limits).toHaveLength(3);
    for (const limit of limits) expect(limit).toBeGreaterThanOrEqual(16 * 1024 * 1024);
  });

  it('never reaches for a file the manifest does not own', async () => {
    const { ex } = fakeExports({ words: [['[{"text":"a"}]']] });
    const { d, read } = deps(ex);
    await run(d, request(100));
    for (const path of read) expect(assetOfPath(path), path).toBeDefined();
  });
});
