import {
  packPathOfLanguage,
  TRANSCRIPTION_PUNCTUATION_PATH,
  TRANSCRIPTION_VAD_PATH,
  TRANSCRIPTION_WASM,
} from './assets';
import { inflateLimit } from './gunzip';
import type { TranscribeEvent, TranscribeRequest } from './whisperProtocol';

/** The C-style surface of TinyASR's WebAssembly build that this engine calls (`web/wasm/src/lib.rs` upstream). */
export interface TinyAsrExports {
  memory: WebAssembly.Memory;
  tinyasr_alloc: (bytes: number) => number;
  tinyasr_dealloc: (ptr: number, bytes: number) => void;
  tinyasr_load: (
    model: number,
    modelLen: number,
    vad: number,
    vadLen: number,
    err: number,
    errLen: number
  ) => number;
  tinyasr_set_para: (
    model: number,
    para: number,
    paraLen: number,
    err: number,
    errLen: number
  ) => number;
  tinyasr_file_new: (
    model: number,
    language: number,
    beam: number,
    err: number,
    errLen: number
  ) => number;
  tinyasr_file_push: (file: number, pcm: number, samples: number) => void;
  tinyasr_file_next: (file: number) => number;
  tinyasr_file_finish: (file: number) => void;
  tinyasr_file_free: (file: number) => void;
}

/** What the worker hands the engine: the page-side facts and the platform pieces a test replaces. */
export interface TinyAsrEngineDeps {
  /** Is every kit file this language needs stored on this device? Asked BEFORE anything runs: the answer is a fact, not a failed fetch. */
  kitReady: (language: string) => Promise<boolean>;
  /** A kit file's bytes from the device's cache, or `null`. */
  readKitBytes: (path: string) => Promise<ArrayBuffer | null>;
  /** Inflates a gzip file. */
  gunzip: (bytes: ArrayBuffer, maxBytes: number) => Promise<Uint8Array>;
  /** Whether the platform can run this WebAssembly module (the relaxed-SIMD build needs a recent engine). */
  wasmValid: (bytes: ArrayBuffer) => boolean;
  /** Instantiates the module with the one import it has (a clock, in seconds). */
  instantiate: (bytes: ArrayBuffer) => Promise<TinyAsrExports>;
}

/** Samples handed to the engine per push (5 s at 16 kHz): bounds a single call and sets the progress step. */
export const TINYASR_PUSH_SAMPLES = 80_000;

/** Size of the error buffers the C API fills in. */
const ERR_BYTES = 256;

/** One recognised word as the engine reports it; `join` means "attached to the previous word". */
interface TinyAsrWord {
  text: string;
  join?: boolean;
}

/** Writes the words as a sentence, spaces only where the engine does not say "attached". */
export function joinWords(words: readonly TinyAsrWord[]): string {
  return words.map((w, i) => (i > 0 && !w.join ? ' ' : '') + w.text).join('');
}

/**
 * The browser's own WebAssembly, as {@link TinyAsrEngineDeps} wants it: the relaxed-SIMD build is only
 * chosen when the engine validates it, the plain SIMD one otherwise.
 */
export const browserWasm: Pick<TinyAsrEngineDeps, 'wasmValid' | 'instantiate'> = {
  wasmValid: (bytes) => WebAssembly.validate(bytes),
  instantiate: async (bytes) => {
    const { instance } = await WebAssembly.instantiate(bytes, {
      env: { now: () => performance.now() / 1000 },
    });
    return instance.exports as unknown as TinyAsrExports;
  },
};

/**
 * Whether a failure of the run is the device running out of memory. A `RangeError` is the typed
 * signal (the JavaScript API refusing to allocate or grow a memory). The Rust side, though, answers a
 * failed allocation by aborting, which WebAssembly surfaces as a `RuntimeError` ("unreachable") with no
 * type that says why; the only signal the engines give for the ones they raise themselves is the
 * wording "out of memory". That text is read HERE and nowhere else, as a last resort for an untyped
 * trap: a trap saying anything else is a plain `runtime` failure.
 */
export function isOutOfMemory(err: unknown): boolean {
  if (err instanceof RangeError) return true;
  return err instanceof WebAssembly.RuntimeError && /out of memory/i.test(err.message);
}

/**
 * Transcribes `request.samples` with TinyASR and reports through `emit`. Never throws: every outcome is
 * an event, so the worker has one exit and the page one place to read it.
 *
 * Everything comes from the device's cache (the kit); the model never reaches a network from here. The
 * recogniser is the file API (the whole note is known), fed 5 s at a time so the text grows and the
 * page can draw a fraction. One run per worker: the worker's death frees the model's memory.
 */
export async function runTinyAsr(
  deps: TinyAsrEngineDeps,
  request: TranscribeRequest,
  emit: (event: TranscribeEvent) => void
): Promise<void> {
  console.debug('[transcription] tinyasr run requested', {
    samples: request.samples.length,
    language: request.language,
  });
  emit({ type: 'stage', stage: 'loading' });
  const packPath = packPathOfLanguage(request.language);
  if (!packPath) {
    console.error('[transcription] no pack for this language', request.language);
    emit({ type: 'error', fault: 'runtime', detail: `language ${request.language}` });
    return;
  }
  if (!(await deps.kitReady(request.language))) {
    console.warn('[transcription] the kit is not stored on this device');
    emit({ type: 'error', fault: 'kit-missing', detail: 'kit not stored' });
    return;
  }
  try {
    const read = async (path: string): Promise<ArrayBuffer | null> => {
      const bytes = await deps.readKitBytes(path);
      if (!bytes) console.warn('[transcription] a kit file vanished from the cache', path);
      return bytes;
    };
    const relaxed = await read(TRANSCRIPTION_WASM.relaxed);
    if (!relaxed)
      return emit({ type: 'error', fault: 'kit-missing', detail: TRANSCRIPTION_WASM.relaxed });
    const useRelaxed = deps.wasmValid(relaxed);
    const wasmPath = useRelaxed ? TRANSCRIPTION_WASM.relaxed : TRANSCRIPTION_WASM.simd;
    console.debug('[transcription] wasm flavour', useRelaxed ? 'relaxed' : 'simd128');
    const wasmBytes = useRelaxed ? relaxed : await read(wasmPath);
    const packBytes = await read(packPath);
    const vadBytes = await read(TRANSCRIPTION_VAD_PATH);
    const paraBytes = await read(TRANSCRIPTION_PUNCTUATION_PATH);
    if (!wasmBytes || !packBytes || !vadBytes || !paraBytes) {
      emit({ type: 'error', fault: 'kit-missing', detail: 'a kit file is missing' });
      return;
    }
    const ex = await deps.instantiate(wasmBytes);
    const heap = () => new Uint8Array(ex.memory.buffer);
    const read0 = (ptr: number): string | null => {
      if (!ptr) return null;
      const m = heap();
      let end = ptr;
      while (m[end]) end++;
      return new TextDecoder().decode(m.slice(ptr, end));
    };
    const put = (bytes: Uint8Array): [number, number] => {
      const ptr = ex.tinyasr_alloc(bytes.length);
      heap().set(bytes, ptr);
      return [ptr, bytes.length];
    };
    const errBuffer = (): number => {
      const ptr = ex.tinyasr_alloc(ERR_BYTES);
      heap()[ptr] = 0;
      return ptr;
    };

    const [model, vad, para] = await Promise.all([
      deps.gunzip(packBytes, inflateLimit(packBytes.byteLength)),
      deps.gunzip(vadBytes, inflateLimit(vadBytes.byteLength)),
      deps.gunzip(paraBytes, inflateLimit(paraBytes.byteLength)),
    ]);
    const modelAt = put(model);
    const vadAt = put(vad);
    const loadErr = errBuffer();
    const handle = ex.tinyasr_load(modelAt[0], modelAt[1], vadAt[0], vadAt[1], loadErr, ERR_BYTES);
    ex.tinyasr_dealloc(modelAt[0], modelAt[1]);
    ex.tinyasr_dealloc(vadAt[0], vadAt[1]);
    if (!handle) {
      const detail = read0(loadErr) || 'load failed';
      console.error('[transcription] the model did not load', detail);
      emit({ type: 'error', fault: 'runtime', detail });
      return;
    }
    const paraAt = put(para);
    const paraErr = errBuffer();
    const paraResult = ex.tinyasr_set_para(handle, paraAt[0], paraAt[1], paraErr, ERR_BYTES);
    const paraDetail = read0(paraErr);
    // Punctuation is a quality step, not a precondition: without it the words still come out. The
    // engine reports a failure through its error buffer, so that is what is read (the return value
    // is only logged: upstream documents no meaning for it).
    if (paraDetail) {
      console.warn(
        '[transcription] the punctuation model was refused, text will be unpunctuated',
        paraDetail
      );
    } else {
      console.debug('[transcription] punctuation model set', paraResult);
    }

    const lang = put(new TextEncoder().encode(`${request.language}\0`));
    const fileErr = errBuffer();
    const file = ex.tinyasr_file_new(handle, lang[0], 1, fileErr, ERR_BYTES);
    ex.tinyasr_dealloc(lang[0], lang[1]);
    if (!file) {
      const detail = read0(fileErr) || 'start failed';
      console.error('[transcription] a recognition could not start', detail);
      emit({ type: 'error', fault: 'runtime', detail });
      return;
    }

    emit({ type: 'stage', stage: 'transcribing' });
    const words: TinyAsrWord[] = [];
    let shown = '';
    const drain = () => {
      for (let item = ex.tinyasr_file_next(file); item; item = ex.tinyasr_file_next(file)) {
        const json = read0(item);
        if (json) words.push(...(JSON.parse(json) as TinyAsrWord[]));
      }
      const text = joinWords(words).trim();
      if (text && text !== shown) {
        shown = text;
        emit({ type: 'partial', text });
      }
    };
    const total = Math.max(1, Math.ceil(request.samples.length / TINYASR_PUSH_SAMPLES));
    emit({ type: 'progress', chunksDone: 0, chunksTotal: total });
    let done = 0;
    for (let offset = 0; offset < request.samples.length; offset += TINYASR_PUSH_SAMPLES) {
      const piece = request.samples.subarray(offset, offset + TINYASR_PUSH_SAMPLES);
      const ptr = ex.tinyasr_alloc(piece.length * 4);
      // The memory may have grown during the allocation: the view is made AFTER it.
      new Float32Array(ex.memory.buffer, ptr, piece.length).set(piece);
      try {
        ex.tinyasr_file_push(file, ptr, piece.length);
      } finally {
        ex.tinyasr_dealloc(ptr, piece.length * 4);
      }
      drain();
      emit({ type: 'progress', chunksDone: ++done, chunksTotal: total });
    }
    ex.tinyasr_file_finish(file);
    drain();
    ex.tinyasr_file_free(file);
    const text = joinWords(words).trim();
    if (!text) {
      console.warn('[transcription] the model wrote nothing down');
      emit({ type: 'error', fault: 'empty', detail: 'no text' });
      return;
    }
    emit({ type: 'done', text });
  } catch (err) {
    const reason = err instanceof Error ? err.name : 'unknown';
    // A WebAssembly allocation that cannot be satisfied is a RangeError: the device cannot hold the model.
    const fault = isOutOfMemory(err) ? 'memory' : 'runtime';
    console.error('[transcription] the runtime failed', { fault, reason });
    emit({ type: 'error', fault, detail: reason });
  }
}
